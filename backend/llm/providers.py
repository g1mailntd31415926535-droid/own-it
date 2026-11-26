"""LLM providers. Secrets stay server-side (env / .env); nothing here is ever sent to the browser."""
from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass

import requests


class ProviderError(Exception):
    """Generic failure. `retry_after` is set for rate limits (seconds)."""

    def __init__(self, msg: str, retry_after: float | None = None, permanent: bool = False):
        super().__init__(msg)
        self.retry_after = retry_after
        self.permanent = permanent


@dataclass
class LLMReply:
    text: str
    provider: str
    model: str
    latency_s: float
    metrics: dict | None = None   # provider timing breakdown (load / prompt / generation), when available


class Provider:
    name = "base"
    model = ""

    def available(self) -> tuple[bool, str]:
        raise NotImplementedError

    def generate(self, system: str, prompt: str, json_mode: bool, temperature: float = 0.3,
                 max_tokens: int = 2048) -> LLMReply:
        raise NotImplementedError

    def stream(self, system: str, messages: list[dict], temperature: float = 0.6, max_tokens: int = 2048):
        """Yield text chunks of a multi-turn chat reply. messages: [{role: user|assistant, text}]."""
        raise NotImplementedError


# ---------------------------------------------------------------------------------------------- Gemini
GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"


