"use client";
// Drop in as the map shows it. In a build with the city page (lib/dropin/setting.ts) that is ./Bar,
// a file of its own that a build without it does not have (see lib/dropin/door.ts); in every other
// build it is ./DropIn.

import dynamic from "next/dynamic";
import type { Spot } from "@/lib/dropin/url";
import DropIn from "./DropIn";

const Bar = process.env.BREAKWATER_DROP_IN === "city" ? dynamic(() => import("./Bar")) : null;
const Link = process.env.BREAKWATER_DROP_IN === "city" ? dynamic(() => import("./LinkButton")) : null;

export default function DropInDoor({ mobile }: { mobile: boolean }) {
  return Bar ? <Bar mobile={mobile} /> : <DropIn mobile={mobile} />;
}

/** Copies a link that lands others in the same spot. Only a build with the city page reads such links. */
export function DropLinkButton(props: { spot: Spot; className?: string }) {
  return Link && <Link {...props} />;
}
