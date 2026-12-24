// Warms the cell a visitor would drop into. A good reply of the route may be kept
// by the CDN for a week, and every visitor to a cell asks for the same address, so
// one early request turns a cold read of the public sources (seconds) into a kept
// answer when the drop page asks. This page has no use for the reply: its body is not read.

import { cellAddress, type DropCell } from "./city";

export const STILL_MS = 1_500;
/** Guesses in one visit to the map. Whoever only looks around must not use up what landings need. */
export const WARM_MOST = 3;

export interface LinkInfo {
  saveData?: boolean;
  effectiveType?: string;
}

/** Browsers without the Network Information API report nothing, which is not a sign of a slow link. */
export function linkAllowsWarming(link: LinkInfo | undefined): boolean {
  if (!link) return true;
  return !link.saveData && (link.effectiveType === undefined || link.effectiveType === "4g");
}

export interface Warmer {
  /** Call whenever the camera moves, with the cell it would open or null when there is none. */
  look: (cell: DropCell | null) => void;
  stop: () => void;
}

export function createWarmer({ fetch, allowed }: {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  allowed: () => boolean;
}): Warmer {
  const asked = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: { key: string; abort: AbortController } | null = null;
  let refused = false;

  const unschedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const cancel = () => {
    running?.abort.abort();
    running = null;
  };

  async function ask(url: string, signal: AbortSignal) {
    try {
      const reply = await fetch(url, { signal, priority: "low" });
      // The service is asking for room, and a guess is the first thing to give up.
      if (reply.status === 429 || reply.status === 503) refused = true;
      await reply.body?.cancel();
    } catch {
      // Cancelled or offline. The drop page makes its own request and reports its own errors.
    }
  }

  function start(key: string, cell: DropCell) {
    timer = null;
    if (refused || !allowed()) return;
    asked.add(key);
    const mine = { key, abort: new AbortController() };
    running = mine;
    void ask(cellAddress(cell), mine.abort.signal).then(() => {
      if (running === mine) running = null;
    });
  }

  return {
    look(cell) {
      unschedule();
      const key = cell && `${cell.cx},${cell.cy}`;
      if (running && running.key !== key) cancel();
      if (!cell || !key || refused || asked.size >= WARM_MOST || asked.has(key)) return;
      timer = setTimeout(() => start(key, cell), STILL_MS);
    },
    stop() {
      unschedule();
      cancel();
    },
  };
}
