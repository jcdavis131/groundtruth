import { afterEach, describe, expect, it, vi } from "vitest";
import { startElevenLabs } from "./elevenlabs";

const startSession = vi.hoisted(() => vi.fn());
vi.mock("@elevenlabs/client", () => ({ Conversation: { startSession } }));
const quiet = { onStatus: () => {}, onTranscript: () => {}, onReply: () => {}, onError: () => {} };

describe("a talk with an ElevenLabs agent", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([["begins", true], ["cannot begin", false]])("leaves no microphone open that only asked for the permission, when it %s", async (_, begins) => {
    const track = { stop: vi.fn() };
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
    const endSession = vi.fn(async () => {});
    startSession.mockReset().mockImplementation(async () => { if (!begins) throw new Error("no agent"); return { endSession }; });
    const talk = await startElevenLabs("agent", undefined, quiet).catch(() => null);
    expect(track.stop).toHaveBeenCalledOnce();
    talk?.stop();
    expect(endSession).toHaveBeenCalledTimes(begins ? 1 : 0);
  });
});
