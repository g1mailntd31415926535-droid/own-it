// Examiner voice. Preferred: local neural Kokoro TTS served by the backend (/api/tts, free and offline).
// Fallback: the browser's SpeechSynthesis. The spoken text is always exactly the displayed question.
export function ttsSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

/** English browser voices, most natural first (Edge "Natural"/"Online" and Google network voices sound best). */
export function englishVoices(): SpeechSynthesisVoice[] {
  if (!ttsSupported()) return [];
  const rank = (v: SpeechSynthesisVoice) => (/natural|neural/i.test(v.name) ? 0 : /online|google/i.test(v.name) ? 1 : 2);
  return speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en")).sort((a, b) => rank(a) - rank(b));
}

export function onVoicesChanged(cb: () => void): () => void {
  if (!ttsSupported()) return () => undefined;
  speechSynthesis.addEventListener("voiceschanged", cb);
  return () => speechSynthesis.removeEventListener("voiceschanged", cb);
}

export interface VoiceOptions {
  engine?: "kokoro" | "browser";
  kokoroVoice?: string;
  browserVoice?: string;
}

let current: HTMLAudioElement | null = null;

function speakBrowser(text: string, voiceURI?: string, startTimeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!ttsSupported()) return reject(new Error("Speech synthesis is not supported in this browser"));
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US";
    u.rate = 0.97;
    const v = englishVoices().find((x) => x.voiceURI === voiceURI) ?? englishVoices()[0];
    if (v) u.voice = v;
    let started = false;
    const t = setTimeout(() => {
      if (!started) {
        speechSynthesis.cancel();
        reject(new Error("Speech synthesis did not start (no English voice available?)"));
      }
    }, startTimeoutMs);
    u.onstart = () => { started = true; };
    u.onend = () => { clearTimeout(t); resolve(); };
    u.onerror = (e) => {
      clearTimeout(t);
      if (e.error === "interrupted" || e.error === "canceled") resolve();
      else reject(new Error(`Speech synthesis failed: ${e.error}`));
    };
    speechSynthesis.speak(u);
  });
}

async function speakKokoro(text: string, voice = "af_heart"): Promise<void> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  const r = await fetch("/api/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, voice }), signal: ac.signal });
  clearTimeout(timer);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `TTS HTTP ${r.status}`);
  const url = URL.createObjectURL(await r.blob());
  try {
    await new Promise<void>((resolve, reject) => {
      const a = new Audio(url);
      current = a;
      a.onended = () => resolve();
      a.onpause = () => { if (a.currentTime < a.duration) resolve(); }; // stopped by stopSpeaking()
      a.onerror = () => reject(new Error("Could not play the examiner audio"));
      a.play().catch(reject);
    });
  } finally {
    current = null;
    URL.revokeObjectURL(url);
  }
}

/** Speaks `text` and resolves when finished. Kokoro first (if chosen), browser voice as fallback. */
export async function speak(text: string, opts: VoiceOptions | string = {}): Promise<void> {
  const o: VoiceOptions = typeof opts === "string" ? { engine: "browser", browserVoice: opts } : opts;
  if ((o.engine ?? "kokoro") === "kokoro") {
    try {
      return await speakKokoro(text, o.kokoroVoice);
    } catch {
      /* fall through to the browser voice */
    }
  }
  return speakBrowser(text, o.browserVoice);
}

export function stopSpeaking() {
  if (current) current.pause();
  if (ttsSupported()) speechSynthesis.cancel();
}

/** Voice options from the user's preferences. */
export function voiceOpts(p: { ttsEngine?: string; kokoroVoice?: string; ttsVoice?: string }): VoiceOptions {
  return { engine: p.ttsEngine === "browser" ? "browser" : "kokoro", kokoroVoice: p.kokoroVoice || undefined, browserVoice: p.ttsVoice || undefined };
}

export interface KokoroVoice { id: string; label: string }
export async function kokoroVoices(): Promise<{ available: boolean; detail: string; voices: KokoroVoice[] }> {
  try {
    const r = await fetch("/api/tts/voices");
    return await r.json();
  } catch {
    return { available: false, detail: "Backend not reachable", voices: [] };
  }
}
