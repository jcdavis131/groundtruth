"use client";
// Drop in's bar and its link button as the rest of the map uses them. What they are is in ./Bar; a
// build without the setting (lib/dropin/setting.ts) has no trace of it (see lib/dropin/door.ts).

import dynamic from "next/dynamic";
import type { Spot } from "@/lib/dropin/cityUrl";

const Bar = process.env.DROP_IN === "1" ? dynamic(() => import("./Bar")) : null;
const Link = process.env.DROP_IN === "1" ? dynamic(() => import("./Bar").then((m) => m.DropLinkButton)) : null;

export default function DropIn({ mobile }: { mobile: boolean }) {
  return Bar && <Bar mobile={mobile} />;
}

export function DropLinkButton(props: { spot: Spot; className?: string }) {
  return Link && <Link {...props} />;
}
