import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGlobe } from "@/lib/store/globe";
import { useSettings } from "@/lib/store/settings";
import { closeVoice, startVoice, stopVoice, useVoice } from "./session";
import type { VoiceSessionHandlers } from "./types";

const browser = vi.hoisted(() => ({ supported: true, sessions: [] as Array<{ handlers: unknown; stopped: number }>, answer: undefined as undefined | Promise<void> }));
vi.mock("./webSpeech", () => ({
  webSpeechSupported: () => browser.supported,
  startWebSpeech: (handlers: VoiceSessionHandlers) => {
    const session = { handlers, stopped: 0 };
    browser.sessions.push(session);
    handlers.onStatus("listening");
    return { stop: () => { session.stopped++; handlers.onStatus("idle"); } };
  },
}));
vi.mock("./elevenlabs", () => ({
  startElevenLabs: async (_agent: string, _key: string, handlers: VoiceSessionHandlers) => {
    const session = { handlers, stopped: 0 };
    browser.sessions.push(session);
    await browser.answer;
    handlers.onStatus("listening");
    return { stop: () => { session.stopped++; } };
  },
}));
const heard = (i: number) => browser.sessions[i].handlers as VoiceSessionHandlers;
const voice = () => useVoice.getState();
const { prefs, keys } = useSettings.getState();

describe("the voice session", () => {
  beforeEach(() => { Object.assign(browser, { supported: true, sessions: [], answer: undefined }); });
  afterEach(() => { closeVoice(); useSettings.setState({ prefs, keys }); });

  it("shows the bar, listens, and tells what was heard and answered", async () => {
    await startVoice();
    expect(voice()).toEqual({ open: true, status: "listening", transcript: "", reply: "" });
    heard(0).onTranscript("show me ports", true);
    heard(0).onReply("Ports on.");
    expect(voice()).toMatchObject({ transcript: "show me ports", reply: "Ports on." });
    await startVoice();
    expect(browser.sessions.map((s) => s.stopped)).toEqual([1, 0]);
    expect(voice()).toMatchObject({ status: "listening", transcript: "", reply: "" });
  });

  it("keeps the bar and the words after Stop, and takes them away with Close", async () => {
    await startVoice();
    heard(0).onTranscript("go live", true);
    stopVoice();
    expect(browser.sessions[0].stopped).toBe(1);
    expect(voice()).toMatchObject({ open: true, status: "idle", transcript: "go live" });
    // The answer to what was said by then still comes; the microphone does not.
    heard(0).onStatus("listening");
    heard(0).onReply("Live.");
    expect(voice()).toEqual({ open: true, status: "idle", transcript: "go live", reply: "Live." });
    closeVoice();
    expect(voice()).toEqual({ open: false, status: "idle", transcript: "", reply: "" });
    heard(0).onReply("too late");
    heard(0).onStatus("speaking");
    expect(voice()).toEqual({ open: false, status: "idle", transcript: "", reply: "" });
  });

  it.each([["closed", closeVoice, false], ["stopped", stopVoice, true]])("never listens when it was %s while it connected", async (_, leave, open) => {
    useSettings.setState({ prefs: { ...prefs, voiceProvider: "elevenlabs" }, keys: { ELEVENLABS_AGENT_ID: "agent" } });
    let connected = () => {};
    browser.answer = new Promise<void>((resolve) => { connected = resolve; });
    const starting = startVoice();
    await vi.waitFor(() => expect(browser.sessions).toHaveLength(1));
    expect(voice().status).toBe("connecting");
    leave();
    connected();
    await starting;
    expect(browser.sessions[0].stopped).toBe(1);
    expect(voice()).toEqual({ open, status: "idle", transcript: "", reply: "" });
  });

  it("says so where the browser cannot listen", async () => {
    browser.supported = false;
    const log = vi.spyOn(useGlobe.getState(), "pushLog");
    await startVoice();
    expect(voice()).toMatchObject({ open: true, status: "unsupported", reply: expect.stringContaining("no Web Speech API") });
    expect(log).toHaveBeenCalledWith({ level: "warn", text: expect.stringContaining("Voice: This browser") });
    log.mockRestore();
  });
});
