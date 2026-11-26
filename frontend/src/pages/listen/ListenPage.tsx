// Module A — Knowledge Acquisition: live transcript + translation (left) and AI workspace (right).
import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useNavGuard } from "../../app/guard";
import { usePrefs } from "../../app/prefs";
import { db, uid } from "../../db/db";
import { listMicrophones } from "../../lib/audio";
import { useLLMStatus } from "../../llm/useLLMStatus";
import { useSpeech } from "../../speech/useSpeech";
import { Button, Dialog, MicLevel, Notice, Select, Tabs, fmtClock } from "../../ui/ui";
import { AIWorkspace } from "./AIWorkspace";
import { TranscriptView, type DisplayMode } from "./TranscriptView";
import { useAnalysis } from "./useAnalysis";

const compact = "h-9 rounded-full py-0 pl-4 text-[13px] shadow-none ring-line";

export default function ListenPage() {
  const { prefs, set } = usePrefs();
  const sp = useSpeech();
  const nav = useNavigate();
  const llmStatus = useLLMStatus();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const clock = useRef<{ startedAt: number; acc: number } | null>(null);
  const pendingTr = useRef<Record<number, { text: string; tgt: string }>>({});
  const [focusSeg, setFocusSeg] = useState<number | null>(null);
  const [aiWidth, setAiWidth] = useState(40);
  const [aiOpen, setAiOpen] = useState(true);
  const [notice, setNotice] = useState(false);
  const [finishing, setFinishing] = useState(false);

  const recording = sp.state === "recording" || sp.state === "paused" || sp.state === "starting";
  useNavGuard(recording || finishing ? "A recording is in progress. Leaving stops capturing new speech; finalized text is already saved." : null);

  const segments = useLiveQuery(() => (sessionId ? db.segments.where("sessionId").equals(sessionId).sortBy("segId") : []), [sessionId]) ?? [];
  const concepts = useLiveQuery(() => db.concepts.toArray(), []) ?? [];
  const savedKeys = useMemo(() => new Set(concepts.map((c) => c.keyword.toLowerCase())), [concepts]);
  const savedList = useMemo(() => [...savedKeys], [savedKeys]);
  const an = useAnalysis(sessionId, segments, {
    enabled: prefs.autoAnalysis && (prefs.llmNoticeAccepted || llmStatus.primary === "ollama") && sp.state === "recording" && llmStatus.ok,
    intervalMin: prefs.analysisIntervalMin, minNewWords: prefs.analysisMinNewWords, savedKeywords: savedList,
  });

  useEffect(() => {
    listMicrophones().then(setMics).catch(() => undefined);
  }, [sp.state]);

  useEffect(() => {
    const id = setInterval(() => {
      const c = clock.current;
      if (c) setElapsed(c.acc + (sp.state === "recording" ? (Date.now() - c.startedAt) / 1000 : 0));
    }, 250);
    return () => clearInterval(id);
  }, [sp.state]);

  const start = async () => {
    const id = uid();
    const t = title.trim() || `Session · ${new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
    setTitle(t);
    await db.sessions.add({ id, title: t, createdAt: Date.now(), durationS: 0, language: prefs.language, translationMode: prefs.translationMode, status: "recording", segmentCount: 0 });
    setSessionId(id);
    pendingTr.current = {};
    try {
      await sp.start({
        language: prefs.language, translationMode: prefs.translationMode, translationBackend: prefs.translationBackend,
        termHint: prefs.termHint, micId: prefs.micId, draft: prefs.draftEngine, final: prefs.finalEngine,
        onSegment: (s) => {
          const tr = pendingTr.current[s.id];
          void db.segments.add({ sessionId: id, segId: s.id, start: s.start, end: s.end, language: s.language, text: s.text, source: s.source, createdAt: Date.now(), translation: tr?.text, translationLang: tr?.tgt });
        },
        onTranslation: (t) => {
          if (t.kind !== "final") return;
          pendingTr.current[t.id] = { text: t.text, tgt: t.tgt };
          void db.segments.where("[sessionId+segId]").equals([id, t.id]).modify({ translation: t.text, translationLang: t.tgt });
        },
      });
      clock.current = { startedAt: Date.now(), acc: 0 };
      setElapsed(0);
      if (!prefs.llmNoticeAccepted && (llmStatus.primary === "gemini" || llmStatus.primary === "cloud")) setNotice(true);
    } catch {
      await db.sessions.delete(id);
      setSessionId(null);
    }
  };

  const pause = () => {
    if (clock.current) clock.current.acc += (Date.now() - clock.current.startedAt) / 1000;
    sp.pause();
  };
  const resume = () => {
    if (clock.current) clock.current.startedAt = Date.now();
    sp.resume();
  };
  const stop = async () => {
    if (!sessionId) return;
    setFinishing(true);
    if (sp.state === "recording" && clock.current) clock.current.acc += (Date.now() - clock.current.startedAt) / 1000;
    const dur = clock.current?.acc ?? elapsed;
    const res = await sp.stop();
    const have = new Set((await db.segments.where("sessionId").equals(sessionId).toArray()).map((s) => s.segId));
    for (const s of res.segments) {
      if (!have.has(s.id)) {
        const tr = res.translations[s.id];
        await db.segments.add({ sessionId, segId: s.id, start: s.start, end: s.end, language: s.language, text: s.text, source: s.source, createdAt: Date.now(), translation: tr?.text, translationLang: tr?.tgt });
      }
    }
    const count = await db.segments.where("sessionId").equals(sessionId).count();
    await db.sessions.update(sessionId, { status: "ended", endedAt: Date.now(), durationS: Math.round(dur), title: title.trim() || undefined, segmentCount: count });
    clock.current = null;
    setFinishing(false);
    nav(`/library/session/${sessionId}?fresh=1`);
  };

  const onCite = useCallback((id: number) => setFocusSeg(id), []);
  const clearFocus = useCallback(() => setFocusSeg(null), []);
  const dragging = useRef(false);

  const statusLabel = finishing ? "Finalizing" : { idle: sessionId ? "Stopped" : "Ready", starting: "Starting", recording: "Recording", paused: "Paused", stopping: "Finalizing" }[sp.state];
  const live = sp.state !== "idle" ? { pending: sp.transcript.pending, committed: sp.transcript.committed, provisional: sp.transcript.provisional, previewTranslation: sp.transcript.previewTranslation, language: sp.transcript.language } : null;
  const idle = sp.state === "idle" && !finishing;

  return (
    <div className="flex h-full flex-col">
      {/* header */}
      <header className="flex flex-wrap items-center gap-x-6 gap-y-3 px-8 pt-6 pb-4">
        <div className="min-w-0 flex-1">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Untitled session" aria-label="Session title"
            className="w-full max-w-[520px] truncate bg-transparent font-display text-[26px] leading-tight outline-none placeholder:text-faint" />
          <div className="mt-1 flex items-center gap-2.5 text-[13px] text-mute">
            <span className={`h-2 w-2 rounded-full ${sp.state === "recording" ? "rec-dot bg-rec" : sp.state === "paused" ? "bg-warn" : "bg-[#d6cfc4]"}`} />
            <span className="font-medium text-ink-2">{statusLabel}</span>
            <span className="font-mono tabular-nums">{fmtClock(elapsed)}</span>
            {sp.state === "recording" && <MicLevel level={sp.level} active />}
            {sp.conn === "reconnecting" && <span className="text-warn">· reconnecting…</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={prefs.micId} onChange={(e) => set("micId", e.target.value)} disabled={!idle} className={`${compact} w-[170px]`} aria-label="Microphone">
            <option value="">Default microphone</option>
            {mics.map((m, i) => <option key={m.deviceId || i} value={m.deviceId}>{m.label || `Microphone ${i + 1}`}</option>)}
          </Select>
          <Select value={prefs.language} aria-label="Spoken language" className={`${compact} w-[136px]`}
            onChange={(e) => { void set("language", e.target.value); sp.setLanguage(e.target.value); }}>
            <option value="auto">Auto (EN/VI)</option>
            <option value="en">English</option>
            <option value="vi">Vietnamese</option>
          </Select>
          <Select value={prefs.translationMode} onChange={(e) => set("translationMode", e.target.value)} disabled={!idle} className={`${compact} w-[156px]`} aria-label="Translation">
            <option value="auto">Translate EN ↔ VI</option>
            <option value="en-vi">EN → VI</option>
            <option value="vi-en">VI → EN</option>
            <option value="off">No translation</option>
          </Select>
          <div className="ml-1 flex items-center gap-2">
            {idle ? (
              <Button variant="rec" onClick={start} className="pl-4"><span className="h-2.5 w-2.5 rounded-full bg-white" />Start recording</Button>
            ) : (
              <>
                {sp.state === "paused" ? <Button onClick={resume}>Resume</Button> : <Button onClick={pause} disabled={sp.state !== "recording"}>Pause</Button>}
                <Button variant="primary" onClick={stop} disabled={finishing || sp.state === "starting" || sp.state === "stopping"}>{finishing ? "Finalizing…" : "Stop"}</Button>
              </>
            )}
          </div>
        </div>
      </header>
      {sp.error && <div className="px-8 pb-3"><Notice tone="rec">{sp.error}</Notice></div>}

      {/* workspace */}
      <div className="flex min-h-0 flex-1 gap-0 px-5 pb-5"
        onMouseMove={(e) => {
          if (!dragging.current) return;
          const r = e.currentTarget.getBoundingClientRect();
          setAiWidth(Math.min(58, Math.max(28, 100 - ((e.clientX - r.left) / r.width) * 100)));
        }}
        onMouseUp={() => (dragging.current = false)} onMouseLeave={() => (dragging.current = false)}>
        <section className="flex min-w-0 flex-1 flex-col rounded-[28px] bg-paper pt-4 shadow-soft">
          <div className="flex items-center justify-between px-6 pb-1">
            <Tabs<DisplayMode> size="sm" value={prefs.displayMode} onChange={(v) => set("displayMode", v)} items={[
              { id: "original", label: "Original" }, { id: "translation", label: "Translation" }, { id: "bilingual", label: "Bilingual" },
            ]} />
            {!aiOpen && <Button size="sm" variant="ghost" onClick={() => setAiOpen(true)}>Show AI</Button>}
          </div>
          <TranscriptView segments={segments} mode={prefs.displayMode} live={live} focusSeg={focusSeg} onFocusDone={clearFocus}
            emptyText={idle ? "Press Start recording and speak — words appear as you talk." : "Listening…"} />
        </section>
        {aiOpen && (
          <>
            <div className="group relative w-4 shrink-0 cursor-col-resize" onMouseDown={() => (dragging.current = true)}
              onDoubleClick={() => setAiOpen(false)} title="Drag to resize · double-click to hide the AI panel">
              <div className="absolute inset-y-10 left-1/2 w-px -translate-x-1/2 bg-transparent transition group-hover:bg-gold/50" />
            </div>
            <aside className="relative flex min-w-0 flex-col rounded-[28px] bg-paper shadow-soft" style={{ width: `${aiWidth}%` }}>
              <AIWorkspace sessionId={sessionId} sessionTitle={title || "This session"} segments={segments} an={an} savedKeys={savedKeys} onCite={onCite} llmReady={llmStatus} />
            </aside>
          </>
        )}
      </div>
      {idle && !sessionId && <p className="px-8 pb-4 text-[12px] text-faint">Audio stays on this computer and is never stored. Ask for permission before recording other people.</p>}

      <Dialog open={notice} onClose={() => setNotice(false)} title="Use Gemini for AI features?"
        actions={<><Button variant="ghost" onClick={() => setNotice(false)}>Not now</Button><Button variant="primary" onClick={() => { void set("llmNoticeAccepted", true); setNotice(false); }}>Allow</Button></>}>
        <p>Finalized transcript text (never audio) is sent to Google's Gemini API for analysis, keywords and chat. On the free tier Google may use this data to improve its products. For confidential conversations, switch to the local Ollama model in Settings.</p>
      </Dialog>
    </div>
  );
}
