import type { Aim } from "@/lib/dropin/store";

/** Touch screens and the keyboard aim with the middle of the map; a click's `detail` is 0 when a key made it. */
export function aimFor(coarse: boolean, detail: number): Aim {
  if (coarse) return "touch";
  return detail === 0 ? "keys" : "mouse";
}
