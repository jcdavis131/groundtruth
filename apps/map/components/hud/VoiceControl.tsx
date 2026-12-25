"use client";
// The voice bar on the map: one button to speak or to stop, what was heard and the answer.
// Settings > Display > Voice control brings it (./SettingsDialog.tsx); the session is in lib/voice/session.ts.

import { useEffect } from "react";
import { Loader2, Mic, Square, X } from "lucide-react";
import { closeVoice, startVoice, stopVoice, useVoice, voiceActive } from "@/lib/voice/session";
import type { VoiceStatus } from "@/lib/voice/types";

const WORDS: Record<VoiceStatus, string> = {
  idle: "Press the microphone and speak",
  connecting: "Connecting",
  listening: "Listening",
  thinking: "Working",
  speaking: "Speaking",
  unsupported: "Voice does not work here",
};

export default function VoiceControl({ compact = false }: { compact?: boolean }) {
  const { open, status, transcript, reply } = useVoice();
  // The microphone never outlives the map.
  useEffect(() => closeVoice, []);
  if (!open) return null;
  const active = voiceActive(status);
  const Icon = status === "connecting" || status === "thinking" ? Loader2 : active ? Square : Mic;
  return (
    <section
      aria-label="Voice control"
      data-hud-occluder
      className={`map-voice hud-panel pointer-events-auto flex min-h-[52px] items-center gap-2 px-1.5 py-1 ${compact ? "w-full" : "col-start-1 w-[min(340px,100%)] justify-self-end"}`}
    >
      <button type="button" onClick={() => (active ? stopVoice() : void startVoice())} aria-label={active ? "Stop listening" : "Speak"} title={active ? "Stop listening" : "Speak"} className={`hud-btn size-11 shrink-0 justify-center p-0! ${active ? "text-alert" : ""}`}>
        <Icon aria-hidden="true" className={`size-4 ${Icon === Loader2 ? "animate-spin motion-reduce:animate-none" : ""}`} />
      </button>
      <div role="status" className="max-h-[4.5rem] min-w-0 flex-1 overflow-y-auto text-[13px] leading-snug text-foreground">
        {transcript && <p><span className="text-muted-foreground">You: </span>{transcript}</p>}
        {reply && <p>{reply}</p>}
        {(active || !(transcript || reply)) && <p className="text-muted-foreground">{WORDS[status]}</p>}
      </div>
      <button type="button" onClick={closeVoice} aria-label="Close voice control" title="Close voice control" className="hud-btn size-11 shrink-0 justify-center p-0!">
        <X aria-hidden="true" className="size-4" />
      </button>
    </section>
  );
}
