"use client";
import { flyTo, homeView } from "@/lib/globe/camera";
import { useSanta } from "./store";

/** Close the tracker and go back to the view it was opened from; from a link, to the whole globe. */
export function closeSanta() {
  const { from, stop } = useSanta.getState();
  stop();
  if (from) flyTo(from.lon, from.lat, { height: from.height, pitchDeg: from.pitch, headingDeg: from.heading, durationS: 1.5 });
  else homeView(1.5);
}
