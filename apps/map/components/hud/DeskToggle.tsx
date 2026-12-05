"use client";
// Toggle between the HUD and desk mode. The integrator places it in the
// TopBar action group. Also binds the `D` key (not while typing).

import { useEffect } from "react";
import { LayoutPanelLeft } from "lucide-react";
import { useDesk } from "@/lib/desk/store";
import { useLiveWorldSession } from "@/lib/liveWorld/session";

export default function DeskToggle({ menuItemClassName, onSelect }: { menuItemClassName?: string; onSelect?: () => void } = {}) {
  const mode = useDesk((s) => s.mode);
  const toggleMode = useDesk((s) => s.toggleMode);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || useLiveWorldSession.getState().open) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "d" && e.key !== "D") return;
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (typing) return;
      e.preventDefault();
      useDesk.getState().toggleMode();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const on = mode === "desk";
  return (
    <button
      type="button"
      onClick={() => {
        toggleMode();
        onSelect?.();
      }}
      aria-pressed={on}
      className={menuItemClassName ?? "hud-btn"}
      title={on ? "Back to the HUD (D)" : "Desk mode: light, dense table + chart + report workspace (D)"}
    >
      <LayoutPanelLeft aria-hidden="true" className="size-4 shrink-0" />
      <span className={menuItemClassName ? undefined : "sr-only"}>Desk workspace</span>
    </button>
  );
}
