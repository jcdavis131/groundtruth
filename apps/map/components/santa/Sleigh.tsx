// Santa's sleigh as a plain drawing, for when the rendered one does not load (./SantaCanvas.tsx).
// It faces west (left); the caller turns it round for east.

import type { CSSProperties } from "react";

function Reindeer({ x, y, red = false }: { x: number; y: number; red?: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`} strokeLinecap="round" strokeLinejoin="round">
      <path d="M-9 6l-8 9M-6 7l-2 11M9 6l8 8M12 4l9 7" fill="none" stroke="#7a4a21" strokeWidth="3" />
      <ellipse cx="2" cy="1" rx="15" ry="8" fill="#a5672f" />
      <path d="M-9-1L-18-14" stroke="#a5672f" strokeWidth="8" />
      <ellipse cx="-22" cy="-16" rx="8" ry="5" fill="#a5672f" transform="rotate(-14 -22 -16)" />
      <path d="M-17-20c-1-6 1-9 5-12M-16-25l-5-4M-14-20c2-5 6-7 10-8M-10-26l1-6" fill="none" stroke="#e8c79a" strokeWidth="2" />
      <path d="M-14-17l5-3" stroke="#7a4a21" strokeWidth="3" />
      <path d="M17-3l4-4" stroke="#fff" strokeWidth="4" />
      <circle cx="-23" cy="-18" r="1.4" fill="#1b1006" />
      {red && <circle cx="-30" cy="-15" r="7" fill="#ff3b30" opacity=".35" />}
      <circle cx="-30" cy="-15" r={red ? 3.4 : 2} fill={red ? "#ff3b30" : "#1b1006"} />
      <path d="M-13-8l5 6" stroke="#d62828" strokeWidth="3" />
    </g>
  );
}

export default function Sleigh({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 300 110" className={className} style={style} role="img" aria-label="Santa in his sleigh with three reindeer">
      <path d="M36 58C100 66 160 64 214 62" fill="none" stroke="#f2c14e" strokeWidth="2" />
      <Reindeer x={44} y={56} red />
      <Reindeer x={104} y={62} />
      <Reindeer x={164} y={58} />
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d="M252 26c14-10 36-2 36 18 0 12-8 20-20 20h-18Z" fill="#8a5a2b" stroke="#6b431c" strokeWidth="2" />
        <path d="M262 18h14l-7 9Z" fill="#6b431c" />
        <path d="M225 66c-3-26 8-36 20-36s18 12 18 36Z" fill="#d62828" />
        <path d="M226 52h36" stroke="#1b1006" strokeWidth="4" />
        <path d="M236 44l-16 12" stroke="#d62828" strokeWidth="8" />
        <circle cx="217" cy="58" r="4.5" fill="#fff" />
        <circle cx="241" cy="24" r="10" fill="#ffd9b8" />
        <path d="M231 25c0 14 6 18 12 18s11-7 9-17c-5 5-14 5-21-1Z" fill="#fff" />
        <circle cx="236" cy="22" r="1.5" fill="#1b1006" />
        <circle cx="231.5" cy="25.5" r="2.3" fill="#f28b82" />
        <path d="M230 17c2-13 16-18 28-9 5 4 6 9 5 12-3-4-6-5-9-5l-2 4Z" fill="#d62828" />
        <path d="M229 18c8-4 16-4 24 0" stroke="#fff" strokeWidth="5" fill="none" />
        <circle cx="264" cy="21" r="4" fill="#fff" />
        <path d="M208 52c0 0 4 8 16 8h50c8 0 12-6 12-14 6 4 8 12 4 22-4 12-14 18-28 18h-28c-18 0-28-14-26-34Z" fill="#b3131b" stroke="#f2c14e" strokeWidth="2.5" />
        <path d="M200 84c2 10 10 14 20 14h66c8 0 12-4 12-10M226 86v11M270 86v11" fill="none" stroke="#f2c14e" strokeWidth="3.5" />
      </g>
    </svg>
  );
}
