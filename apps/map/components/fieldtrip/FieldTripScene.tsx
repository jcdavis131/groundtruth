"use client";

import { useEffect, useRef } from "react";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { closeFieldTrip } from "@/lib/fieldtrip/actions";
import { cancelFieldTripFlight } from "@/lib/fieldtrip/flight";
import { getViewer } from "@/lib/globe/cesium";
import { projectVisible } from "@/lib/play/project";
import { useGlobe } from "@/lib/store/globe";
import { usePlay } from "@/lib/play/store";
import { useTeleport } from "@/lib/live/teleportStore";

/** A screen overlay, never a fabricated geographic layer or a road route. */
export default function FieldTripScene() {
  const ref = useRef<HTMLCanvasElement>(null);
  const open = useFieldTrip((s) => s.open);
  const ready = useGlobe((s) => s.ready);

  useEffect(() => {
    if (!open || !ready) return;
    const viewer = getViewer();
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!viewer || !canvas || !ctx) return;
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const trip = useFieldTrip.getState();
      const points = trip.stops.map((stop) => projectVisible(viewer, stop.lon, stop.lat));
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#0e7490";
      ctx.setLineDash([5, 7]);
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        if (!a || !b) continue;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      points.forEach((p, i) => {
        if (!p) return;
        const visited = trip.visited.includes(trip.stops[i].key);
        const current = i === trip.index && !visited;
        ctx.beginPath();
        ctx.arc(p.x, p.y, current ? 18 : 14, 0, Math.PI * 2);
        ctx.fillStyle = visited ? "#0f766e" : "#0f172a";
        ctx.fill();
        ctx.lineWidth = current ? 3 : 2;
        ctx.strokeStyle = current ? "#fbbf24" : "#e2e8f0";
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 12px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(i + 1), p.x, p.y);
      });
    };
    const remove = viewer.scene.postRender.addEventListener(draw);
    const cancel = cancelFieldTripFlight;
    const visibility = () => { if (document.hidden) cancel(); };
    const offPlay = usePlay.subscribe((s) => { if (s.mode !== "off") closeFieldTrip(); });
    const offTeleport = useTeleport.subscribe((s) => { if (s.active) closeFieldTrip(); });
    // Leave the trip before another mode starts moving the camera.
    const offGlobe = useGlobe.subscribe((s) => {
      if (s.tour.active || s.measure.mode !== "off" || s.embed) closeFieldTrip();
    });
    const offTrip = useFieldTrip.subscribe(() => viewer.scene.requestRender());
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", cancel);
    viewer.scene.requestRender();
    return () => {
      remove();
      offPlay(); offTeleport(); offGlobe(); offTrip();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", cancel);
    };
  }, [open, ready]);

  return open ? <canvas ref={ref} aria-hidden className="pointer-events-none absolute inset-0 z-10 h-full w-full" /> : null;
}
