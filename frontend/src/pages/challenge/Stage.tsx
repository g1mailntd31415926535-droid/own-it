// Distraction-free stage shared by Presentation and Defense (closed-book: no notes, chat, transcript or answers).
import type { ReactNode } from "react";
import { Kicker } from "../../ui/ui";

export function Stage({ left, right, children, footer }: { left: string; right: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-canvas">
      <div className="flex items-center justify-between px-10 pt-7">
        <Kicker>{left}</Kicker>
        <Kicker>{right}</Kicker>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center px-8 pb-10 text-center">{children}</div>
      {footer && <div className="px-10 pb-7 text-center text-[12.5px] text-faint">{footer}</div>}
    </div>
  );
}
