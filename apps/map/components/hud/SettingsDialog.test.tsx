// The window draws into a portal, which server markup leaves out, so the dialog and its tabs are stand-ins that draw in place.
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useGlobe } from "@/lib/store/globe";
import { closeVoice, useVoice } from "@/lib/voice/session";
import InfoPanel from "./InfoPanel";
import SettingsDialog, { switchVoice } from "./SettingsDialog";
import VoiceControl from "./VoiceControl";

vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return { Dialog: Pass, DialogContent: Pass, DialogDescription: Pass, DialogHeader: Pass, DialogTitle: Pass };
});
vi.mock("@/components/ui/tabs", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return {
    Tabs: ({ defaultValue, children }: { defaultValue: string; children?: ReactNode }) => <div data-opens={defaultValue}>{children}</div>,
    TabsList: Pass,
    TabsTrigger: ({ children }: { children?: ReactNode }) => <b>{children}</b>,
    TabsContent: ({ value, children }: { value: string; children?: ReactNode }) => <section id={value}>{children}</section>,
  };
});
vi.mock("@/lib/voice/webSpeech", () => ({
  webSpeechSupported: () => true,
  startWebSpeech: (h: { onStatus: (s: string) => void }) => { h.onStatus("listening"); return { stop: () => {} }; },
}));

const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

describe("Settings", () => {
  it("opens on Display, with the theme and voice control first", () => {
    const html = renderToStaticMarkup(<SettingsDialog />);
    expect(html).toContain('data-opens="display"');
    expect([...html.matchAll(/<b>([^<]*)<\/b>/g)].map((m) => m[1])).toEqual(["Display", "Data", "API keys", "Messages"]);
    const rows = [...html.split('<section id="display">')[1].split("</section>")[0].matchAll(/<label.*?<\/label>/g)].map((m) => m[0]);
    expect(rows.slice(0, 3).map(words)).toEqual(["Dark theme", "Voice control Say, for example: show me flights over Austin", "Scanlines &amp; sweep overlay"]);
    for (const row of rows.slice(0, -1)) expect(row).toMatch(/^<label class="[^"]*min-h-11.*role="switch"/);
  });

  it("has the map's messages, newest first, which are not on the map any more", () => {
    const messages = () => words(renderToStaticMarkup(<SettingsDialog />).split('<section id="messages">')[1].split("</section>")[0]);
    expect(messages()).toMatch(/^Nothing yet\./);
    const first = useGlobe.getInitialState();
    try {
      first.log = [{ n: 2, t: Date.UTC(2026, 11, 25, 18, 4, 5), level: "warn", text: "Ports: no answer" }, { n: 1, t: Date.UTC(2026, 11, 25, 18, 4), level: "info", text: "Globe ready" }];
      expect(messages()).toBe("Newest first. Times in UTC. 18:04:05 Ports: no answer 18:04:00 Globe ready");
      expect(renderToStaticMarkup(<InfoPanel />)).toBe("");
    } finally {
      first.log = [];
    }
  });
});

describe("voice control", () => {
  const first = useVoice.getInitialState();
  const was = { ...first };
  afterEach(() => { Object.assign(first, was); closeVoice(); });
  const drawn = (patch: Partial<typeof was>) => {
    Object.assign(first, was, patch);
    return renderToStaticMarkup(<VoiceControl compact />);
  };

  it("closes Settings and listens when it is switched on, and leaves the map when it is switched off", async () => {
    useGlobe.getState().setSettingsOpen(true);
    switchVoice(true);
    expect(useGlobe.getState().settingsOpen).toBe(false);
    await vi.waitFor(() => expect(useVoice.getState()).toMatchObject({ open: true, status: "listening" }));
    switchVoice(false);
    expect(useVoice.getState()).toMatchObject({ open: false, status: "idle" });
  });

  it("is not on the map until it is asked for", () => {
    expect(drawn({})).toBe("");
  });

  it("says what it does, what it heard and what it answered, with one button to speak or to stop", () => {
    expect(words(drawn({ open: true }))).toBe("Press the microphone and speak");
    expect(drawn({ open: true })).toContain('aria-label="Speak"');
    expect(words(drawn({ open: true, status: "listening" }))).toBe("Listening");
    expect(drawn({ open: true, status: "listening" })).toContain('aria-label="Stop listening"');
    expect(words(drawn({ open: true, transcript: "show me ports", reply: "Ports on." }))).toBe("You: show me ports Ports on.");
    expect(drawn({ open: true })).toMatch(/role="status".*aria-label="Close voice control"/);
  });
});
