// Wall-clock countdown: correct even when the tab was throttled or hidden (computed from Date.now()).
import { useCallback, useEffect, useRef, useState } from "react";

export function useCountdown(plannedS: number, opts: { autostart?: boolean; usedS?: number; onEnd?: () => void } = {}) {
  const [planned, setPlanned] = useState(plannedS);
  const acc = useRef(opts.usedS ?? 0);
  const startedAt = useRef<number | null>(opts.autostart ? Date.now() : null);
  const [, tick] = useState(0);
  const ended = useRef(false);
  const onEnd = useRef(opts.onEnd);
  onEnd.current = opts.onEnd;

  const used = () => acc.current + (startedAt.current ? (Date.now() - startedAt.current) / 1000 : 0);
  const running = startedAt.current !== null;

  useEffect(() => {
    const id = setInterval(() => {
      tick((x) => x + 1);
      if (!ended.current && startedAt.current && used() >= planned) {
        ended.current = true;
        acc.current = used();
        startedAt.current = null;
        onEnd.current?.();
      }
    }, 200);
    return () => clearInterval(id);
  }, [planned]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useCallback(() => {
    if (!startedAt.current) startedAt.current = Date.now();
    tick((x) => x + 1);
  }, []);
  const pause = useCallback(() => {
    if (startedAt.current) {
      acc.current += (Date.now() - startedAt.current) / 1000;
      startedAt.current = null;
    }
    tick((x) => x + 1);
  }, []);
  const extend = useCallback((s: number) => {
    ended.current = false;
    setPlanned((p) => p + s);
  }, []);

  return { remaining: Math.max(0, planned - used()), used: used(), planned, running, start, pause, extend, setPlanned };
}
