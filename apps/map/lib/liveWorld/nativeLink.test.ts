import { describe, expect, it, vi } from "vitest";
import { WORLD_PROJECTION, WORLD_SCHEMA, type WorldFrame } from "./contract";
import { nativeWorldAvailable, startNativeLink, type NativeLinkStatus } from "./nativeLink";

const RECEIVER = "http://127.0.0.1:41781";
const CHANNEL = "breakwater.live-link/1";
const CHALLENGE = "native-link-test-challenge";
type Browser = Parameters<typeof startNativeLink>[0];
type Store = Parameters<typeof startNativeLink>[1];
type World = ReturnType<Store["getState"]>;
type Event = Parameters<Parameters<Browser["listen"]>[0]>[0];

function frame(revision: number): WorldFrame {
  return {
    schema: WORLD_SCHEMA,
    region: { lon: -85.7645, lat: 38.2805, radiusM: 1000 },
    projection: WORLD_PROJECTION,
    revision,
    generatedAt: 1_796_485_000_000,
    layers: [],
    environment: { weather: null },
    scene: null,
  };
}

function harness(origin = "https://arxiviq.com", blocked = false) {
  let world: World = { active: true, generation: 4, frame: frame(1) };
  let now = 0;
  const states: NativeLinkStatus[] = [];
  const listeners = new Set<(event: Event) => void>();
  const hides = new Set<() => void>();
  const timers = new Set<() => void>();
  const subscriptions = new Set<(state: World) => void>();
  function createReceiver() {
    const close = vi.fn(() => { popup.closed = true; });
    const postMessage = vi.fn<(message: unknown, origin: string) => void>();
    const popup = { closed: false, close, postMessage };
    return popup;
  }
  let receiver = createReceiver();
  let challenge = CHALLENGE;
  let challenges = 0;
  const open = vi.fn(() => {
    receiver = createReceiver();
    return blocked ? null : receiver;
  });
  const browser: Browser = {
    origin,
    challenge: () => {
      challenges += 1;
      challenge = challenges === 1 ? CHALLENGE : `${CHALLENGE}-${challenges}`;
      return challenge;
    },
    now: () => now,
    open,
    listen: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onPageHide: (listener) => {
      hides.add(listener);
      return () => { hides.delete(listener); };
    },
    every: (callback, period) => {
      expect(period).toBe(250);
      timers.add(callback);
      return () => { timers.delete(callback); };
    },
  };
  const store: Store = {
    getState: () => world,
    subscribe: (callback) => {
      subscriptions.add(callback);
      return () => { subscriptions.delete(callback); };
    },
  };
  function update(properties: Partial<World>) {
    world = { ...world, ...properties };
    for (const subscription of subscriptions) subscription(world);
  }
  function advance(ms: number) {
    const until = now + ms;
    while (now < until) {
      now += 250;
      for (const timer of timers) timer();
    }
    expect(now).toBe(until);
  }
  function reply(type: string, data: Record<string, unknown> = {}, event: Partial<Event> = {}) {
    for (const listener of listeners) {
      listener({ source: receiver, origin: RECEIVER,
        data: { channel: CHANNEL, type, challenge, ...data }, ...event });
    }
  }
  function sent(type: string) {
    return receiver.postMessage.mock.calls.map(([message]) => message as { type: string; frame?: WorldFrame })
      .filter((message) => message.type === type);
  }
  function sentFrames() {
    return sent("frame").map(({ frame }) => frame?.revision);
  }
  function expectClosed() {
    expect([listeners.size, hides.size, timers.size, subscriptions.size]).toEqual([0, 0, 0, 0]);
  }
  return {
    start: () => startNativeLink(browser, store, (state) => states.push(state)),
    latestStatus: () => states.at(-1),
    pageHide: () => { for (const hide of hides) hide(); },
    open, update, advance, reply, sent, sentFrames, expectClosed,
    get close() { return receiver.close; },
    get postMessage() { return receiver.postMessage; },
    get receiver() { return receiver; },
  };
}

