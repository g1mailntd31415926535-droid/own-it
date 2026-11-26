// Own It design system primitives. Typography-led hierarchy, pill buttons, soft surfaces, very few borders.
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "rec" | "gold" | "subtle";

export function Button({ variant = "secondary", size = "md", className = "", ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "md" | "lg" }) {
  const v: Record<BtnVariant, string> = {
    primary: "bg-ink text-white shadow-[0_1px_0_rgba(255,255,255,.08)_inset,0_6px_16px_-8px_rgba(27,25,22,.5)] hover:bg-[#2b2824]",
    secondary: "bg-paper text-ink shadow-soft ring-1 ring-line hover:ring-[#d6cfc4]",
    ghost: "text-ink-2 hover:bg-wash hover:text-ink",
    subtle: "bg-wash text-ink hover:bg-[#ebe6de]",
    danger: "text-rec hover:bg-red-50",
    rec: "bg-rec text-white shadow-[0_6px_16px_-8px_rgba(212,52,44,.7)] hover:brightness-95",
    gold: "bg-gold text-white shadow-[0_6px_16px_-8px_rgba(140,109,58,.7)] hover:bg-accent",
  };
  const s = { sm: "h-8 px-3.5 text-[13px]", md: "h-10 px-5 text-[14px]", lg: "h-12 px-7 text-[15px]" }[size];
  return (
    <button
      {...p}
      className={`inline-flex items-center justify-center gap-2 rounded-full font-medium whitespace-nowrap transition-all duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40 ${v[variant]} ${s} ${className}`}
    />
  );
}

export function IconButton({ label, children, className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button {...p} aria-label={label} title={label}
      className={`grid h-8 w-8 place-items-center rounded-full text-mute transition hover:bg-wash hover:text-ink disabled:opacity-40 ${className}`}>
      {children}
    </button>
  );
}

export function Kicker({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`kicker ${className}`}>{children}</div>;
}

export function Label({ children }: { children: ReactNode }) {
  return <span className="text-[12.5px] font-medium text-ink-2">{children}</span>;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      {children}
      {hint && <span className="text-[12.5px] leading-relaxed text-mute">{hint}</span>}
    </label>
  );
}

// no width here: inside <Field> (flex column) controls stretch; elsewhere callers set a width
export const inputCls =
  "min-w-0 rounded-xl bg-paper px-3.5 py-2.5 text-[14.5px] text-ink shadow-[0_1px_1px_rgba(27,25,22,.03)] ring-1 ring-line outline-none transition placeholder:text-faint hover:ring-[#d6cfc4] focus:ring-2 focus:ring-gold/45 disabled:bg-wash disabled:text-mute";

export function Select(p: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...p}
      className={`${inputCls} h-10 appearance-none bg-[url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%237a736b' stroke-width='1.4'/%3E%3C/svg%3E")] bg-[length:10px_6px] bg-[position:right_14px_center] bg-no-repeat py-0 pr-9 ${p.className ?? ""}`} />
  );
}

export function Input(p: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...p} className={`${inputCls} h-10 ${p.className ?? ""}`} />;
}

export function TextArea(p: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...p} className={`${inputCls} resize-none leading-relaxed ${p.className ?? ""}`} />;
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 ${disabled ? "opacity-50" : ""}`}>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-[22px] w-10 shrink-0 rounded-full transition-colors ${checked ? "bg-ink" : "bg-[#dcd6cc]"}`}>
        <span className={`absolute top-[3px] h-4 w-4 rounded-full bg-white shadow transition-all ${checked ? "left-[21px]" : "left-[3px]"}`} />
      </button>
      <span className="flex flex-col"><span className="text-[14px] text-ink">{label}</span>{hint && <span className="text-[12.5px] text-mute">{hint}</span>}</span>
    </label>
  );
}

