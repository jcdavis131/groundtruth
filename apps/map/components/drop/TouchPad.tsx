"use client";
// Draws the stick and the buttons where the engine says they are. The fingers go to the canvas below; this is only the picture of it.

import { useDropUi } from "@/lib/drop/store";

export default function TouchPad() {
  const touch = useDropUi((s) => s.touch);
  const hidden = useDropUi((s) => s.panel !== null || s.paused);
  if (!touch || hidden) return null;
  const [ax, ay, bx, by] = touch.stick ?? [0, 0, 0, 0];
  const round = (x: number, y: number, r: number) => ({ left: x - r, top: y - r, width: 2 * r, height: 2 * r });
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {touch.stick && (
        <>
          <span className="absolute rounded-full border-2 border-white/60 bg-black/20" style={round(ax, ay, 52)} />
          <span className="absolute rounded-full bg-white/75 shadow" style={round(bx, by, 24)} />
        </>
      )}
      {touch.buttons?.map(([label, x, y, r, lever]) => (
        <span key={label + lever} className="absolute grid place-items-center rounded-full border border-white/60 bg-black/45 text-center text-[11px] font-semibold leading-tight text-white" style={round(x, y, r)}>{label}</span>
      ))}
    </div>
  );
}
