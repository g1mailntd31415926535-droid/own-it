// Practical microphone diagnostics. Offline WER on recorded clips cannot tell whether a real microphone is the
// problem, so this runs the real speech engine on a 12-second live test: 3 s of silence (noise floor, and whether
// silence produces hallucinated text), then one reference sentence (level, clipping, signal-to-noise, word match).
// Nothing is stored: the transcript lives only in this component.
import { useEffect, useRef, useState } from "react";
import { usePrefs } from "../../app/prefs";
import { listMicrophones } from "../../lib/audio";
import { useSpeech } from "../../speech/useSpeech";
import { Badge, Button, Notice, Waveform } from "../../ui/ui";

const REFERENCE = "Gradient descent updates the model weights in small steps to reduce the loss.";
const SILENCE_S = 3;
const TOTAL_S = 12;

interface Result {
  device: string;
  noiseDb: number;
  speechDb: number;
  snrDb: number;
  clipPct: number;
  transcript: string;
  silenceText: string;
  match: number;
  hallucinationsDropped: number;
  droppedAudioS: number;
  finalLatencyS: number | null;
}

const db = (rms: number) => (rms > 0 ? 20 * Math.log10(rms) : -100);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const words = (t: string) => t.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);

export default function MicCheck() {
  const { prefs } = usePrefs();
  const sp = useSpeech();
  const [phase, setPhase] = useState<"idle" | "silence" | "speak" | "finalizing" | "done">("idle");
  const [t, setT] = useState(0);
  const [res, setRes] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const levels = useRef<{ t: number; v: number }[]>([]);
  const t0 = useRef(0);

  useEffect(() => {
    if (phase === "silence" || phase === "speak") levels.current.push({ t: (performance.now() - t0.current) / 1000, v: sp.level });
  }, [sp.level, phase]);

  useEffect(() => {
    if (phase !== "silence" && phase !== "speak") return;
    const id = setInterval(() => {
      const el = (performance.now() - t0.current) / 1000;
      setT(el);
      if (el >= SILENCE_S && phase === "silence") setPhase("speak");
      if (el >= TOTAL_S) { clearInterval(id); void finish(); }
    }, 100);
    return () => clearInterval(id);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    setErr(null); setRes(null); levels.current = [];
    try {
      await sp.start({ language: "en", translationMode: "off", micId: prefs.micId, termHint: false, draft: prefs.draftEngine, final: prefs.finalEngine });
      t0.current = performance.now();
      setT(0);
      setPhase("silence");
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      setErr(e?.message ?? String(e));
      setPhase("idle");
    }
  };

  async function finish() {
    setPhase("finalizing");
    const out = await sp.stop();
    const mics = await listMicrophones().catch(() => []);
    const device = mics.find((m) => m.deviceId === prefs.micId)?.label || mics[0]?.label || "System default";
    const quiet = levels.current.filter((x) => x.t > 0.5 && x.t < SILENCE_S - 0.2).map((x) => x.v);
    const loud = levels.current.filter((x) => x.t >= SILENCE_S).map((x) => x.v);
    const noise = pct(quiet, 0.5), speech = pct(loud, 0.9);
    const segs = out.segments as { text: string; start: number; end: number }[];
    const transcript = segs.map((s) => s.text).join(" ").trim();
    const silenceText = segs.filter((s) => s.end <= SILENCE_S + 0.3).map((s) => s.text).join(" ").trim();
    const ref = new Set(words(REFERENCE));
    const got = words(transcript);
    const m = out.metrics as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    setRes({
      device, noiseDb: db(noise), speechDb: db(speech), snrDb: db(speech) - db(noise),
      clipPct: loud.length ? (100 * loud.filter((v) => v > 0.7).length) / loud.length : 0,
      transcript, silenceText,
      match: ref.size ? [...ref].filter((w) => got.includes(w)).length / ref.size : 0,
      hallucinationsDropped: m?.hallucinations_dropped ?? 0, droppedAudioS: m?.dropped_audio_s ?? 0,
      finalLatencyS: m?.latency?.final_p50 ?? null,
    });
    setPhase("done");
  }

  const advice: string[] = [];
  if (res) {
    if (res.speechDb < -32) advice.push("Your voice is quiet: move closer to the microphone or raise the input level in Windows Sound settings.");
    if (res.noiseDb > -45) advice.push("The room or microphone is noisy: background noise reduces accuracy and can cause hallucinated words.");
    if (res.snrDb < 15) advice.push("Speech is less than 15 dB above the noise: expect recognition errors. A headset microphone usually helps.");
    if (res.clipPct > 2) advice.push("The signal clips (too loud): lower the input level.");
    if (res.silenceText) advice.push("Text appeared during silence: possible hallucination. It should have been filtered; please report it.");
    if (res.match < 0.7 && res.snrDb >= 15) advice.push("Audio looks fine but the words do not match well: try a fixed language (English) and speak at a steady pace.");
  }
  const busy = phase === "silence" || phase === "speak" || phase === "finalizing";
  return (
    <div className="flex flex-col gap-4 rounded-2xl bg-paper px-6 py-5 shadow-soft">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[14.5px] font-semibold">Microphone check</div>
          <div className="text-[12.5px] text-mute">12 s live test with the real speech engine. Nothing is saved.</div>
        </div>
        <Button variant={busy ? "subtle" : "primary"} disabled={busy} onClick={run}>{phase === "done" ? "Run again" : "Start test"}</Button>
      </div>
      {busy && (
        <div className="flex flex-col items-center gap-3 py-2 text-center">
          <p className="font-display text-[20px]">
            {phase === "silence" ? `Stay silent… ${Math.max(0, Math.ceil(SILENCE_S - t))}` : phase === "speak" ? <>Now read aloud: “{REFERENCE}”</> : "Finalizing…"}
          </p>
          <div className="w-full max-w-[420px]"><Waveform level={sp.level} active={phase !== "finalizing"} height={44} /></div>
          {phase === "speak" && <div className="text-[12px] text-faint">{Math.max(0, Math.ceil(TOTAL_S - t))} s left</div>}
        </div>
      )}
      {err && <Notice tone="rec">{err}</Notice>}
      {res && (
        <>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-3">
            <div><dt className="text-mute">Device</dt><dd className="truncate font-medium">{res.device}</dd></div>
            <div><dt className="text-mute">Sample rate</dt><dd className="font-medium">16 kHz mono</dd></div>
            <div><dt className="text-mute">Noise floor</dt><dd className="font-medium tabular-nums">{res.noiseDb.toFixed(0)} dBFS</dd></div>
            <div><dt className="text-mute">Speech level</dt><dd className="font-medium tabular-nums">{res.speechDb.toFixed(0)} dBFS</dd></div>
            <div><dt className="text-mute">Signal / noise</dt><dd className="font-medium tabular-nums">{res.snrDb.toFixed(0)} dB <Badge tone={res.snrDb >= 25 ? "ok" : res.snrDb >= 15 ? "neutral" : "warn"}>{res.snrDb >= 25 ? "good" : res.snrDb >= 15 ? "fair" : "poor"}</Badge></dd></div>
            <div><dt className="text-mute">Clipping</dt><dd className="font-medium tabular-nums">{res.clipPct.toFixed(1)}%</dd></div>
            <div><dt className="text-mute">Word match</dt><dd className="font-medium tabular-nums">{Math.round(res.match * 100)}%</dd></div>
            <div><dt className="text-mute">Silence → text</dt><dd className="font-medium">{res.silenceText ? <Badge tone="warn">“{res.silenceText}”</Badge> : <Badge tone="ok">none</Badge>}</dd></div>
            <div><dt className="text-mute">Final text delay</dt><dd className="font-medium tabular-nums">{res.finalLatencyS != null ? `${res.finalLatencyS.toFixed(1)} s` : "n/a"}</dd></div>
            <div><dt className="text-mute">Hallucinations filtered</dt><dd className="font-medium tabular-nums">{res.hallucinationsDropped}{res.droppedAudioS ? ` · ${res.droppedAudioS}s audio dropped` : ""}</dd></div>
          </dl>
          <div className="text-[13.5px]"><span className="text-mute">Recognised: </span>{res.transcript || <i className="text-faint">nothing</i>}</div>
          {advice.length ? <Notice tone="warn"><ul className="list-disc pl-4">{advice.map((a) => <li key={a}>{a}</li>)}</ul></Notice> : <Notice tone="ok">Microphone and recognition look healthy.</Notice>}
          <p className="text-[12px] text-faint">The browser applies echo cancellation, noise suppression and auto gain before the engine. Levels are measured after that processing.</p>
        </>
      )}
    </div>
  );
}