/** Pill segmented control (used for tabs and modes). */
export function Tabs<T extends string>({ value, onChange, items, size = "md" }: { value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode }[]; size?: "sm" | "md" }) {
  return (
    <div className="inline-flex rounded-full bg-wash p-1" role="tablist">
      {items.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={`rounded-full ${size === "sm" ? "px-3 py-1 text-[12.5px]" : "px-4 py-1.5 text-[13.5px]"} font-medium transition-all ${value === t.id ? "bg-paper text-ink shadow-soft" : "text-mute hover:text-ink"}`}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "accent" | "ok" | "warn" | "rec" | "sample" }) {
  const t = {
    neutral: "bg-wash text-ink-2",
    accent: "bg-accent-soft text-accent",
    ok: "bg-[#e6f1ea] text-ok",
    warn: "bg-[#f7ecd9] text-warn",
    rec: "bg-[#fbe5e3] text-rec",
    sample: "bg-transparent text-mute ring-1 ring-dashed ring-line",
  }[tone];
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium whitespace-nowrap ${t}`}>{children}</span>;
}

export function Spinner({ className = "" }: { className?: string }) {
  return <span className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-line border-t-gold ${className}`} aria-label="Loading" />;
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} />;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-20 text-center fade-in">
      <div className="mb-1 h-px w-10 bg-gold/60" />
      <p className="font-display text-[22px] text-ink">{title}</p>
      {children && <div className="max-w-sm text-[14px] leading-relaxed text-mute">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Notice({ tone = "neutral", children }: { tone?: "neutral" | "warn" | "rec" | "ok"; children: ReactNode }) {
  const t = { neutral: "bg-wash text-ink-2", warn: "bg-[#f8eedc] text-[#6e4a10]", rec: "bg-[#fbe7e5] text-[#8a221c]", ok: "bg-[#e6f1ea] text-[#1f5a39]" }[tone];
  return <div className={`rounded-2xl px-4 py-3 text-[13.5px] leading-relaxed ${t}`}>{children}</div>;
}

export function Dialog({ open, onClose, title, children, actions, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose}
      className={`m-auto w-[calc(100%-32px)] ${wide ? "max-w-2xl" : "max-w-[460px]"} rounded-3xl bg-paper p-0 text-ink shadow-lift backdrop:bg-[#1b1916]/30 backdrop:backdrop-blur-[2px]`}>
      {open && (
        <div className="flex flex-col gap-4 p-7 fade-in">
          <h2 className="font-display text-[22px] leading-tight">{title}</h2>
          <div className="text-[14.5px] leading-relaxed text-ink-2">{children}</div>
          {actions && <div className="flex flex-wrap justify-end gap-2 pt-2">{actions}</div>}
        </div>
      )}
    </dialog>
  );
}

export function PageHeader({ title, subtitle, actions, kicker }: { title: string; subtitle?: ReactNode; actions?: ReactNode; kicker?: string }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-6 pb-8">
      <div className="min-w-0">
        {kicker && <Kicker className="mb-2">{kicker}</Kicker>}
        <h1 className="font-display text-[38px] leading-[1.08] font-medium tracking-[-0.01em]">{title}</h1>
        {subtitle && <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-mute">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Page({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <div className={`mx-auto w-full ${wide ? "max-w-[1240px]" : "max-w-[1080px]"} px-6 py-10 md:px-12 md:py-12`}>{children}</div>;
}

export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function fmtDate(ts: number): string {
  return new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function MicLevel({ level, active }: { level: number; active: boolean }) {
  const bars = [0.25, 0.5, 0.75, 1];
  const v = Math.min(1, Math.sqrt(level) * 2.2);
  return (
    <span className="inline-flex h-4 items-end gap-[3px]" aria-label="Microphone level">
      {bars.map((b, i) => (
        <span key={i} className={`w-[3px] rounded-full transition-all duration-75 ${active && v >= b * 0.8 ? "bg-gold" : "bg-line"}`} style={{ height: `${30 + b * 70}%` }} />
      ))}
    </span>
  );
}

/** Real microphone activity as a symmetric waveform built from the recent level history (not decorative). */
export function Waveform({ level, active, bars = 44, height = 76 }: { level: number; active: boolean; bars?: number; height?: number }) {
  const [hist, setHist] = useState<number[]>(() => Array(bars).fill(0));
  const lvl = useRef(level);
  lvl.current = level;
  useEffect(() => {
    if (!active) {
      setHist(Array(bars).fill(0));
      return;
    }
    const id = setInterval(() => {
      setHist((h) => [...h.slice(1), Math.min(1, Math.sqrt(lvl.current) * 2.6)]);
    }, 70);
    return () => clearInterval(id);
  }, [active, bars]);
  return (
    <div className="flex items-center justify-center gap-[5px]" style={{ height }} aria-label="Microphone activity">
      {hist.map((v, i) => {
        const edge = Math.sin((Math.PI * (i + 0.5)) / bars); // soften the ends
        const h = Math.max(4, v * edge * height);
        return <span key={i} className="w-[4px] rounded-full bg-gold transition-[height] duration-75" style={{ height: h, opacity: active ? 0.55 + 0.45 * v : 0.35 }} />;
      })}
    </div>
  );
}
