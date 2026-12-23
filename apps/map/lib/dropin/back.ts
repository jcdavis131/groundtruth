"use client";
// The browser's Back button while Drop in is on: it ends Drop in, as Escape does, and does not leave
// the site. One extra step in the tab's history stands for "Drop in is on". The city's page takes
// that step's place, so that Back from there returns to the map in one step.

const MARK = "dropIn";
/** A browser that lost our step must not keep the visitor waiting. */
const PATIENCE_MS = 400;

let onBack: (() => void) | null = null;
let settled: (() => void) | null = null;

const marked = (state: unknown) => !!(state as Record<string, unknown> | null)?.[MARK];

function popped(e: PopStateEvent) {
  if (marked(e.state)) return;
  const leave = settled ? null : onBack;
  stop();
  settled?.();
  settled = null;
  leave?.();
}

function stop() {
  onBack = null;
  window.removeEventListener("popstate", popped);
  window.removeEventListener("pagehide", stop);
}

/** Puts the step in. `path` is the view to come back to: the address shows it for as long as Drop in is on. */
export function armBack(path: string, then: () => void): void {
  if (onBack) return;
  try {
    // The framework keeps its own notes in the state; they stay.
    window.history.replaceState(window.history.state, "", path);
    window.history.pushState({ ...window.history.state, [MARK]: 1 }, "", path);
  } catch {
    return; // Some embedders forbid it: Back then leaves, as it did before.
  }
  onBack = then;
  window.addEventListener("popstate", popped);
}

/**
 * Opens the city's page in the place of the step. Nothing is waited for: a step taken back first
 * would, in a slow browser, come after the page was asked for and call it off (seen from 450 ms on).
 * Until the page is gone the step stays armed: Back, or Escape through disarmBack, still ends Drop in.
 */
export function leaveFor(url: string): void {
  if (!onBack || !marked(window.history.state)) {
    window.location.assign(url);
    return;
  }
  // A page the browser brings back from its cache starts anew.
  window.addEventListener("pagehide", stop, { once: true });
  window.location.replace(url);
}

/** Takes the step out again. Resolves when the address is the map's own. */
export function disarmBack(): Promise<void> {
  if (!onBack) return Promise.resolve();
  if (!marked(window.history.state)) {
    stop();
    return Promise.resolve();
  }
  return new Promise((done) => {
    const id = setTimeout(() => {
      stop();
      settled = null;
      done();
    }, PATIENCE_MS);
    settled = () => {
      clearTimeout(id);
      done();
    };
    window.history.back();
  });
}
