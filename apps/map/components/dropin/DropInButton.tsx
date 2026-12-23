"use client";
// The button as the rest of the map uses it; what it is is in ./Button. It comes with the bar's file,
// which the map loads first of all, and is not in a build without the setting.

import dynamic from "next/dynamic";
import type { ButtonProps } from "./Button";

const Button = process.env.DROP_IN === "1" ? dynamic(() => import("./Bar").then((m) => m.DropInButton)) : null;

export default function DropInButton(props: ButtonProps) {
  return Button && <Button {...props} />;
}
