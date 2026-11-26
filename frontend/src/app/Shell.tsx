import { useLiveQuery } from "dexie-react-hooks";
import { Suspense } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { db, isReal } from "../db/db";
import { knowledgeDebt } from "../domain/concepts";
import { Skeleton } from "../ui/ui";
import { GuardProvider } from "./guard";
import { useSampleCount } from "./DemoLibrary";

const NAV = [
  { to: "/listen", label: "Listen", hint: "Capture what you hear" },
  { to: "/library", label: "Library", hint: "What you chose to keep" },
  { to: "/challenge", label: "Challenge", hint: "Explain and defend" },
  { to: "/progress", label: "Progress", hint: "How understanding grows" },
];

function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <rect x="4" y="4" width="14" height="14" rx="2" transform="rotate(45 11 11)" fill="none" stroke="var(--color-gold)" strokeWidth="1.6" />
      <rect x="8.2" y="8.2" width="5.6" height="5.6" rx="1" transform="rotate(45 11 11)" fill="var(--color-gold)" />
    </svg>
  );
}

function Loading() {
  return (
    <div className="mx-auto max-w-[1080px] px-12 py-12">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="mt-3 h-4 w-80" />
      <div className="mt-10 flex flex-col gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
    </div>
  );
}

export default function Shell() {
  const concepts = useLiveQuery(() => db.concepts.toArray(), []);
  const d = knowledgeDebt((concepts ?? []).filter(isReal));
  const loc = useLocation();
  const demo = useSampleCount();
  const section = "/" + (loc.pathname.split("/")[1] ?? "");
  return (
    <GuardProvider>
      <div className="flex h-full">
        <nav className="flex w-[232px] shrink-0 flex-col bg-side px-4 pt-7 pb-5">
          <div className="flex items-center gap-2.5 px-2 pb-9">
            <Mark />
            <div className="font-display text-[21px] leading-none font-semibold tracking-tight">Own It</div>
            {demo > 0 && <span className="ml-auto rounded-full bg-gold px-2 py-0.5 text-[10px] font-semibold tracking-[0.12em] text-white" title="Demo library loaded">DEMO</span>}
          </div>
          <ul className="flex flex-col gap-1">
            {NAV.map((n) => (
              <li key={n.to}>
                <NavLink to={n.to}
                  className={({ isActive }) => `group relative flex flex-col rounded-2xl px-3.5 py-2.5 transition-all ${isActive ? "bg-paper shadow-soft" : "hover:bg-paper/60"}`}>
                  {({ isActive }) => (
                    <>
                      {isActive && <span className="absolute top-3 bottom-3 left-0 w-[3px] rounded-full bg-gold" />}
                      <span className={`text-[14.5px] ${isActive ? "font-semibold text-ink" : "font-medium text-ink-2"}`}>{n.label}</span>
                      <span className="text-[11.5px] text-faint">{n.hint}</span>
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
          <div className="mt-auto flex flex-col gap-4">
            {d.active > 0 && (
              <NavLink to="/progress" className="rounded-2xl px-3.5 py-3 transition hover:bg-paper/60">
                <div className="flex items-baseline justify-between">
                  <span className="text-[12px] font-medium text-mute">Knowledge debt</span>
                  <span className="font-display text-[20px] leading-none tabular-nums">{d.debt}</span>
                </div>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#e3ddd3]">
                  <div className="h-full rounded-full bg-gold transition-all duration-500" style={{ width: `${Math.round(d.masteryRate * 100)}%` }} />
                </div>
                <div className="mt-1.5 text-[11.5px] text-faint">{d.mastered} of {d.active} concepts mastered</div>
              </NavLink>
            )}
            <NavLink to="/settings" className={({ isActive }) => `rounded-full px-3.5 py-2 text-[13.5px] transition ${isActive ? "bg-paper font-semibold shadow-soft" : "text-mute hover:text-ink"}`}>
              Settings
            </NavLink>
            <p className="px-3.5 text-[11px] leading-snug text-faint">Don't just collect knowledge.<br />Own it.</p>
          </div>
        </nav>
        <main className="scroll-thin min-w-0 flex-1 overflow-y-auto">
          <Suspense fallback={<Loading />}>
            {/* definite height so full-screen pages (Listen, stages) can size their panels; long pages overflow into main's scroll */}
            <div key={section} className="page-in h-full">
              <Outlet />
            </div>
          </Suspense>
        </main>
      </div>
    </GuardProvider>
  );
}
