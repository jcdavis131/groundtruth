"use client";
// Globe free-drive mode flag. The link /?play=hudson starts it; DriveMode owns
// the Cesium wiring and clears it on exit. Deliberately tiny, like the other stores.
import { create } from "zustand";
import type { DriveCamera } from "@/lib/globe/drive";
import { nextDriveCamera } from "@/lib/globe/drive";

interface DriveStore {
  active: boolean;
  camera: DriveCamera;
  start: () => void;
  stop: () => void;
  cycleCamera: () => void;
}
export const useDrive = create<DriveStore>()((set) => ({
  active: false,
  camera: "chase",
  start: () => set({ active: true, camera: "chase" }),
  stop: () => set({ active: false }),
  cycleCamera: () => set((s) => ({ camera: nextDriveCamera(s.camera) })),
}));
