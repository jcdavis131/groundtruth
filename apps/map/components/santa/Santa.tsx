"use client";
// The Santa tracker for Christmas Eve, opened by its button (./SantaButton.tsx) or by /?santa=1.
// The tracker itself loads only then: nobody carries it the rest of the year.

import dynamic from "next/dynamic";
import { useEffect } from "react";
import { useSanta } from "@/lib/santa/store";

const SantaTracker = dynamic(() => import("./SantaTracker"), { ssr: false });

export default function Santa() {
  const open = useSanta((s) => s.open);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    // An embed has no way out of it.
    if (query.get("santa") === "1" && query.get("embed") !== "1") useSanta.getState().start(null);
  }, []);
  return open ? <SantaTracker /> : null;
}
