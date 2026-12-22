import type { WorldFrame } from "./contract";
import { useWorldModel } from "./store";

const CHANNEL = "breakwater.live-link/1";
const RECEIVER = "http://127.0.0.1:41781";
const POLL_MS = 250;
const HELLO_MS = 500;
const CONNECT_TIMEOUT_MS = 12_000;
const RESPONSE_TIMEOUT_MS = 9_000;
const FRAME_INTERVAL_MS = 1000;
const HEARTBEAT_MS = 5000;
const MAX_RETRIES = 2;

export function nativeWorldAvailable(origin: string): boolean {
  return origin === "https://arxiviq.com" || origin === "https://www.arxiviq.com" ||
    origin === "http://localhost:4183";
}

export interface NativeLinkStatus {
  phase: "idle" | "connecting" | "connected" | "disconnected" | "error";
  detail: string;
  lastAck: number | null;
}

type Stop = (announce?: boolean) => void;

interface LinkWindow {
  readonly closed: boolean;
  postMessage(message: unknown, targetOrigin: string): void;
  close(): void;
}

interface ReplyEvent {
  source: unknown;
  origin: string;
  data: unknown;
}

interface LinkBrowser {
  origin: string;
  challenge(): string;
  now(): number;
  open(url: string, target: string, features: string): LinkWindow | null;
  listen(callback: (event: ReplyEvent) => void): () => void;
  onPageHide(callback: () => void): () => void;
  every(callback: () => void, period: number): () => void;
}

interface WorldState {
  active: boolean;
  generation: number;
  frame: WorldFrame | null;
}

interface WorldStore {
  getState(): WorldState;
  subscribe(callback: (state: WorldState) => void): () => void;
}

type Request =
  | { kind: "frame"; revision: number; sentAt: number }
  | { kind: "heartbeat"; sentAt: number };

type Reply =
  | { type: "ready" | "alive" | "closed" }
  | { type: "ack"; revision: number; sequence: number }
  | { type: "error"; reason: string; fatal: boolean };

function validCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function readReply(data: unknown, challenge: string): Reply | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const message = data as Record<string, unknown>;
  if (message.channel !== CHANNEL || message.challenge !== challenge) return null;
  const keys = Object.keys(message).length;
  const type = message.type;
  if ((type === "ready" || type === "alive" || type === "closed") && keys === 3) return { type };
  if (type === "ack" && keys === 5 && validCounter(message.revision) && validCounter(message.sequence)) {
    return { type, revision: message.revision, sequence: message.sequence };
  }
  if (type === "error" && keys === 5 && typeof message.fatal === "boolean" &&
      typeof message.reason === "string" && message.reason.length > 0 && message.reason.length <= 512) {
    return { type, reason: message.reason, fatal: message.fatal };
  }
  return null;
}

