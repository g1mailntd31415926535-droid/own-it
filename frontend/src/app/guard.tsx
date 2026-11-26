// Navigation guard: an active recording or unfinished challenge registers a reason; leaving asks for confirmation.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBlocker } from "react-router-dom";
import { Button, Dialog } from "../ui/ui";

const Ctx = createContext<{ register: (id: string, msg: string | null) => void } | null>(null);

export function GuardProvider({ children }: { children: ReactNode }) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const register = useCallback((id: string, msg: string | null) => {
    setReasons((r) => {
      if (msg === null) {
        if (!(id in r)) return r;
        const { [id]: _, ...rest } = r; // eslint-disable-line @typescript-eslint/no-unused-vars
        return rest;
      }
      return r[id] === msg ? r : { ...r, [id]: msg };
    });
  }, []);
  const active = Object.values(reasons);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => active.length > 0 && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    if (!active.length) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [active.length]);

  const value = useMemo(() => ({ register }), [register]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <Dialog
        open={blocker.state === "blocked"}
        onClose={() => blocker.reset?.()}
        title="Leave this page?"
        actions={
          <>
            <Button onClick={() => blocker.reset?.()}>Stay</Button>
            <Button variant="danger" onClick={() => blocker.proceed?.()}>Leave anyway</Button>
          </>
        }
      >
        {active[0]}
      </Dialog>
    </Ctx.Provider>
  );
}

/** While `message` is non-null, navigating away (or closing the tab) asks for confirmation. */
export function useNavGuard(message: string | null) {
  const c = useContext(Ctx);
  const id = useRef(Math.random().toString(36).slice(2));
  useEffect(() => {
    c?.register(id.current, message);
  }, [c, message]);
  useEffect(() => () => c?.register(id.current, null), [c]); // eslint-disable-line react-hooks/exhaustive-deps
}