class GeminiProvider(Provider):
    name = "gemini"

    def __init__(self, api_key: str | None, model: str | None):
        self.api_key = api_key or ""
        self.model = model or ""
        self._models_cache: tuple[float, list[str]] | None = None

    def list_models(self) -> list[str]:
        """Models this key can actually call with generateContent (free tier availability varies by key)."""
        if not self.api_key:
            raise ProviderError("No Gemini API key configured", permanent=True)
        if self._models_cache and time.time() - self._models_cache[0] < 600:
            return self._models_cache[1]
        r = requests.get(f"{GEMINI_BASE}/models", params={"pageSize": 200},
                         headers={"x-goog-api-key": self.api_key}, timeout=15)
        if r.status_code in (400, 401, 403):
            raise ProviderError(f"Gemini rejected the API key ({r.status_code})", permanent=True)
        r.raise_for_status()
        names = [m["name"].split("/", 1)[1] for m in r.json().get("models", [])
                 if "generateContent" in m.get("supportedGenerationMethods", [])]
        self._models_cache = (time.time(), names)
        return names

    # Measured 2026-11-26 on the free tier (benchmarks/gemini_probe.py): the newest Flash models (3.8/3.7/3.6) were
    # overloaded (503 / 90 s timeouts), 2.5 Flash is closed to new users (404). Flash-Lite answered reliably:
    # 3.1-flash-lite ~1.5 s, 3.5-flash-lite ~3-4 s, both judged the probe correctly. Lite first, then the rest.
    PREFERRED = ("gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-flash-lite-latest")

    @staticmethod
    def pick_flash(names: list[str]) -> str | None:
        """Prefer the measured-reliable Flash-Lite models, else the newest stable Flash model."""
        for pref in GeminiProvider.PREFERRED:
            if pref in names:
                return pref
        bad = ("preview", "exp", "image", "tts", "live", "thinking", "audio", "embedding", "8b", "omni")
        cands = [n for n in names if "flash" in n and not any(b in n for b in bad)]
        if not cands:
            cands = [n for n in names if "flash" in n]

        def ver(n):
            m = re.search(r"gemini-(\d+(?:\.\d+)?)", n)
            v = float(m.group(1)) if m else 0.0
            lite_penalty = 0.01 if "lite" in n else 0.0
            return (v - lite_penalty, -len(n))
        return max(cands, key=ver) if cands else None

    def resolved_model(self) -> str:
        if self.model:
            return self.model
        m = self.pick_flash(self.list_models())
        if not m:
            raise ProviderError("No Gemini Flash model is available for this key", permanent=True)
        self.model = m
        return m

    def available(self):
        if not self.api_key:
            return False, "No API key"
        try:
            return True, self.resolved_model()
        except ProviderError as e:
            return False, str(e)
        except Exception as e:  # network
            return False, f"Unreachable: {e.__class__.__name__}"

    # Thinking: Gemini 3+/4 Flash models think by default ("minimal" is rejected), 2.5 Flash takes a token budget.
    # Thinking tokens count against maxOutputTokens, so a small answer budget (a 170-token question) would be cut
    # off mid-JSON. We ask for the lowest level and add a fixed allowance for the thinking tokens.
    THINK_ALLOWANCE = 1536
    _thinking_ok = True       # set False once the API rejects thinkingConfig for this model

    def _thinking(self, model: str) -> dict | None:
        if not self._thinking_ok:
            return None
        m = re.search(r"gemini-(\d+)(?:\.(\d+))?", model)
        major = int(m.group(1)) if m else 0
        if "lite" in model:
            return None   # measured: Flash-Lite produces no thinking tokens by default (thinkingLevel "low" added ~110)
        if major >= 3:
            return {"thinkingLevel": "low"}
        if "2.5" in model and "pro" not in model:
            return {"thinkingBudget": 0}
        return None

    def _body(self, model, system, contents, temperature, max_tokens, json_mode=False):
        gc = {"temperature": temperature, "maxOutputTokens": max_tokens}
        think = self._thinking(model)
        if think:
            gc["thinkingConfig"] = think
            if "thinkingLevel" in think:
                gc["maxOutputTokens"] = max_tokens + self.THINK_ALLOWANCE
        if json_mode:
            gc["responseMimeType"] = "application/json"
        return {"systemInstruction": {"parts": [{"text": system}]}, "contents": contents, "generationConfig": gc}

    def _backups(self, model: str) -> list[str]:
        """Other preferred models this key can call: used once when Google reports the model overloaded."""
        try:
            names = set(self.list_models())
        except Exception:
            return []
        return [m for m in self.PREFERRED if m != model and m in names][:2]

    def _post(self, model, method, body, stream=False, read_timeout: float = 30, chain: list[str] | None = None):
        """POST with bounded recoveries: drop thinkingConfig if rejected; a stalled request (free-tier latency spikes of
        10-30 s were measured, while the median is 1-3 s) is retried once on the same model, then on a backup model;
        a 503 goes straight to the backup. Returns (response, model actually used)."""
        params = {"alt": "sse"} if stream else None
        if chain is not None:
            backups = [x for x in chain if x != model]
        else:
            backups = self._backups(model)
            chain = [model, model] + backups
        last_err = None
        i = 0
        while i < len(chain):
            m = chain[i]
            i += 1
            for attempt in range(2):
                try:
                    r = requests.post(f"{GEMINI_BASE}/models/{m}:{method}", params=params, json=body, stream=stream,
                                      headers={"x-goog-api-key": self.api_key}, timeout=(5, read_timeout))
                except requests.Timeout as e:
                    last_err = ProviderError(f"Gemini timeout on {m}", retry_after=5)
                    break
                except requests.RequestException as e:
                    raise ProviderError(f"Gemini network error: {e.__class__.__name__}") from e
                if r.status_code == 400 and attempt == 0 and "thinking" in (_err_msg(r) or "").lower():
                    self._thinking_ok = False
                    body["generationConfig"].pop("thinkingConfig", None)
                    continue
                if r.status_code == 503 and backups and m != backups[-1]:
                    last_err = ProviderError(f"Gemini {m} overloaded (503)", retry_after=5)
                    i = len(chain) - len(backups)   # skip the same-model retry: go to the backup
                    break
                return r, m
        raise last_err or ProviderError("Gemini unavailable", retry_after=5)

    HEDGE_AFTER = 4.0   # s: free-tier median for short tasks is 1.5-3 s; slower usually means a stalled request

    def _hedged(self, model, body, read_timeout):
        """Hedged request: if the primary model has not answered after HEDGE_AFTER seconds (or answered 503), send the
        same request to the backup models in parallel and take the first successful answer. Bounds the free tier's
        10-30 s latency spikes at the cost of an occasional duplicate request (only one result is used)."""
        import concurrent.futures as cf
        import copy
        backups = self._backups(model)
        if not backups:
            return self._post(model, "generateContent", body, read_timeout=read_timeout)
        ex = cf.ThreadPoolExecutor(max_workers=2)
        try:
            prim = ex.submit(self._post, model, "generateContent", copy.deepcopy(body), False, read_timeout, [model, model])
            done, _ = cf.wait([prim], timeout=self.HEDGE_AFTER)
            if done and not prim.exception() and prim.result()[0].status_code not in (500, 502, 503, 504):
                return prim.result()
            hedge = ex.submit(self._post, backups[0], "generateContent", copy.deepcopy(body), False, read_timeout, backups)
            pending, first_err, fallback = {prim, hedge}, None, None
            while pending:
                done, pending = cf.wait(pending, return_when=cf.FIRST_COMPLETED)
                for f in done:
                    if f.exception():
                        first_err = first_err or f.exception()
                        continue
                    r, m = f.result()
                    if r.status_code == 200:
                        return r, m
                    fallback = fallback or (r, m)
            if fallback:
                return fallback
            raise first_err
        finally:
            ex.shutdown(wait=False, cancel_futures=True)

    @staticmethod
    def _usage(d: dict, wall: float, ttft: float | None = None) -> dict:
        u = d.get("usageMetadata") or {}
        return {"wall_s": round(wall, 2), "ttft_s": round(ttft, 2) if ttft is not None else None,
                "prompt_tokens": u.get("promptTokenCount"), "gen_tokens": u.get("candidatesTokenCount"),
                "thinking_tokens": u.get("thoughtsTokenCount")}

    def generate(self, system, prompt, json_mode, temperature=0.3, max_tokens=2048):
        model = self.resolved_model()
        body = self._body(model, system, [{"role": "user", "parts": [{"text": prompt}]}], temperature, max_tokens, json_mode)
        t = time.perf_counter()
        r, model = self._hedged(model, body, read_timeout=6 + max_tokens / 80)
        if r.status_code == 429:
            raise ProviderError("Gemini rate limit reached", retry_after=_retry_delay(r))
        if r.status_code in (400, 401, 403, 404):
            raise ProviderError(f"Gemini error {r.status_code}: {_err_msg(r)}", permanent=r.status_code != 400)
        if r.status_code >= 500:
            raise ProviderError(f"Gemini server error {r.status_code}", retry_after=5)
        data = r.json()
        try:
            parts = data["candidates"][0]["content"]["parts"]
            text = "".join(p.get("text", "") for p in parts if not p.get("thought"))  # skip thought summaries
        except (KeyError, IndexError):
            reason = (data.get("promptFeedback") or {}).get("blockReason") or \
                (data.get("candidates") or [{}])[0].get("finishReason")
            raise ProviderError(f"Gemini returned no text ({reason})", permanent=reason not in ("MAX_TOKENS", None))
        wall = time.perf_counter() - t
        return LLMReply(text, self.name, model, wall, self._usage(data, wall))

    def stream(self, system, messages, temperature=0.6, max_tokens=2048):
        model = self.resolved_model()
        body = self._body(model, system, [{"role": "model" if m["role"] == "assistant" else "user",
                                           "parts": [{"text": m["text"]}]} for m in messages], temperature, max_tokens)
        self.last_stream_metrics = None
        t0, ttft, last = time.perf_counter(), None, {}
        r, model = self._post(model, "streamGenerateContent", body, stream=True, read_timeout=7)
        if r.status_code == 429:
            raise ProviderError("Gemini rate limit reached", retry_after=_retry_delay(r))
        if r.status_code != 200:
            raise ProviderError(f"Gemini error {r.status_code}: {_err_msg(r)}", permanent=r.status_code in (401, 403, 404),
                                retry_after=5 if r.status_code >= 500 else None)
        try:
            r.encoding = "utf-8"  # SSE/NDJSON without charset: requests would assume ISO-8859-1 (mojibake "ChÃ o")
            for line in r.iter_lines(decode_unicode=True):
                if not line or not line.startswith("data:"):
                    continue
                try:
                    d = json.loads(line[5:].strip())
                except json.JSONDecodeError:
                    continue
                last = d
                for c in d.get("candidates", []):
                    for p in (c.get("content") or {}).get("parts", []):
                        if p.get("text") and not p.get("thought"):
                            if ttft is None:
                                ttft = time.perf_counter() - t0
                            yield p["text"]
            self.last_stream_metrics = self._usage(last, time.perf_counter() - t0, ttft)
        finally:
            r.close()


