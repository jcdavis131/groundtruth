// Warms the server for the cell a visitor would drop into. The route answers
// no-store, so the browser keeps nothing and the reply body is not read: the
// gain is the server's own cache, which turns a cold read of the public sources
// (seconds) into a warm one when the drop page asks for the same address.

import { sceneAddress, type DropCell } from "./city";

export const STILL_MS = 1_500;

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
    void ask(sceneAddress(cell), mine.abort.signal).then(() => {
      if (running === mine) running = null;
    });
  }

  return {
    look(cell) {
      unschedule();
      const key = cell && `${cell.cx},${cell.cy}`;
      if (running && running.key !== key) cancel();
      if (!cell || !key || refused || asked.has(key)) return;
      timer = setTimeout(() => start(key, cell), STILL_MS);
    },
    stop() {
      unschedule();
      cancel();
    },
  };
}
