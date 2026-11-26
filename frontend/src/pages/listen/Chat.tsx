// Conversational AI assistant: multi-turn, streamed, Markdown. Uses the transcript only as optional context;
// the model is told to separate the speaker's claims (cited as [mm:ss]) from its own general knowledge.
import { useLiveQuery } from "dexie-react-hooks";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { db, type ChatRec, type SegmentRec } from "../../db/db";
import { chatStream } from "../../llm/api";
import { IconButton, Notice, TextArea } from "../../ui/ui";

const TS = /\[(\d{1,2}):(\d{2})\]/g;

function linkTimestamps(md: string, valid: (sec: number) => boolean) {
  // turn [mm:ss] citations into in-app links (never inside code blocks); drop citations that match no segment
  return md.split(/(```[\s\S]*?```)/g).map((part) => (part.startsWith("```") ? part : part.replace(TS, (_m, a, b) => {
    const sec = Number(a) * 60 + Number(b);
    return valid(sec) ? `[${a}:${b}](#t-${sec})` : "";
  }))).join("");
}

const Markdown = memo(function Markdown({ text, onTime, valid }: { text: string; onTime: (sec: number) => void; valid: (sec: number) => boolean }) {
  return (
    <div className="md text-[14.5px] text-ink">
      <ReactMarkdown remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href?.startsWith("#t-") ? (
              <button onClick={() => onTime(Number(href.slice(3)))} className="rounded-md bg-accent-soft px-1.5 py-px font-mono text-[12px] text-accent no-underline hover:brightness-95">{children}</button>
            ) : (
              <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
            ),
        }}>
        {linkTimestamps(text, valid)}
      </ReactMarkdown>
    </div>
  );
});

const CopyIcon = () => <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="5" y="5" width="8.5" height="8.5" rx="2" /><path d="M10.5 5V3.5a1.5 1.5 0 0 0-1.5-1.5H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5H5" /></svg>;
const RetryIcon = () => <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" /></svg>;
const SendIcon = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>;

