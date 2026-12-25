"use client";
// The one voice session. It belongs to the page, not to the control that started it: Settings
// switches it on and closes, and it goes on listening. Provider and keys come from Settings:
//   browser     Web Speech API + local intent parser (default, no key)
//   elevenlabs  ElevenLabs Conversational AI agent with client tools
//   vapi        Vapi web SDK assistant with function calls

import { create } from "zustand";
import { useGlobe } from "@/lib/store/globe";
import { useSettings } from "@/lib/store/settings";
import type { VoiceSession, VoiceStatus } from "./types";

interface Voice {
  /** The voice bar is on the map (components/hud/VoiceControl.tsx). */
  open: boolean;
  status: VoiceStatus;
  transcript: string;
  reply: string;
}

const QUIET = { status: "idle", transcript: "", reply: "" } as const;
export const useVoice = create<Voice>()(() => ({ open: false, ...QUIET }));

export const voiceActive = (status: VoiceStatus) => status !== "idle" && status !== "unsupported";

let session: VoiceSession | null = null;
/** Counts starts and stops, so that a session that was stopped while it connected cannot begin afterwards. */
let run = 0;

async function connect(handlers: Parameters<typeof import("./webSpeech").startWebSpeech>[0]): Promise<VoiceSession | null> {
  const { prefs: { voiceProvider }, keys } = useSettings.getState();
  if (voiceProvider === "elevenlabs" && keys.ELEVENLABS_AGENT_ID) {
    const { startElevenLabs } = await import("./elevenlabs");
    return startElevenLabs(keys.ELEVENLABS_AGENT_ID, keys.ELEVENLABS_API_KEY, handlers);
  }
  if (voiceProvider === "vapi" && keys.VAPI_PUBLIC_KEY && keys.VAPI_ASSISTANT_ID) {
    const { startVapi } = await import("./vapi");
    return startVapi(keys.VAPI_PUBLIC_KEY, keys.VAPI_ASSISTANT_ID, handlers);
  }
  const { startWebSpeech, webSpeechSupported } = await import("./webSpeech");
  if (webSpeechSupported()) return startWebSpeech(handlers);
  handlers.onError("This browser has no Web Speech API. Use Chrome/Edge, or add an ElevenLabs/Vapi key.");
  handlers.onStatus("unsupported");
  return null;
}

/** Shows the bar and starts to listen. */
export async function startVoice(): Promise<void> {
  session?.stop();
  session = null;
  const mine = ++run;
  const say = (part: Partial<Voice>) => { if (run === mine) useVoice.setState(part); };
  const onError = (message: string) => {
    if (run === mine) useGlobe.getState().pushLog({ level: "warn", text: `Voice: ${message}` });
    say({ reply: message });
  };
  useVoice.setState({ open: true, ...QUIET, status: "connecting" });
  try {
    const started = await connect({
      onStatus: (status) => say({ status }),
      onTranscript: (transcript) => say({ transcript }),
      onReply: (reply) => say({ reply }),
      onError,
    });
    if (run === mine) session = started;
    else started?.stop();
  } catch (error) {
    onError(error instanceof Error ? error.message : String(error));
    say({ status: "idle" });
  }
}

/** Stops listening. The bar stays, with what was said. */
export function stopVoice(): void {
  run++;
  session?.stop();
  session = null;
  useVoice.setState({ status: "idle" });
}

/** Stops listening and takes the bar away. */
export function closeVoice(): void {
  stopVoice();
  useVoice.setState({ open: false, ...QUIET });
}