def _retry_delay(r) -> float:
    try:
        for d in r.json()["error"].get("details", []):
            if "retryDelay" in d:
                return float(str(d["retryDelay"]).rstrip("s"))
    except Exception:
        pass
    ra = r.headers.get("Retry-After")
    return float(ra) if ra and ra.isdigit() else 20.0


def _err_msg(r) -> str:
    try:
        return r.json()["error"]["message"][:200]
    except Exception:
        return r.text[:200]


# ---------------------------------------------------------------------------------------------- Ollama
class OllamaProvider(Provider):
    name = "ollama"

    def __init__(self, url: str, model: str | None):
        self.url = url.rstrip("/")
        self.model = model or ""

    def list_models(self) -> list[str]:
        r = requests.get(f"{self.url}/api/tags", timeout=3)
        r.raise_for_status()
        return [m["name"] for m in r.json().get("models", [])]

    def resolved_model(self) -> str:
        if self.model:
            return self.model
        names = self.list_models()
        # prefer small instruction models that fit next to the speech engine on 16 GB
        for pref in ("qwen3:4b", "qwen2.5:3b", "llama3.2:3b", "gemma3:4b", "phi4-mini"):
            if pref in names:
                self.model = pref
                return pref
        if not names:
            raise ProviderError("Ollama has no models installed", permanent=True)
        self.model = names[0]
        return self.model

    def available(self):
        try:
            return True, self.resolved_model()
        except ProviderError as e:
            return False, str(e)
        except Exception:
            return False, "Ollama is not running"

    # One fixed context size for every request: Ollama reloads the model whenever num_ctx changes between calls.
    NUM_CTX = 6144
    KEEP_ALIVE = "30m"   # keep the model warm between interactive requests (≈2 GB RAM for qwen2.5:3b)

    @staticmethod
    def _metrics(d: dict, wall: float, ttft: float | None = None) -> dict:
        ns = 1e9
        ev, evd = d.get("eval_count") or 0, d.get("eval_duration") or 0
        return {"wall_s": round(wall, 2), "ttft_s": round(ttft, 2) if ttft is not None else None,
                "load_s": round((d.get("load_duration") or 0) / ns, 2),
                "prompt_tokens": d.get("prompt_eval_count"), "prompt_s": round((d.get("prompt_eval_duration") or 0) / ns, 2),
                "gen_tokens": ev, "gen_s": round(evd / ns, 2), "tok_per_s": round(ev / (evd / ns), 1) if evd else None}

    def warm(self) -> None:
        """Load the model into memory with an empty request (no generation)."""
        try:
            requests.post(f"{self.url}/api/generate", json={"model": self.resolved_model(), "keep_alive": self.KEEP_ALIVE,
                                                            "options": {"num_ctx": self.NUM_CTX}}, timeout=120)
        except Exception:
            pass

    def generate(self, system, prompt, json_mode, temperature=0.3, max_tokens=2048):
        model = self.resolved_model()
        body = {"model": model, "system": system, "prompt": prompt, "stream": False, "keep_alive": self.KEEP_ALIVE,
                "options": {"temperature": temperature, "num_predict": max_tokens, "num_ctx": self.NUM_CTX}}
        if json_mode:
            body["format"] = "json"
        t = time.perf_counter()
        try:
            r = requests.post(f"{self.url}/api/generate", json=body, timeout=240)
        except requests.RequestException as e:
            raise ProviderError(f"Ollama unreachable: {e.__class__.__name__}") from e
        if r.status_code != 200:
            raise ProviderError(f"Ollama error {r.status_code}: {r.text[:200]}")
        d = r.json()
        wall = time.perf_counter() - t
        return LLMReply(d.get("response", ""), self.name, model, wall, self._metrics(d, wall))

    def stream(self, system, messages, temperature=0.6, max_tokens=2048):
        model = self.resolved_model()
        self.last_stream_metrics = None
        t0 = time.perf_counter()
        ttft = None
        body = {"model": model, "stream": True, "keep_alive": self.KEEP_ALIVE,
                "options": {"temperature": temperature, "num_predict": max_tokens, "num_ctx": self.NUM_CTX},
                "messages": [{"role": "system", "content": system}] +
                            [{"role": "assistant" if m["role"] == "assistant" else "user", "content": m["text"]} for m in messages]}
        try:
            r = requests.post(f"{self.url}/api/chat", json=body, timeout=240, stream=True)
        except requests.RequestException as e:
            raise ProviderError(f"Ollama unreachable: {e.__class__.__name__}") from e
        if r.status_code != 200:
            raise ProviderError(f"Ollama error {r.status_code}: {r.text[:200]}")
        try:
            r.encoding = "utf-8"  # SSE/NDJSON without charset: requests would assume ISO-8859-1 (mojibake "ChÃ o")
            for line in r.iter_lines(decode_unicode=True):
                if not line:
                    continue
                d = json.loads(line)
                if d.get("error"):
                    raise ProviderError(f"Ollama: {d['error']}")
                txt = (d.get("message") or {}).get("content")
                if txt:
                    if ttft is None:
                        ttft = time.perf_counter() - t0
                    yield txt
                if d.get("done"):
                    self.last_stream_metrics = self._metrics(d, time.perf_counter() - t0, ttft)
                    break
        finally:
            r.close()


