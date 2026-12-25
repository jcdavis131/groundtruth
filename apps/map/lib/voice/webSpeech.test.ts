import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "./commands";
import { closeVoice, startVoice, stopVoice, useVoice } from "./session";

vi.mock("./commands", () => ({ COMMANDS: [], runCommand: vi.fn(async () => "Ports on.") }));
vi.mock("./intent", () => ({ parseIntent: () => ({ command: "show_layer", args: {} }) }));

/** The browser's recognition, as the standard says: `stop` still gives the words heard so far, `abort` gives none. */
class Recognition {
  static last: Recognition;
  onstart?: () => void; onresult?: (e: unknown) => void; onend?: () => void;
  constructor() { Recognition.last = this; }
  start() { this.onstart?.(); }
  words() { this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "show me ports" }], { isFinal: true })] }); }
  stop() { this.words(); this.onend?.(); }
  abort() { this.onend?.(); }
}
const speech = { cancel: vi.fn(), speak: vi.fn() };

describe("the browser's own speech service", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { SpeechRecognition: Recognition, speechSynthesis: speech });
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text: string) {} });
    vi.mocked(runCommand).mockClear(); speech.speak.mockClear(); speech.cancel.mockClear();
  });
  afterEach(() => { closeVoice(); vi.unstubAllGlobals(); });

  it("does what was said before Stop, and shows and speaks the answer", async () => {
    await startVoice();
    expect(useVoice.getState().status).toBe("listening");
    stopVoice();
    await vi.waitFor(() => expect(useVoice.getState()).toMatchObject({ open: true, status: "idle", transcript: "show me ports", reply: "Ports on." }));
    expect(speech.speak).toHaveBeenCalledOnce();
  });

  it("does nothing more after Close, and is silent", async () => {
    await startVoice();
    closeVoice();
    Recognition.last.words();
    await Promise.resolve();
    expect(runCommand).not.toHaveBeenCalled();
    expect(speech.cancel).toHaveBeenCalled();
    expect(speech.speak).not.toHaveBeenCalled();
    expect(useVoice.getState()).toEqual({ open: false, status: "idle", transcript: "", reply: "" });
  });

  it("does not speak the answer that comes after Close", async () => {
    let answer: (text: string) => void = () => {};
    vi.mocked(runCommand).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await startVoice();
    Recognition.last.words();
    expect(useVoice.getState().status).toBe("thinking");
    closeVoice();
    answer("Ports on.");
    await Promise.resolve();
    expect(speech.speak).not.toHaveBeenCalled();
  });
});