export function Chat({ scope, segments, onCite, placeholder = "Ask anything…" }: {
  scope: string;
  segments: SegmentRec[];
  onCite?: (segId: number) => void;
  placeholder?: string;
}) {
  const msgs = useLiveQuery(() => db.chats.where("scope").equals(scope).sortBy("at"), [scope]) ?? [];
  const [q, setQ] = useState("");
  const [live, setLive] = useState<{ text: string; provider?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [msgs.length, live?.text]);
  useEffect(() => () => abort.current?.abort(), []);

  // a citation is valid only if a segment exists within a few seconds of it (guards against invented timestamps)
  const valid = useCallback((sec: number) => segments.some((s) => sec >= s.start - 3 && sec <= s.end + 3), [segments]);
  const onTime = (sec: number) => {
    if (!onCite || !segments.length) return;
    const s = segments.reduce((best, x) => (Math.abs(x.start - sec) < Math.abs(best.start - sec) ? x : best), segments[0]);
    onCite(s.segId);
  };

  const history = (list: ChatRec[]) =>
    list.map((m) => ({ role: m.role === "user" ? ("user" as const) : ("assistant" as const), text: m.extra ? `${m.text}\n\n${m.extra}` : m.text }));

  const generate = async (base: ChatRec[]) => {
    setErr(null);
    const ac = new AbortController();
    abort.current = ac;
    let text = "";
    let provider: string | undefined;
    let failed: string | null = null;
    setLive({ text: "" });
    await chatStream(history(base), segments.map((s) => ({ id: s.segId, text: s.text, start: s.start, language: s.language })), (e) => {
      if (e.type === "meta") provider = e.provider;
      else if (e.type === "delta") {
        text += e.text;
        setLive({ text, provider });
      } else if (e.type === "error") failed = e.message;
    }, ac.signal);
    const stopped = ac.signal.aborted;
    abort.current = null;
    setLive(null);
    if (text) await db.chats.add({ scope, role: "ai", text: stopped ? `${text}\n\n*Stopped.*` : text, at: Date.now(), provider });
    if (failed && !stopped) setErr(failed);
  };

  const send = async (question: string) => {
    const t = question.trim();
    if (!t || live) return;
    setQ("");
    const rec: ChatRec = { scope, role: "user", text: t, at: Date.now() };
    await db.chats.add(rec);
    await generate([...msgs, rec]);
  };

  const retry = async () => {
    if (live) return;
    // drop the last AI answer (if any) and regenerate from the last user message
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    const after = msgs.filter((m) => m.at > lastUser.at && m.role === "ai");
    await db.chats.bulkDelete(after.map((m) => m.id!));
    await generate(msgs.filter((m) => m.at <= lastUser.at));
  };

  const copy = async (m: ChatRec) => {
    await navigator.clipboard.writeText(m.extra ? `${m.text}\n\n${m.extra}` : m.text);
    setCopied(m.id!);
    setTimeout(() => setCopied(null), 1400);
  };

  const lastAi = [...msgs].reverse().find((m) => m.role === "ai");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-4">
        {!msgs.length && !live && (
          <div className="flex flex-col items-start gap-2 pt-6">
            <p className="font-display text-[20px]">How can I help?</p>
            <p className="mb-2 text-[13.5px] text-mute">Chat about anything. I'll use your recording when it's relevant and cite timestamps.</p>
            {["What did the speaker say so far?", "Explain the main idea simply", "Quiz me with three questions"].map((s) => (
              <button key={s} onClick={() => send(s)} className="rounded-full bg-wash px-3.5 py-1.5 text-[13px] text-ink-2 transition hover:bg-[#ebe6de]">{s}</button>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-5">
          {msgs.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="max-w-[85%] self-end rounded-[20px] rounded-br-md bg-ink px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap text-white">{m.text}</div>
            ) : (
              <div key={m.id} className="group flex flex-col gap-1 fade-in">
                <Markdown text={m.text} onTime={onTime} valid={valid} />
                {m.extra && <div className="mt-1 border-l-2 border-gold/60 pl-3"><Markdown text={m.extra} onTime={onTime} valid={valid} /></div>}
                <div className="flex items-center gap-0.5 opacity-60 transition group-hover:opacity-100">
                  <IconButton label={copied === m.id ? "Copied" : "Copy"} onClick={() => copy(m)}>{copied === m.id ? "✓" : <CopyIcon />}</IconButton>
                  {m.id === lastAi?.id && <IconButton label="Retry" onClick={retry}><RetryIcon /></IconButton>}
                  {m.provider && <span className="ml-1 text-[11px] text-faint">{m.provider}</span>}
                </div>
              </div>
            ),
          )}
          {live && (
            <div className="fade-in">
              {live.text ? <div className="caret"><Markdown text={live.text} onTime={onTime} valid={valid} /></div> : (
                <div className="flex gap-1.5 py-2" aria-label="Thinking">{[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-gold" style={{ animationDelay: `${i * 120}ms` }} />)}</div>
              )}
            </div>
          )}
          {err && (
            <Notice tone="warn">
              The assistant is unavailable: {err}. <button className="font-medium underline" onClick={retry}>Retry</button>
            </Notice>
          )}
        </div>
        <div ref={bottom} />
      </div>
      <div className="px-5 pt-2 pb-5">
        <div className="relative rounded-[22px] bg-paper shadow-soft ring-1 ring-line focus-within:ring-2 focus-within:ring-gold/40">
          <TextArea rows={1} value={q} placeholder={placeholder}
            onChange={(e) => {
              setQ(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`;
            }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(q); } }}
            className="max-h-40 min-h-[48px] w-full bg-transparent py-3 pr-14 pl-4 shadow-none ring-0 hover:ring-0 focus:ring-0" />
          {live ? (
            <button onClick={() => abort.current?.abort()} aria-label="Stop generating" title="Stop generating"
              className="absolute right-2 bottom-2 grid h-9 w-9 place-items-center rounded-full bg-ink text-white">
              <span className="h-3 w-3 rounded-[3px] bg-white" />
            </button>
          ) : (
            <button onClick={() => send(q)} disabled={!q.trim()} aria-label="Send"
              className="absolute right-2 bottom-2 grid h-9 w-9 place-items-center rounded-full bg-ink text-white transition disabled:bg-line disabled:text-mute">
              <SendIcon />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