# ---------------------------------------------------------------------------------------------- OpenAI-compatible
# Free tiers that need only an API key and no billing (limits vary by provider; the user stays within them).
COMPAT_PRESETS = {
    "groq": ("https://api.groq.com/openai/v1", "llama-3.3-70b-versatile"),
    "cerebras": ("https://api.cerebras.ai/v1", "llama-3.3-70b"),
    "openrouter": ("https://openrouter.ai/api/v1", "meta-llama/llama-3.3-70b-instruct:free"),
}


class OpenAICompatProvider(Provider):
    """Any OpenAI-compatible chat-completions endpoint (Groq, Cerebras, OpenRouter free models...)."""
    name = "cloud"

    def __init__(self, base: str | None, key: str | None, model: str | None):
        self.base = (base or "").rstrip("/")
        self.key = key or ""
        self.model = model or ""

    def available(self):
        if not (self.base and self.key and self.model):
            return False, "Not configured"
        return True, self.model

    def _post(self, body: dict, stream: bool):
        try:
            r = requests.post(f"{self.base}/chat/completions", json=body, stream=stream, timeout=90,
                              headers={"Authorization": f"Bearer {self.key}"})
        except requests.RequestException as e:
            raise ProviderError(f"Cloud API network error: {e.__class__.__name__}") from e
        if r.status_code == 429:
            ra = r.headers.get("retry-after") or r.headers.get("Retry-After")
            raise ProviderError("Cloud API rate limit reached", retry_after=float(ra) if ra and ra.replace(".", "").isdigit() else 20)
        if r.status_code in (401, 403, 404):
            raise ProviderError(f"Cloud API error {r.status_code}: {r.text[:160]}", permanent=True)
        if r.status_code >= 400:
            raise ProviderError(f"Cloud API error {r.status_code}: {r.text[:160]}", retry_after=5 if r.status_code >= 500 else None)
        return r

    def generate(self, system, prompt, json_mode, temperature=0.3, max_tokens=2048):
        body = {"model": self.model, "temperature": temperature, "max_tokens": max_tokens,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}]}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        t = time.perf_counter()
        r = self._post(body, stream=False)
        d = r.json()
        wall = time.perf_counter() - t
        u = d.get("usage") or {}
        return LLMReply(d["choices"][0]["message"].get("content") or "", self.name, self.model, wall,
                        {"wall_s": round(wall, 2), "prompt_tokens": u.get("prompt_tokens"), "gen_tokens": u.get("completion_tokens")})

    def stream(self, system, messages, temperature=0.6, max_tokens=2048):
        body = {"model": self.model, "temperature": temperature, "max_tokens": max_tokens, "stream": True,
                "messages": [{"role": "system", "content": system}] +
                            [{"role": "assistant" if m["role"] == "assistant" else "user", "content": m["text"]} for m in messages]}
        r = self._post(body, stream=True)
        try:
            r.encoding = "utf-8"  # SSE/NDJSON without charset: requests would assume ISO-8859-1 (mojibake "ChÃ o")
            for line in r.iter_lines(decode_unicode=True):
                if not line or not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    delta = json.loads(data)["choices"][0].get("delta", {}).get("content")
                except (json.JSONDecodeError, KeyError, IndexError):
                    continue
                if delta:
                    yield delta
        finally:
            r.close()


