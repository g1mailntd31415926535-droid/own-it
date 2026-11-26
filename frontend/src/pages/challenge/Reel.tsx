// Vertical keyword reel, modelled on the reference video: warm black stage, Playfair Display in gold, the centre
// keyword bold and glowing, neighbours fading to taupe, two framing lines with diamond end-caps, a rectangular
// ▶ ROLL button. Quick acceleration, long smooth deceleration, then a short "settle" glow on the winner.
// The winner is chosen by the deterministic selection algorithm BEFORE the animation; the animation only reveals it.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const ROW = 84;
const VISIBLE = 5;
const CENTER = 2; // index of the selection slot within the visible window
const DURATION = 4200;

function baseSize(text: string) {
  const n = text.length;
  return n <= 16 ? 44 : n <= 24 ? 38 : n <= 34 ? 31 : 26;
}

export function Reel({ items, target, spinKey, onDone, disabled, onRoll }: {
  items: string[];
  target: string | null;
  spinKey: number;
  onDone: () => void;
  disabled?: boolean;
  onRoll: () => void;
}) {
  const initial = () => {
    const pool = items.length ? items : ["—"];
    return Array.from({ length: VISIBLE }, (_, i) => pool[i % pool.length]);
  };
  const [strip, setStrip] = useState<string[]>(initial);
  const [rolling, setRolling] = useState(false);
  const [settled, setSettled] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    if (!rolling && !spinKey) setStrip(initial());
  }, [items.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Positions the strip and styles every nearby row by its distance from the selection slot. */
  const yRef = useRef(0); // current strip offset; re-applied after every React render
  const paint = (y: number) => {
    yRef.current = y;
    const el = track.current;
    if (!el) return;
    el.style.transform = `translate3d(0, ${y}px, 0)`;
    const centre = -y / ROW + CENTER; // fractional row index at the centre slot
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const i = Number(child.dataset.i);
      const d = Math.abs(i - centre);
      if (d > 3.2) {
        child.style.opacity = "0";
        continue;
      }
      const near = Math.max(0, 1 - d); // 1 at the centre, 0 one row away
      const span = child.firstElementChild as HTMLElement;
      child.style.opacity = String(d < 1 ? 1 : Math.max(0, 0.62 - (d - 1) * 0.3));
      span.style.transform = `scale(${1 - Math.min(d, 2) * 0.12})`;
      span.style.fontVariationSettings = `"wght" ${Math.round(420 + 280 * near)}`;
      // cream-gold at the centre, warm taupe for neighbours
      const r = Math.round(150 + (243 - 150) * near), g = Math.round(136 + (217 - 136) * near), b = Math.round(118 + (160 - 118) * near);
      span.style.color = `rgb(${r},${g},${b})`;
      span.style.textShadow = near > 0.3 ? `0 0 ${Math.round(18 * near)}px rgba(233,190,110,${0.35 * near})` : "none";
    }
  };

  // keep the strip where the animation left it (a re-render must never snap it back to the start)
  useLayoutEffect(() => paint(yRef.current));

  useEffect(() => {
    if (!spinKey || !target) return;
    const pool = items.length ? items : [target];
    const before = Array.from({ length: CENTER }, (_, i) => pool[(i + 1) % pool.length]);
    const filler: string[] = [];
    const n = reduced ? 0 : Math.max(30, pool.length * 3);
    for (let i = 0; i < n; i++) filler.push(pool[Math.floor(Math.random() * pool.length)]);
    const after = Array.from({ length: VISIBLE - CENTER }, () => pool[Math.floor(Math.random() * pool.length)]);
    const full = [...before, ...filler, target, ...after];
    yRef.current = 0;
    setStrip(full);
    setSettled(false);
    setRolling(true);
    const endY = -(before.length + filler.length - CENTER) * ROW;
    const finish = () => {
      paint(endY);
      setRolling(false);
      setSettled(true);
      onDone();
    };
    if (reduced) {
      requestAnimationFrame(finish);
      return;
    }
    // velocity profile: short quadratic ease-in (≈0.34 s) joined C¹-continuously to a long quintic ease-out.
    // p(t) = c·t² for t < a; p = c·a² + B·(1 − (1 − u)⁵), u = (t − a)/(1 − a). Matching velocity at t = a gives
    // 2ca = 5B/(1 − a) and c·a² + B = 1.
    const a = 0.08;
    const B = 1 / (1 + (5 * a) / (2 * (1 - a)));
    const c = (5 * B) / (2 * a * (1 - a));
    const ease = (t: number) => (t < a ? c * t * t : c * a * a + B * (1 - (1 - (t - a) / (1 - a)) ** 5));
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / DURATION);
      paint(endY * Math.min(1, ease(t)));
      if (t < 1) raf.current = requestAnimationFrame(step);
      else finish();
    };
    requestAnimationFrame(() => {
      paint(0);
      raf.current = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf.current);
  }, [spinKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const Line = ({ top }: { top: boolean }) => (
    <div className={`absolute inset-x-0 ${top ? "top-0" : "bottom-0"} flex items-center transition-all duration-700 ${settled ? "scale-x-100 opacity-100" : "scale-x-[0.94] opacity-80"}`}>
      <span className="h-[7px] w-[7px] shrink-0 rotate-45 bg-[#d9b46a]" />
      <span className="h-px flex-1 bg-gradient-to-r from-[#d9b46a]/70 via-[#e8c98a] to-[#d9b46a]/70" />
      <span className="h-[7px] w-[7px] shrink-0 rotate-45 bg-[#d9b46a]" />
    </div>
  );

  return (
    <div className="relative overflow-hidden rounded-[32px] bg-[#0e0c0a] px-8 py-10 md:px-14"
      style={{ backgroundImage: "radial-gradient(55% 45% at 42% 50%, rgba(110,84,36,0.16) 0%, rgba(14,12,10,0) 72%)" }}>
      <div className="flex flex-col items-center gap-10 md:flex-row md:gap-14">
        <div className="relative w-full flex-1 overflow-hidden" style={{ height: ROW * VISIBLE }} aria-live="polite" aria-label={settled && target ? `Selected: ${target}` : "Keyword reel"}>
          {/* glow behind the selection slot */}
          <div className={`pointer-events-none absolute inset-x-[8%] transition-opacity duration-700 ${settled ? "opacity-100" : "opacity-60"}`}
            style={{ top: ROW * CENTER - 30, height: ROW + 60, background: "radial-gradient(50% 50% at 50% 50%, rgba(214,170,90,0.16), rgba(214,170,90,0) 70%)" }} />
          <div className="pointer-events-none absolute inset-x-0 z-10" style={{ top: ROW * CENTER, height: ROW }}>
            <Line top />
            <Line top={false} />
          </div>
          <div ref={track} className="will-change-transform">
            {strip.map((t, i) => (
              <div key={i} data-i={i} className="flex items-center justify-center px-8 text-center" style={{ height: ROW }}>
                <span className="line-clamp-2 leading-[1.05]" title={t}
                  style={{ fontFamily: "var(--font-display)", fontSize: baseSize(t), transformOrigin: "center", letterSpacing: "-0.005em" }}>
                  {t}
                </span>
              </div>
            ))}
          </div>
        </div>
        <button onClick={onRoll} disabled={disabled || rolling} aria-label="Roll the keyword reel"
          className={`group flex h-[58px] w-[176px] shrink-0 items-center justify-center gap-4 rounded-[3px] border text-[14px] font-semibold tracking-[0.38em] transition-all duration-300 disabled:cursor-default
            ${rolling ? "border-[#e2c27e] bg-[#c9a35a] text-[#16120b] shadow-[0_0_28px_rgba(214,170,90,0.45)]" : "border-[#b8955a]/80 bg-transparent text-[#e9d2a2] hover:border-[#e2c27e] hover:bg-[#c9a35a]/10 hover:shadow-[0_0_22px_rgba(214,170,90,0.25)]"}
            ${disabled && !rolling ? "opacity-40" : ""}`}>
          <svg width="12" height="13" viewBox="0 0 12 13" aria-hidden><path d="M1 1.2v10.6L11 6.5z" fill="currentColor" /></svg>
          ROLL
        </button>
      </div>
    </div>
  );
}
