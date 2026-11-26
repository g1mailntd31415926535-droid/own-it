// Reusable microphone -> Speech Engine session hook (shared by Listen, Presentation and Defense).
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { startCapture, type CaptureHandle } from "../lib/audio";
import { StreamClient, type ConnState } from "../lib/stream";
import { applyEvent, emptyTranscript, type Segment, type TranscriptState, type Translation } from "../lib/transcript";

export type RecState = "idle" | "starting" | "recording" | "paused" | "stopping";

export interface StartOptions {
  language: string;
  translationMode: string;
  translationBackend?: string;
  termHint?: boolean;
  micId?: string;
  draft?: string; // engine:model:device
  final?: string; // engine:model:device | off
  onSegment?: (s: Segment) => void;
  onTranslation?: (t: Translation & { kind: string }) => void;
}

export interface StopResult {
  sessionId: string | null;
  segments: Segment[];
  translations: Record<number, Translation>;
  metrics: unknown;
  flushed: boolean; // true when the server confirmed every queued result was finalized
}

function reducer(s: TranscriptState, a: any): TranscriptState { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (a.type === "reset") return emptyTranscript;
  return applyEvent(s, a);
}

function parseAsr(spec?: string) {
  if (!spec || spec === "off") return null;
  const [engine, model, device] = spec.split(":");
  return { engine, model, device };
}

export function useSpeech() {
  const [state, setState] = useState<RecState>("idle");
  const [conn, setConn] = useState<ConnState>("disconnected");
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [metrics, setMetrics] = useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [transcript, dispatch] = useReducer(reducer, emptyTranscript);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const client = useRef<StreamClient | null>(null);
  const capture = useRef<CaptureHandle | null>(null);
  const stateRef = useRef<RecState>("idle");
  const gateRef = useRef(true); // explicit microphone gate: frames are dropped while closed (e.g. during TTS)
  const latest = useRef<{ segs: Segment[]; tr: Record<number, Translation> }>({ segs: [], tr: {} });
  const stopWaiter = useRef<((ev: any) => void) | null>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const opts = useRef<StartOptions | null>(null);
  stateRef.current = state;

  const onEvent = useCallback((ev: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    switch (ev.type) {
      case "metrics":
        setMetrics(ev);
        return;
      case "status":
        setStatus(ev.message);
        return;
      case "error":
        setError(ev.message);
        return;
      case "ready":
        setSessionId(ev.session_id);
        return;
      case "stopped":
        stopWaiter.current?.(ev);
        return;
      case "segment":
        if (!latest.current.segs.some((s) => s.id === ev.segment.id)) latest.current.segs.push(ev.segment);
        opts.current?.onSegment?.(ev.segment);
        break;
      case "translation":
        if (ev.kind === "final") latest.current.tr[ev.id] = ev;
        opts.current?.onTranslation?.(ev);
        break;
    }
    dispatch(ev);
  }, []);

  const cleanup = () => {
    capture.current?.stop();
    capture.current = null;
    client.current?.close();
    client.current = null;
    setLevel(0);
  };

  const start = useCallback(async (o: StartOptions): Promise<void> => {
    if (stateRef.current !== "idle") return;
    opts.current = o;
    setError(null);
    setStatus("");
    dispatch({ type: "reset" });
    latest.current = { segs: [], tr: {} };
    setState("starting");
    try {
      const c = new StreamClient({ onEvent, onState: setConn });
      client.current = c;
      await c.connect();
      const draft = parseAsr(o.draft);
      const msg: Record<string, unknown> = {
        type: "start", language: o.language, term_hint: !!o.termHint,
        translation: { mode: o.translationMode, backend: o.translationBackend ?? "opus-mt" },
      };
      if (draft) msg.asr = draft;
      if (o.final !== undefined) msg.final_asr = parseAsr(o.final);
      c.sendJson(msg);
      capture.current = await startCapture(
        o.micId || undefined,
        (pcm) => {
          if (stateRef.current === "recording" && gateRef.current) c.sendAudio(pcm);
        },
        (rms) => setLevel(gateRef.current ? rms : 0),
      );
      setState("recording");
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      const name = e?.name === "NotAllowedError" ? "Microphone permission was denied. Allow microphone access in the browser and try again." :
        e?.name === "NotFoundError" ? "No microphone was found." : e?.message ?? String(e);
      setError(name);
      cleanup();
      setState("idle");
      throw new Error(name);
    }
  }, [onEvent]);

  const pause = useCallback(() => {
    client.current?.sendJson({ type: "pause" });
    setState("paused");
  }, []);

  const resume = useCallback(() => {
    client.current?.sendJson({ type: "resume" });
    setState("recording");
  }, []);

  /** Stops capture, waits until the server has finalized every queued utterance (final pass + translations). */
  const stop = useCallback(async (timeoutMs = 45000): Promise<StopResult> => {
    if (stateRef.current === "idle") return { sessionId, segments: latest.current.segs, translations: latest.current.tr, metrics: null, flushed: true };
    setState("stopping");
    capture.current?.stop();
    capture.current = null;
    setLevel(0);
    const c = client.current;
    const ev = await new Promise<any>((resolve) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      stopWaiter.current = resolve;
      c?.sendJson({ type: "stop" });
      setTimeout(() => resolve(null), timeoutMs);
    });
    stopWaiter.current = null;
    const res: StopResult = {
      sessionId: client.current?.id ?? sessionId,
      segments: [...latest.current.segs].sort((a, b) => a.id - b.id),
      translations: { ...latest.current.tr },
      metrics: ev?.metrics ?? null,
      flushed: !!ev,
    };
    cleanup();
    setState("idle");
    return res;
  }, [sessionId]);

  const setLanguage = useCallback((language: string) => {
    if (stateRef.current === "recording" || stateRef.current === "paused") client.current?.sendJson({ type: "set_language", language });
  }, []);

  const setGate = useCallback((open: boolean) => {
    gateRef.current = open;
  }, []);

  useEffect(() => () => cleanup(), []);

  return { state, conn, level, error, status, metrics, transcript, sessionId, start, pause, resume, stop, setLanguage, setGate };
}

export type SpeechApi = ReturnType<typeof useSpeech>;
