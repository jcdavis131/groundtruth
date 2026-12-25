"use client";

// Adapted from React Bits FadeContent by David Haz, pinned at
// https://github.com/DavidHDev/react-bits/blob/1dd0bdc1b9e4244c4b549a59149986dc62ec9a03/src/ts-default/Animations/FadeContent/FadeContent.tsx
// See LICENSE.md for the upstream terms. This version uses a short browser
// animation so the server markup stays fully visible and still by default.

import { useEffect, useRef, type ReactNode } from "react";

interface FadeContentProps {
  children: ReactNode;
  className?: string;
  /** Marks a report for `panelInSight` (lib/mobile/store.ts). */
  "data-panel"?: string;
  /** Entrance duration in milliseconds. */
  duration?: number;
  /** Delay in milliseconds, within the 250 ms total motion budget. */
  delay?: number;
}

const MAX_MOTION_MS = 250;

function boundedTime(value: number, max: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;
}

export default function FadeContent({ children, className, duration = 180, delay = 0, "data-panel": panel }: FadeContentProps) {
  const ref = useRef<HTMLDivElement>(null);
  const played = useRef(false);

  useEffect(() => {
    const element = ref.current;
    const durationMs = boundedTime(duration, MAX_MOTION_MS);
    if (!element || played.current || durationMs === 0) return;
    if (typeof element.animate !== "function" || typeof IntersectionObserver !== "function" || typeof window.matchMedia !== "function") return;

    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (preference.matches || typeof preference.addEventListener !== "function" || element.contains(document.activeElement)) {
      played.current = true;
      return;
    }

    let active = true;
    let animation: Animation | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!active || played.current || preference.matches || !entry?.isIntersecting) return;
        played.current = true;
        observer.disconnect();
        animation = element.animate(
          [{ opacity: 0.96, translate: "0 4px" }, { opacity: 1, translate: "0 0" }],
          { duration: durationMs, delay: boundedTime(delay, MAX_MOTION_MS - durationMs), easing: "ease-out" },
        );
      },
      { threshold: 0.1 },
    );

    function stopMotion() {
      played.current = true;
      observer.disconnect();
      animation?.cancel();
    }

    function onPreferenceChange(event: MediaQueryListEvent) {
      if (event.matches) stopMotion();
    }

    preference.addEventListener("change", onPreferenceChange);
    element.addEventListener("focusin", stopMotion);
    observer.observe(element);

    return () => {
      active = false;
      observer.disconnect();
      animation?.cancel();
      preference.removeEventListener("change", onPreferenceChange);
      element.removeEventListener("focusin", stopMotion);
    };
  }, [duration, delay]);

  return <div ref={ref} className={className} data-panel={panel}>{children}</div>;
}