/** Open only from the user's click. The injected browser and store keep timing tests deterministic. */
export function startNativeLink(browser: LinkBrowser, store: WorldStore, report: (status: NativeLinkStatus) => void): Stop {
  const world = store.getState();
  if (!nativeWorldAvailable(browser.origin) || !world.active || !world.frame) {
    report({ phase: "error", detail: "Start Live World on a supported map to connect.", lastAck: null });
    return () => {};
  }

  let challenge: string;
  let opened: LinkWindow | null;
  try {
    challenge = browser.challenge();
    opened = browser.open(RECEIVER, "_blank", "popup,width=540,height=460");
  } catch {
    report({ phase: "error", detail: "The local receiver window could not be opened.", lastAck: null });
    return () => {};
  }
  if (!opened) {
    report({ phase: "error", detail: "The receiver popup was blocked. Allow popups for this site and try again.", lastAck: null });
    return () => {};
  }
  const receiver = opened;
  const started = browser.now();
  let helloAt = started - HELLO_MS;
  let nextHeartbeat = 0;
  let lastFrameAt = -Infinity;
  let retryAt = started;
  let frameRetries = 0;
  let heartbeatRetries = 0;
  let pending: Request | null = null;
  let latest: WorldFrame | null = world.frame;
  let lastAck: number | null = null;
  let lastSequence = 0;
  let attached = false;
  let stopped = false;
  const cleanups: Array<() => void> = [];

  function send(type: "hello" | "heartbeat" | "disconnect" | "frame", frame?: WorldFrame): boolean {
    try {
      const message = { channel: CHANNEL, type, challenge };
      receiver.postMessage(frame ? { ...message, frame } : message, RECEIVER);
      return true;
    } catch {
      return false;
    }
  }

  function stop(phase: "error" | "disconnected", detail: string, announce = true, notifyReceiver = true) {
    if (stopped) return;
    stopped = true;
    for (const cleanup of cleanups) cleanup();
    cleanups.length = 0;
    latest = null;
    pending = null;
    if (notifyReceiver && !receiver.closed) {
      send("disconnect");
      // An attached receiver shows its own disconnect status and releases its token.
      if (!attached) receiver.close();
    }
    if (announce) report({ phase, detail, lastAck });
  }

  function interruptionDetail(detail: string): string {
    // A frame can commit before its acknowledgement is lost. Keep lastAck at
    // the last confirmed revision and let a fresh receiver session start over.
    if (pending?.kind === "frame") {
      return `${detail} Revision ${pending.revision} was not acknowledged and may already have been received. Select Connect to Breakwater to share the latest snapshot in a new session.`;
    }
    return `${detail} Select Connect to Breakwater to resume sharing.`;
  }

  function tick() {
    if (stopped) return;
    const now = browser.now();
    if (receiver.closed) {
      stop("disconnected", interruptionDetail("The receiver window closed."), true, false);
      return;
    }
    if (!attached) {
      if (now - started >= CONNECT_TIMEOUT_MS) {
        stop("error", "The local receiver did not answer. Open Breakwater.exe and try connecting again.");
      } else if (now - helloAt >= HELLO_MS) {
        helloAt = now;
        send("hello");
      }
      return;
    }
    if (pending) {
      if (now - pending.sentAt >= RESPONSE_TIMEOUT_MS) {
        stop("error", interruptionDetail("The local receiver stopped responding."));
      }
      return;
    }
    if (now < retryAt) return;

    if (now >= nextHeartbeat) {
      pending = { kind: "heartbeat", sentAt: now };
      nextHeartbeat = now + HEARTBEAT_MS;
      if (!send("heartbeat")) stop("error", "The local receiver could not be reached.");
    } else if (latest && latest.revision > (lastAck ?? 0) && now - lastFrameAt >= FRAME_INTERVAL_MS) {
      pending = { kind: "frame", revision: latest.revision, sentAt: now };
      lastFrameAt = now;
      if (!send("frame", latest)) stop("error", "The world snapshot could not be sent to the receiver.");
    }
  }

  function showConnection(detail = "Connected to the local receiver.") {
    report({ phase: "connected", detail, lastAck });
  }

  function onReply(event: ReplyEvent) {
    if (stopped || event.source !== receiver || event.origin !== RECEIVER) return;
    const message = readReply(event.data, challenge);
    if (!message) return;
    if (message.type === "closed") {
      stop("disconnected", interruptionDetail("Disconnected from the local receiver."), true, false);
      return;
    }
    if (message.type === "ready" && !attached) {
      attached = true;
      nextHeartbeat = browser.now() + HEARTBEAT_MS;
      showConnection();
      tick();
      return;
    }
    if (message.type === "error" && (!attached || pending)) {
      if (message.fatal || !attached || !pending) {
        // An interrupted receiver may still hold its 15-second lease. Never
        // retry an attach automatically or take over another browser's link.
        if (!attached && message.reason === "Another browser is connected.") {
          stop("error", `${message.reason} Disconnect the other browser first. If the previous link just closed, wait 15 seconds and select Connect to Breakwater again.`);
        } else {
          stop("error", attached && pending ? interruptionDetail(message.reason) : message.reason);
        }
      } else {
        const retries = pending.kind === "heartbeat" ? ++heartbeatRetries : ++frameRetries;
        if (retries > MAX_RETRIES) {
          stop("error", message.reason);
          return;
        }
        retryAt = browser.now() + FRAME_INTERVAL_MS * retries;
        if (pending?.kind === "heartbeat") nextHeartbeat = retryAt;
        pending = null;
        showConnection(`Receiver declined the update. Retrying. ${message.reason}`);
      }
      return;
    }
    if (message.type === "ack" && pending?.kind === "frame" &&
        message.revision === pending.revision && message.sequence === lastSequence + 1) {
      pending = null;
      lastAck = message.revision;
      lastSequence = message.sequence;
      frameRetries = 0;
      showConnection();
      tick();
    } else if (message.type === "alive" && pending?.kind === "heartbeat") {
      pending = null;
      heartbeatRetries = 0;
      showConnection();
      tick();
    }
  }

  cleanups.push(browser.listen(onReply), browser.onPageHide(() => stop("disconnected", "", false)));
  cleanups.push(store.subscribe((state) => {
    if (!state.active || !state.frame || state.generation !== world.generation) {
      stop("disconnected", "Live World changed. Connect again to share the current area.");
      return;
    }
    if (!latest || state.frame.revision > latest.revision) latest = state.frame;
  }));
  cleanups.push(browser.every(tick, POLL_MS));
  report({ phase: "connecting", detail: "Opening the Breakwater receiver…", lastAck: null });
  tick();
  return (announce = true) => stop("disconnected", "Disconnected from the local receiver.", announce);
}

export function connectNativeWorld(report: (status: NativeLinkStatus) => void): Stop {
  return startNativeLink({
    origin: window.location.origin,
    challenge: () => window.crypto.randomUUID(),
    now: () => window.performance.now(),
    open: (url, target, features) => window.open(url, target, features),
    listen: (callback) => {
      window.addEventListener("message", callback);
      return () => window.removeEventListener("message", callback);
    },
    onPageHide: (callback) => {
      window.addEventListener("pagehide", callback);
      return () => window.removeEventListener("pagehide", callback);
    },
    every: (callback, period) => {
      const timer = window.setInterval(callback, period);
      return () => window.clearInterval(timer);
    },
  }, useWorldModel, report);
}
