import { afterEach, describe, expect, it, vi } from "vitest";
import { dropInOn, dropInSetting, DROP_PATH } from "./setting";

describe("DROP_IN", () => {
  it("is on for 1 and true, and off for everything else", () => {
    for (const raw of ["1", " 1\n", "true", "TRUE"]) expect(dropInSetting(raw)).toBe("1");
    for (const raw of [undefined, "", " ", "0", "false", "no", "off", "2", "https://game.example.com"]) expect(dropInSetting(raw)).toBe("");
  });

  it("opens a page of this site", () => {
    expect(DROP_PATH).toBe("/drop");
  });
});

describe("next.config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  async function config(raw: string | undefined) {
    vi.stubEnv("DROP_IN", raw);
    vi.resetModules();
    return (await import("../../next.config")).default;
  }

  it("fixes the answer when the app is built, for the browser and the server alike", async () => {
    for (const raw of [undefined, "", "0", "yes please"]) expect((await config(raw)).env).toEqual({ DROP_IN: "" });
    expect((await config("1")).env).toEqual({ DROP_IN: "1" });
  });

  it("is off unless the build said yes", () => {
    for (const v of [undefined, "", "0"]) {
      vi.stubEnv("DROP_IN", v);
      expect(dropInOn()).toBe(false);
    }
    vi.stubEnv("DROP_IN", "1");
    expect(dropInOn()).toBe(true);
  });
});