# ---------------------------------------------------------------------------------------------- config
ENV_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), ".env")


def load_env() -> dict:
    vals = {}
    if os.path.exists(ENV_PATH):
        for line in open(ENV_PATH, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                vals[k.strip()] = v.strip().strip('"')
    for k in ("GEMINI_API_KEY", "GEMINI_MODEL", "OLLAMA_URL", "OLLAMA_MODEL", "LLM_PRIMARY", "CLOUD_PRESET",
              "CLOUD_BASE_URL", "CLOUD_API_KEY", "CLOUD_MODEL"):
        if os.environ.get(k):
            vals[k] = os.environ[k]
    return vals


def save_env(updates: dict) -> None:
    """Persist settings to the local, git-ignored .env file (server-side only)."""
    vals = {}
    if os.path.exists(ENV_PATH):
        vals = {k: v for k, v in (l.strip().split("=", 1) for l in open(ENV_PATH, encoding="utf-8")
                                  if "=" in l and not l.strip().startswith("#"))}
    for k, v in updates.items():
        if v is None:
            vals.pop(k, None)
        else:
            vals[k] = str(v)
    with open(ENV_PATH, "w", encoding="utf-8") as f:
        f.write("# Local secrets/config. Never commit this file.\n")
        for k, v in vals.items():
            f.write(f"{k}={v}\n")
