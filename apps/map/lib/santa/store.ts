"use client";
// Whether the Santa tracker is open. `?santa=1` opens it and stays in the address while it is open.
import { create } from "zustand";
import type { ViewState } from "@/lib/layers/types";

interface SantaStore {
  open: boolean;
  /** The view to go back to; null when a link opened the tracker. */
  from: ViewState | null;
  start: (from: ViewState | null) => void;
  stop: () => void;
}

export const useSanta = create<SantaStore>()((set) => ({
  open: false,
  from: null,
  start: (from) => { mark(true); set({ open: true, from }); },
  stop: () => { mark(false); set({ open: false }); },
}));

function mark(open: boolean) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("santa", "1");
  else url.searchParams.delete("santa");
  window.history.replaceState(window.history.state, "", url);
}
