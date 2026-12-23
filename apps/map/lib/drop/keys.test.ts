import { describe, expect, it } from "vitest";
import { HELP, keyFor } from "./keys";

const press = (code: string, over = {}) => ({ code, key: code.replace("Key", "").toLowerCase(), ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: null, ...over });
const play = { phase: "play" as const, panel: null, paused: false };

describe("keys of the page", () => {
  it("opens and closes", () => {
    expect(keyFor(press("KeyM"), play)).toBe("map");
    expect(keyFor(press("KeyE"), play)).toBe("sources");
    expect(keyFor(press("Slash", { key: "?" }), play)).toBe("help");
    expect(keyFor(press("Escape", { key: "Escape" }), { ...play, panel: "map" })).toBe("close");
    expect(keyFor(press("Escape", { key: "Escape" }), play)).toBe("pause");
  });
  it("goes back to the map with Escape on the way down", () => {
    expect(keyFor(press("Escape", { key: "Escape" }), { ...play, phase: "dive" })).toBe("back");
    expect(keyFor(press("KeyM"), { ...play, phase: "dive" })).toBeNull();
  });
  it("leaves typing, shortcuts and movement alone", () => {
    expect(keyFor(press("KeyM", { target: { tagName: "INPUT", type: "text" } }), play)).toBeNull();
    expect(keyFor(press("KeyL", { ctrlKey: true }), play)).toBeNull();
    for (const code of ["KeyW", "KeyA", "KeyS", "KeyD", "Space", "KeyQ", "KeyG", "KeyF", "KeyB", "KeyV", "KeyR", "KeyC"]) expect(keyFor(press(code), play)).toBeNull();
  });
  it("explains no key twice within a part", () => {
    for (const part of HELP) { const all = part.keys.map(([k]) => k.join()); expect(new Set(all).size).toBe(all.length); }
  });
});
