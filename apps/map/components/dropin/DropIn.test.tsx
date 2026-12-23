import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("a build without the setting", () => {
  it("loads nothing of Drop in, shows nothing, and answers no to everything", async () => {
    vi.stubEnv("DROP_IN", "");
    vi.resetModules();
    const work = vi.fn(() => ({}));
    vi.doMock("@/lib/dropin/work", work);
    vi.doMock("./Bar", work);
    const [actions, { default: DropIn, DropLinkButton }, { default: DropInButton }] = await Promise.all([import("@/lib/dropin/actions"), import("./DropIn"), import("./DropInButton")]);
    expect(await actions.workReady).toBeNull();
    actions.startDropIn("mouse");
  expect(real.startDropIn).toHaveBeenLastCalledWith("mouse");
  expect([actions.dropInBusy(), actions.dropInClick({ x: 1, y: 1 }), actions.cityBefore(), actions.takeReturnView(), actions.openShared("?drop=1")]).toEqual([false, false, null, false, false]);
    const spot = { lat: 1, lon: 1 };
    expect(renderToStaticMarkup(<><DropIn mobile={false} /><DropInButton /><DropLinkButton spot={spot} /></>)).toBe("");
    actions.startDropIn("mouse");
    actions.dropInAt(spot);
    await actions.workReady;
    expect(work).not.toHaveBeenCalled();
    vi.doUnmock("@/lib/dropin/work");
    vi.doUnmock("./Bar");
  });

  it("has no other way in: the rest of the app names only the four small files", () => {
    const root = join(__dirname, "../..");
    const files = ["app", "components", "lib"].flatMap((d) => (readdirSync(join(root, d), { recursive: true }) as string[]).map((f) => join(d, f)))
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/(components|lib)\/drop(in)?\/|app\/\(drop\)|api\/world\/block/.test(f));
    const named = new Set(files.flatMap((f) => [...readFileSync(join(root, f), "utf8").matchAll(/["']((?:@\/|\.{1,2}\/)[^"']*\/drop(?:in)?\/[^"']+)["']/g)].map((m) => m[1])));
    expect([...named].sort()).toEqual(["@/components/dropin/DropIn", "@/components/dropin/DropInButton", "@/lib/dropin/actions", "@/lib/dropin/setting", "@/lib/dropin/store"]);
  });
});

it("with the setting the same names do the work", async () => {
  vi.stubEnv("DROP_IN", "1");
  vi.resetModules();
  const real = { dropInBusy: () => true, dropInClick: vi.fn(() => true), startDropIn: vi.fn(), takeReturnView: vi.fn(() => false), openShared: vi.fn(() => true) };
  vi.doMock("@/lib/dropin/work", () => real);
  vi.stubGlobal("window", { location: { search: "?in=1" } });
  const actions = await import("@/lib/dropin/actions");
  // Asked before the file is here: the globe opens as always, and is put right after.
  expect(actions.takeReturnView()).toBe(false);
  actions.startDropIn("keys");
  await actions.workReady;
  expect(real.takeReturnView).toHaveBeenCalledOnce();
  expect(real.openShared).toHaveBeenCalledWith("?in=1");
  expect(real.startDropIn).toHaveBeenCalledWith("keys");
  actions.startDropIn("mouse");
  expect(real.startDropIn).toHaveBeenLastCalledWith("mouse");
  expect([actions.dropInBusy(), actions.dropInClick({ x: 1, y: 2 })]).toEqual([true, true]);
  vi.doUnmock("@/lib/dropin/work");
  vi.unstubAllGlobals();
});
