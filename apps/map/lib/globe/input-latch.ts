// Per-pointer drive input with short-tap latch. Pure: no DOM.
// Each finger/key is tracked by id; releasing one never clears another.
// A released tap stays latched ~150 ms and until at least one physics
// tick consumed it (hard cap 1 s so nothing can stick forever).
import { IDLE_INPUT, mergeInputs, type DriveInput } from "./drive";

export const LATCH_MS = 150;
const HARD_CAP_MS = 1000;

interface Entry {
  patch: Partial<DriveInput>;
  held: boolean;
  releasedAt: number;
  tickSeen: boolean;
}

export class InputLatch {
  private entries = new Map<string | number, Entry>();

  press(id: string | number, patch: Partial<DriveInput>): void {
    this.entries.set(id, { patch, held: true, releasedAt: 0, tickSeen: false });
  }

  release(id: string | number, now: number): void {
    const e = this.entries.get(id);
    if (e) { e.held = false; e.releasedAt = now; e.tickSeen = false; }
  }

  /** Mark that a physics tick consumed the current input. */
  consumeTick(): void {
    for (const e of this.entries.values()) if (!e.held) e.tickSeen = true;
  }

  clear(): void { this.entries.clear(); }

  current(now: number): DriveInput {
    let out: DriveInput = { ...IDLE_INPUT };
    for (const [id, e] of this.entries) {
      const latched = !e.held && now - e.releasedAt < HARD_CAP_MS &&
        (now - e.releasedAt < LATCH_MS || !e.tickSeen);
      if (e.held || latched) out = mergeInputs(out, { ...IDLE_INPUT, ...e.patch });
      else this.entries.delete(id);
    }
    return out;
  }
}