describe("Breakwater native live link", () => {
  it("opens only a fresh popup at the fixed receiver for exact permitted map origins", () => {
    for (const origin of ["https://arxiviq.com", "https://www.arxiviq.com", "http://localhost:4183"]) {
      expect(nativeWorldAvailable(origin)).toBe(true);
      const link = harness(origin);
      expect(link.open).not.toHaveBeenCalled();
      link.start();
      expect(link.open).toHaveBeenCalledExactlyOnceWith(RECEIVER, "_blank", "popup,width=540,height=460");
      expect(link.postMessage).toHaveBeenCalledExactlyOnceWith(
        { channel: CHANNEL, challenge: CHALLENGE, type: "hello" }, RECEIVER,
      );
    }
    for (const origin of ["null", "http://arxiviq.com", "https://arxiviq.com.example",
      "https://localhost:4183", "http://127.0.0.1:4183", "http://localhost:4184"]) {
      expect(nativeWorldAvailable(origin)).toBe(false);
      const link = harness(origin);
      link.start();
      expect(link.open).not.toHaveBeenCalled();
      link.expectClosed();
    }
  });

  it("surfaces a blocked popup and a bounded offline handshake without sharing any frame", () => {
    const blocked = harness(undefined, true);
    blocked.start();
    expect(blocked.latestStatus()).toMatchObject({ phase: "error", detail: expect.stringContaining("popup was blocked") });
    blocked.expectClosed();

    const offline = harness();
    offline.start();
    offline.advance(1000);
    expect(offline.sent("hello")).toHaveLength(3);
    expect(offline.sentFrames()).toEqual([]);
    offline.advance(11_000);
    expect(offline.latestStatus()).toMatchObject({ phase: "error", detail: expect.stringContaining("did not answer") });
    expect(offline.close).toHaveBeenCalledOnce();
    offline.expectClosed();
  });

  it("requires the exact source, origin, channel, challenge and reply fields", () => {
    const link = harness();
    link.start();
    link.reply("ready", {}, { source: {} });
    link.reply("ready", {}, { origin: "http://localhost:41781" });
    link.reply("ready", { channel: CHANNEL + "x" });
    link.reply("ready", { challenge: "wrong" });
    link.reply("ready", { session: "unexpected" });
    link.reply("ready", {}, { data: [] });
    expect(link.latestStatus()).toMatchObject({ phase: "connecting" });
    expect(link.sentFrames()).toEqual([]);
    link.reply("ready");
    expect(link.latestStatus()).toMatchObject({ phase: "connected", lastAck: null });
    expect(link.sentFrames()).toEqual([1]);
    link.reply("ack", { revision: 1, sequence: 2 });
    link.reply("ack", { revision: 2, sequence: 1 });
    link.reply("ack", { revision: 1, sequence: 1.5 });
    link.reply("ack", { revision: 1, sequence: 1, token: "unexpected" });
    expect(link.latestStatus()).toMatchObject({ lastAck: null });
    link.reply("ack", { revision: 1, sequence: 1 });
    expect(link.latestStatus()).toMatchObject({ lastAck: 1 });
  });

  it("coalesces updates during handshake and in-flight delivery at one frame per second", () => {
    const link = harness();
    link.start();
    link.update({ frame: frame(2) });
    link.update({ frame: frame(3) });
    link.reply("ready");
    expect(link.sentFrames()).toEqual([3]);
    link.update({ frame: frame(4) });
    link.update({ frame: frame(5) });
    link.advance(750);
    expect(link.sentFrames()).toEqual([3]);
    link.reply("ack", { revision: 3, sequence: 1 });
    expect(link.sentFrames()).toEqual([3]);
    link.advance(250);
    expect(link.sentFrames()).toEqual([3, 5]);
    link.update({ frame: frame(6) });
    link.reply("ack", { revision: 3, sequence: 1 });
    link.advance(1000);
    expect(link.sentFrames()).toEqual([3, 5]);
    link.reply("ack", { revision: 5, sequence: 2 });
    expect(link.sentFrames()).toEqual([3, 5, 6]);
    for (const [, targetOrigin] of link.postMessage.mock.calls) expect(targetOrigin).toBe(RECEIVER);
  });

  it("sends periodic heartbeats, holding the newest revision while a heartbeat awaits alive", () => {
    const link = harness();
    link.start();
    link.reply("ready");
    link.reply("ack", { revision: 1, sequence: 1 });
    link.advance(4750);
    expect(link.sent("heartbeat")).toEqual([]);
    link.advance(250);
    expect(link.sent("heartbeat")).toHaveLength(1);
    link.update({ frame: frame(2) });
    link.update({ frame: frame(3) });
    link.reply("alive", { challenge: "wrong" });
    link.advance(250);
    expect(link.sentFrames()).toEqual([1]);
    link.reply("alive");
    expect(link.sentFrames()).toEqual([1, 3]);
    expect(link.latestStatus()).toMatchObject({ phase: "connected", lastAck: 1 });
  });

  it("backs off on recoverable errors, retains newer frames and caps retries", () => {
    const link = harness();
    link.start();
    link.reply("ready");
    link.reply("error", { reason: "Temporary receiver issue.", fatal: false });
    expect(link.latestStatus()).toMatchObject({ phase: "connected", detail: expect.stringContaining("Retrying") });
    link.update({ frame: frame(2) });
    link.advance(750);
    expect(link.sentFrames()).toEqual([1]);
    link.advance(250);
    expect(link.sentFrames()).toEqual([1, 2]);
    link.reply("error", { reason: "Temporary receiver issue.", fatal: false });
    link.advance(2000);
    expect(link.sentFrames()).toEqual([1, 2, 2]);
    link.reply("error", { reason: "Temporary receiver issue.", fatal: false });
    expect(link.latestStatus()).toMatchObject({ phase: "error", lastAck: null, detail: "Temporary receiver issue." });
    expect(link.sent("disconnect")).toHaveLength(1);
    link.expectClosed();
  });

  it("keeps the frame retry limit across a successful scheduled heartbeat", () => {
    const link = harness();
    const temporary = { reason: "Temporary frame write issue.", fatal: false };
    link.start();
    link.reply("ready");
    link.advance(3500);
    link.reply("error", temporary);
    link.advance(1000);
    link.reply("error", temporary);
    link.advance(2000);
    expect(link.sent("heartbeat")).toHaveLength(1);
    link.reply("alive");
    expect(link.sentFrames()).toEqual([1, 1, 1]);
    link.reply("error", temporary);
    expect(link.latestStatus()).toMatchObject({ phase: "error" });
    link.expectClosed();
  });

  it("reports fatal attach failure and bounds an unanswered update without an ambiguous replay", () => {
    const conflict = harness();
    conflict.start();
    conflict.reply("error", { reason: "Another browser is connected.", fatal: true });
    expect(conflict.latestStatus()).toMatchObject({
      phase: "error",
      detail: "Another browser is connected. Disconnect the other browser first. If the previous link just closed, wait 15 seconds and select Connect to Breakwater again.",
    });
    conflict.expectClosed();

    const link = harness();
    link.start();
    link.reply("ready");
    link.reply("ack", { revision: 1, sequence: 1 });
    link.update({ frame: frame(2) });
    link.advance(1000);
    link.advance(8750);
    expect(link.latestStatus()).toMatchObject({ phase: "connected", lastAck: 1 });
    link.advance(250);
    expect(link.sentFrames()).toEqual([1, 2]);
    expect(link.latestStatus()).toMatchObject({ phase: "error", lastAck: 1, detail: expect.stringContaining("stopped responding") });
    expect(link.latestStatus()?.detail).toContain("Revision 2 was not acknowledged");
    expect(link.latestStatus()?.detail).toContain("may already have been received");
    expect(link.latestStatus()?.detail).toContain("Connect to Breakwater");
    expect(link.sent("disconnect")).toHaveLength(1);
    link.expectClosed();
  });

  it("explains a still-active session on immediate reconnect without replay or takeover", () => {
    const link = harness();
    link.start();
    link.reply("ready");
    link.advance(9000);
    expect(link.sentFrames()).toEqual([1]);
    link.expectClosed();
    // Simulate a committed frame with a lost ack and unsuccessful detach.
    link.start();
    link.reply("error", { reason: "Another browser is connected.", fatal: true });
    expect(link.latestStatus()?.detail).toContain("15 seconds");
    expect(link.latestStatus()?.detail).toContain("Another browser is connected.");
    expect(link.latestStatus()).toMatchObject({ phase: "error", lastAck: null });
    link.expectClosed();
    link.update({ frame: frame(2) });
    link.advance(15_000);
    expect(link.sentFrames()).toEqual([]);
    expect(link.open).toHaveBeenCalledTimes(2);
    link.start();
    link.reply("ready");
    expect(link.sentFrames()).toEqual([2]);
    link.reply("ack", { revision: 2, sequence: 1 });
    expect(link.latestStatus()).toMatchObject({ phase: "connected", lastAck: 2 });
  });

  it("reconnects from the latest frame after an uncertain delivery and ignores stale replies", () => {
    const link = harness();
    const stopOld = link.start();
    link.reply("ready");
    link.reply("ack", { revision: 1, sequence: 1 });
    link.update({ frame: frame(2) });
    link.advance(1000);
    link.update({ frame: frame(3) });
    link.advance(9000);
    const oldReceiver = link.receiver;
    const oldCalls = oldReceiver.postMessage.mock.calls.length;
    expect(link.sentFrames()).toEqual([1, 2]);
    expect(link.sent("disconnect")).toHaveLength(1);
    expect(link.latestStatus()).toMatchObject({ phase: "error", lastAck: 1 });
    link.expectClosed();

    // The original receiver could have committed revision 2. Its late replies
    // cannot mark a frame shared or trigger additional delivery.
    link.reply("ack", { revision: 2, sequence: 2 });
    link.advance(15_000);
    link.update({ frame: frame(4) });
    expect(oldReceiver.postMessage).toHaveBeenCalledTimes(oldCalls);
    expect(link.latestStatus()).toMatchObject({ phase: "error", lastAck: 1 });
    link.expectClosed();

    const stopNew = link.start();
    expect(link.open).toHaveBeenCalledTimes(2);
    expect(link.receiver).not.toBe(oldReceiver);
    expect(link.postMessage).toHaveBeenCalledExactlyOnceWith(
      { channel: CHANNEL, challenge: CHALLENGE + "-2", type: "hello" }, RECEIVER,
    );
    link.reply("ready", {}, { source: oldReceiver });
    link.reply("ready", { challenge: CHALLENGE });
    expect(link.latestStatus()).toMatchObject({ phase: "connecting", lastAck: null });
    expect(link.sentFrames()).toEqual([]);
    link.reply("ready");
    expect(link.sentFrames()).toEqual([4]);
    expect(link.latestStatus()).toMatchObject({ phase: "connected", lastAck: null });
    link.reply("ack", { revision: 4, sequence: 1 }, { source: oldReceiver });
    link.reply("ack", { revision: 4, sequence: 1, challenge: CHALLENGE });
    link.reply("ack", { revision: 2, sequence: 2, challenge: CHALLENGE }, { source: oldReceiver });
    link.reply("closed", {}, { source: oldReceiver });
    stopOld();
    expect(link.latestStatus()).toMatchObject({ phase: "connected", lastAck: null });
    expect(link.sentFrames()).toEqual([4]);
    link.reply("ack", { revision: 4, sequence: 1 });
    expect(link.latestStatus()).toMatchObject({ phase: "connected", lastAck: 4 });
    expect(oldReceiver.postMessage).toHaveBeenCalledTimes(oldCalls);
    stopNew();
    expect(link.sent("disconnect")).toHaveLength(1);
    link.expectClosed();
  });

  it("distinguishes an unconfirmed frame after a fatal reply or receiver closure from an explicit rejection", () => {
    for (const interrupt of [
      (link: ReturnType<typeof harness>) => link.reply("error", { reason: "The operation timed out.", fatal: true }),
      (link: ReturnType<typeof harness>) => { link.receiver.closed = true; link.advance(250); },
      (link: ReturnType<typeof harness>) => link.reply("closed"),
    ]) {
      const link = harness();
      link.start();
      link.reply("ready");
      interrupt(link);
      expect(link.latestStatus()).toMatchObject({ lastAck: null });
      expect(link.latestStatus()?.detail).toContain("Revision 1 was not acknowledged");
      expect(link.latestStatus()?.detail).toContain("may already have been received");
      expect(link.latestStatus()?.detail).toContain("Connect to Breakwater");
      link.advance(9000);
      expect(link.sentFrames()).toEqual([1]);
      link.expectClosed();
    }
  });

  it("cleans timers and subscriptions on a stopped or changed world, unmount, pagehide or popup closure", () => {
    for (const exit of [
      (link: ReturnType<typeof harness>) => link.update({ active: false, frame: null }),
      (link: ReturnType<typeof harness>) => link.update({ generation: 5, frame: frame(3) }),
      (link: ReturnType<typeof harness>) => link.pageHide(),
    ]) {
      const link = harness();
      link.start();
      link.reply("ready");
      exit(link);
      expect(link.sent("disconnect")).toHaveLength(1);
      link.advance(15_000);
      expect(link.sentFrames()).toEqual([1]);
      link.expectClosed();
    }
    const removed = harness();
    const dispose = removed.start();
    removed.reply("ready");
    dispose(false);
    expect(removed.latestStatus()).toMatchObject({ phase: "connected" });
    removed.expectClosed();

    const closed = harness();
    closed.start();
    closed.receiver.closed = true;
    closed.advance(250);
    expect(closed.latestStatus()).toMatchObject({ phase: "disconnected" });
    closed.expectClosed();

    const remote = harness();
    remote.start();
    remote.reply("ready");
    remote.reply("closed");
    expect(remote.latestStatus()).toMatchObject({ phase: "disconnected" });
    expect(remote.sent("disconnect")).toHaveLength(0);
    remote.expectClosed();
  });
});
