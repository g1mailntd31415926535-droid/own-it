import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { listMicrophones, startCapture, type CaptureHandle } from "../../lib/audio";
import { StreamClient, type ConnState } from "../../lib/stream";
import { applyEvent, emptyTranscript, exportTxt, fmtTime, type TranscriptState } from "../../lib/transcript";

type RecState = "idle" | "starting" | "recording" | "paused" | "stopping";

interface Options {
  asr: Record<string, string[]>;
  openvino_devices: string[];
  translation: Record<string, boolean>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Metrics = { system?: any; session?: any };

function reducer(s: TranscriptState, a: any): TranscriptState {
  if (a.type === "reset") return emptyTranscript;
  return applyEvent(s, a);
}

const LANG_LABEL: Record<string, string> = { en: "EN", vi: "VI" };

export default function EngineBench() {
  const [opts, setOpts] = useState<Options | null>(null);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState<string>("");
  const [engine, setEngine] = useState("faster-whisper");
  const [model, setModel] = useState("base");
  const [device, setDevice] = useState("cpu");
  const [finalPass, setFinalPass] = useState("openvino:small:GPU");
  const [language, setLanguageState] = useState<string>(() => loadPref("language", "auto", ["auto", "en", "vi"]));
  const [trMode, setTrMode] = useState("auto");
  const [termHint, setTermHint] = useState(() => loadPref("termHint", "off", ["on", "off"]) === "on");
  const [trBackend, setTrBackend] = useState("opus-mt");
  const [rec, setRec] = useState<RecState>("idle");
  const [conn, setConn] = useState<ConnState>("disconnected");
  const [status, setStatus] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [level, setLevel] = useState(0);
  const [metrics, setMetrics] = useState<Metrics>({});
  const [elapsed, setElapsed] = useState(0);
  const [t, dispatch] = useReducer(reducer, emptyTranscript);

  const client = useRef<StreamClient | null>(null);
  const capture = useRef<CaptureHandle | null>(null);
  const recRef = useRef<RecState>("idle");
  const timer = useRef<{ startedAt: number; accumulated: number } | null>(null);
  recRef.current = rec;

  const addError = useCallback((m: string) => setErrors((e) => [...e.slice(-4), `${new Date().toLocaleTimeString()} ${m}`]), []);

  // ---- options + microphones ----
  useEffect(() => {
    fetch("/api/options")
      .then((r) => r.json())
      .then(setOpts)
      .catch(() => addError("Backend not reachable at /api/options"));
    const refresh = () => listMicrophones().then(setMics).catch(() => undefined);
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", refresh);
  }, [addError]);

  // ---- session timer (uses wall clock, robust to background-tab timer throttling) ----
  useEffect(() => {
    const id = setInterval(() => {
      const tm = timer.current;
      if (!tm) return;
      setElapsed(tm.accumulated + (recRef.current === "recording" ? (Date.now() - tm.startedAt) / 1000 : 0));
    }, 250);
    return () => clearInterval(id);
  }, []);

  const onEvent = useCallback(
    (ev: any) => {
      switch (ev.type) {
        case "metrics":
          setMetrics({ system: ev.system, session: ev.session });
          return;
        case "status":
          setStatus(ev.message);
          return;
        case "error":
          addError(ev.message);
          return;
        case "ready":
          setStatus(`Recording · session ${ev.session_id}`);
          return;
        case "stopped":
          setStatus("Stopped");
          setMetrics((m) => ({ ...m, session: ev.metrics }));
          return;
        default:
          dispatch(ev);
      }
    },
    [addError],
  );

  // ---- controls ----
  const setLanguage = (l: string) => {
    setLanguageState(l);
    savePref("language", l);
    // switching during recording: the server applies it from the next decode; audio and text are kept
    if (recRef.current === "recording" || recRef.current === "paused") client.current?.sendJson({ type: "set_language", language: l });
  };

  const start = async () => {
    setErrors([]);
    dispatch({ type: "reset" });
    setRec("starting");
    try {
      const c = new StreamClient({ onEvent, onState: setConn });
      client.current = c;
      await c.connect();
      const [fe, fm, fd] = finalPass.split(":");
      c.sendJson({
        type: "start",
        asr: { engine, model, device },
        final_asr: finalPass === "off" ? null : { engine: fe, model: fm, device: fd },
        language,
        term_hint: termHint,
        translation: { mode: trMode, backend: trBackend },
      });
      capture.current = await startCapture(
        micId || undefined,
        (pcm) => {
          if (recRef.current === "recording") c.sendAudio(pcm);
        },
        (rms) => setLevel(rms),
      );
      // refresh labels now that permission was granted
      listMicrophones().then(setMics).catch(() => undefined);
      timer.current = { startedAt: Date.now(), accumulated: 0 };
      setElapsed(0);
      setRec("recording");
    } catch (e: any) {
      addError(e?.message ?? String(e));
      capture.current?.stop();
      client.current?.close();
      setRec("idle");
    }
  };

  const pause = () => {
    client.current?.sendJson({ type: "pause" });
    if (timer.current) timer.current.accumulated += (Date.now() - timer.current.startedAt) / 1000;
    setRec("paused");
  };
  const resume = () => {
    client.current?.sendJson({ type: "resume" });
    if (timer.current) timer.current.startedAt = Date.now();
    setRec("recording");
  };
  const stop = async () => {
    if (rec === "recording" && timer.current) timer.current.accumulated += (Date.now() - timer.current.startedAt) / 1000;
    setRec("stopping");
    capture.current?.stop();
    capture.current = null;
    setLevel(0);
    client.current?.sendJson({ type: "stop" });
    // wait for the server's "stopped" (final flush) before closing
    const c = client.current;
    setTimeout(() => {
      c?.close();
      setRec("idle");
    }, 4000);
  };

  const download = () => {
    const meta = `Transcript · ${new Date().toISOString()} · ${engine}/${model} · language=${language}`;
    const blob = new Blob([exportTxt(t, meta)], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `transcript-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const busy = rec !== "idle";
  const models = opts?.asr?.[engine] ?? ["tiny", "base", "small"];
  const sm = metrics.session;
  const sys = metrics.system;
  const lat = sm?.latency ?? {};

  return (
    <div className="flex h-[calc(100vh-120px)] min-h-[560px] flex-col overflow-hidden rounded-xl text-[14px] ring-1 ring-line">
      {/* header */}
      <header className="flex items-center justify-between border-b border-gray-200 px-5 py-3">
        <div className="flex items-baseline gap-3">
          <h1 className="text-[15px] font-semibold tracking-tight">Live Speech Engine</h1>
          <span className="text-xs text-gray-500">local · free · benchmark</span>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <ConnPill state={conn} />
          <span className="font-mono tabular-nums text-gray-700">{fmtTime(elapsed)}</span>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* controls */}
        <aside className="flex w-72 shrink-0 flex-col gap-4 overflow-y-auto border-r border-gray-200 p-4">
          <Field label="Microphone">
            <select className={sel} value={micId} onChange={(e) => setMicId(e.target.value)} disabled={busy}>
              <option value="">System default</option>
              {mics.map((m, i) => (
                <option key={m.deviceId || i} value={m.deviceId}>
                  {m.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>
            <LevelMeter level={level} active={rec === "recording"} />
          </Field>

          <Field label="Accurate final pass">
            <select className={sel} value={finalPass} onChange={(e) => setFinalPass(e.target.value)} disabled={busy}>
              {(opts?.openvino_devices ?? []).includes("GPU") && <option value="openvino:small:GPU">Whisper small · Intel GPU (recommended)</option>}
              <option value="openvino:small:CPU">Whisper small · OpenVINO CPU</option>
              <option value="faster-whisper:small:cpu">Whisper small · faster-whisper CPU</option>
              <option value="off">Off (live stream only)</option>
            </select>
          </Field>
          <Field label={finalPass === "off" ? "Recognition engine" : "Live draft engine"}>
            <select
              className={sel}
              value={engine}
              disabled={busy}
              onChange={(e) => {
                setEngine(e.target.value);
                setDevice(e.target.value === "openvino" ? "CPU" : "cpu");
              }}
            >
              <option value="faster-whisper">faster-whisper (CPU INT8)</option>
              <option value="openvino">OpenVINO GenAI (INT8)</option>
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Model">
              <select className={sel} value={model} onChange={(e) => setModel(e.target.value)} disabled={busy}>
                {models.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </Field>
            <Field label="Device">
              <select className={sel} value={device} onChange={(e) => setDevice(e.target.value)} disabled={busy || engine !== "openvino"}>
                {engine === "openvino" ? (opts?.openvino_devices ?? ["CPU"]).map((d) => <option key={d}>{d}</option>) : <option>cpu</option>}
              </select>
            </Field>
          </div>
          <Field label="Spoken language">
            <select className={sel} value={language} onChange={(e) => setLanguage(e.target.value)} disabled={rec === "starting" || rec === "stopping"}>
              <option value="auto">Auto (EN / VI)</option>
              <option value="en">English</option>
              <option value="vi">Vietnamese</option>
            </select>
            <span className="text-[11px] text-gray-400">
              {language === "auto" ? "Detects EN or VI per sentence." : "Fixed language: no detection, lowest latency."} Can be changed while recording.
            </span>
            <label className="flex items-center gap-2 text-[12px] text-gray-600">
              <input
                type="checkbox"
                checked={termHint}
                disabled={busy}
                onChange={(e) => {
                  setTermHint(e.target.checked);
                  savePref("termHint", e.target.checked ? "on" : "off");
                }}
              />
              Tech-term hint for Vietnamese (keeps English AI terms)
            </label>
          </Field>
          <Field label="Translation">
            <select className={sel} value={trMode} onChange={(e) => setTrMode(e.target.value)} disabled={busy}>
              <option value="auto">Auto (EN ↔ VI)</option>
              <option value="en-vi">English → Vietnamese</option>
              <option value="vi-en">Vietnamese → English</option>
              <option value="off">Off</option>
            </select>
            <select className={sel} value={trBackend} onChange={(e) => setTrBackend(e.target.value)} disabled={busy || trMode === "off"}>
              <option value="opus-mt">OPUS-MT · fast (Apache-2.0)</option>
              {opts?.translation?.vinai && <option value="vinai">VinAI v2 · higher quality (AGPL-3.0)</option>}
            </select>
          </Field>

          <div className="mt-1 grid grid-cols-2 gap-2">
            {rec === "idle" || rec === "starting" ? (
              <button className={`${btn} col-span-2 bg-gray-900 text-white hover:bg-gray-800`} onClick={start} disabled={rec === "starting"}>
                {rec === "starting" ? "Starting…" : "Start recording"}
              </button>
            ) : (
              <>
                {rec === "paused" ? (
                  <button className={`${btn} border border-gray-300 hover:bg-gray-50`} onClick={resume}>
                    Resume
                  </button>
                ) : (
                  <button className={`${btn} border border-gray-300 hover:bg-gray-50`} onClick={pause} disabled={rec !== "recording"}>
                    Pause
                  </button>
                )}
                <button className={`${btn} bg-red-600 text-white hover:bg-red-700`} onClick={stop} disabled={rec === "stopping"}>
                  {rec === "stopping" ? "Finishing…" : "Stop"}
                </button>
              </>
            )}
            <button className={`${btn} col-span-2 border border-gray-300 hover:bg-gray-50`} onClick={download} disabled={!t.segments.length}>
              Export transcript (.txt)
            </button>
          </div>

          {status && <p className="text-xs text-gray-500">{status}</p>}
          {errors.length > 0 && (
            <div className="rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">
              {errors.map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}
        </aside>

        {/* transcripts */}
        <main className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-gray-200">
          <Panel title="Original" badge={t.language ? `detected ${LANG_LABEL[t.language] ?? t.language}` : undefined}>
            {t.segments.map((s) => (
              <Line key={s.id} time={s.start} lang={s.language}>
                {s.text}
              </Line>
            ))}
            {t.pending && (
              <Line time={null} lang={null}>
                <span className="text-gray-500" title="Draft: being re-checked by the accurate final pass">
                  {t.pending}
                </span>
              </Line>
            )}
            {(t.committed || t.provisional) && (
              <Line time={null} lang={t.language}>
                <span className={finalPass === "off" ? "" : "text-gray-500"}>{t.committed} </span>
                <span className="text-gray-400 italic">{t.provisional}</span>
              </Line>
            )}
            {!t.segments.length && !t.committed && !t.provisional && !t.pending && <Empty rec={rec} />}
          </Panel>
          <Panel title="Translation" badge={trMode === "off" ? "off" : undefined}>
            {t.segments.map((s) => {
              const tr = t.translations[s.id];
              return (
                <Line key={s.id} time={s.start} lang={tr?.tgt ?? null}>
                  {tr ? tr.text : s.language && trMode !== "off" ? <span className="text-gray-300">…</span> : null}
                </Line>
              );
            })}
            {t.previewTranslation && (
              <Line time={null} lang={null}>
                <span className="text-gray-400 italic">{t.previewTranslation}</span>
              </Line>
            )}
          </Panel>
        </main>
      </div>

      {/* metrics */}
      <footer className="grid grid-cols-4 gap-x-6 gap-y-1 border-t border-gray-200 bg-gray-50/60 px-5 py-2 text-xs md:grid-cols-8">
        <Stat label="Provisional latency p50" value={sec(lat.provisional_p50)} />
        <Stat label="Final latency p50" value={sec(lat.final_p50)} />
        <Stat label="Translation latency p50" value={sec(sm?.translation?.p50)} />
        <Stat label="Real-time factor" value={sm?.rtf != null ? sm.rtf.toFixed(2) : "–"} />
        <Stat
          label="Lag · final queue"
          value={sm ? `${sm.lag_s.toFixed(1)}s · ${sm.final_pass?.backlog ?? 0}` : "–"}
        />
        <Stat label="CPU (system)" value={sys ? `${Math.round(sys.cpu_pct)}%` : "–"} />
        <Stat label="RAM (engine)" value={sys ? `${sys.proc_rss_mb} MB` : "–"} />
        <Stat label="Dropped audio" value={sm ? `${sm.dropped_audio_s}s / ${sm.dropped_frames} fr` : "–"} />
      </footer>
    </div>
  );
}

function loadPref(key: string, fallback: string, allowed: string[]): string {
  try {
    const v = localStorage.getItem(`speech-engine.${key}`);
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function savePref(key: string, value: string) {
  try {
    localStorage.setItem(`speech-engine.${key}`, value);
  } catch {
    /* storage unavailable (private mode): preference just isn't remembered */
  }
}

const sel = "w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-[13px] focus:border-gray-500 focus:outline-none disabled:bg-gray-50 disabled:text-gray-500";
const btn = "rounded-md px-3 py-2 text-[13px] font-medium transition disabled:opacity-50";

function sec(v: number | null | undefined) {
  return v == null ? "–" : `${v.toFixed(2)} s`;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[11px] font-medium tracking-wide text-gray-500 uppercase">{label}</span>
      {children}
    </label>
  );
}

function LevelMeter({ level, active }: { level: number; active: boolean }) {
  const pct = Math.min(100, Math.round(Math.sqrt(level) * 180));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100" aria-label="microphone level">
      <div className={`h-full rounded-full transition-[width] duration-75 ${active ? "bg-emerald-500" : "bg-gray-300"}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function ConnPill({ state }: { state: ConnState }) {
  const map: Record<ConnState, string> = {
    connected: "bg-emerald-500",
    connecting: "bg-amber-400",
    reconnecting: "bg-amber-500 animate-pulse",
    disconnected: "bg-gray-300",
  };
  return (
    <span className="flex items-center gap-1.5 text-gray-600">
      <span className={`h-2 w-2 rounded-full ${map[state]}`} />
      {state}
    </span>
  );
}

function Panel({ title, badge, children }: { title: string; badge?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  return (
    <section className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between px-5 pt-4 pb-2">
        <h2 className="text-[11px] font-semibold tracking-wide text-gray-500 uppercase">{title}</h2>
        {badge && <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600">{badge}</span>}
      </div>
      <div
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 pb-6 leading-relaxed"
      >
        {children}
      </div>
    </section>
  );
}

function Line({ time, lang, children }: { time: number | null; lang: string | null; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="w-10 shrink-0 pt-0.5 font-mono text-[11px] text-gray-400 tabular-nums">{time == null ? "" : fmtTime(time)}</span>
      <span className="w-5 shrink-0 pt-0.5 text-[10px] font-medium text-gray-400">{lang ? LANG_LABEL[lang] ?? lang : ""}</span>
      <p className="min-w-0 flex-1 text-[15px] text-gray-900">{children}</p>
    </div>
  );
}

function Empty({ rec }: { rec: RecState }) {
  return <p className="pt-8 text-center text-sm text-gray-400">{rec === "recording" ? "Listening… start speaking." : "Press Start recording and speak."}</p>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-[10px] tracking-wide text-gray-500 uppercase">{label}</span>
      <span className="font-mono text-[13px] text-gray-900 tabular-nums">{value}</span>
    </div>
  );
}
