import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const CITY = ["@/lib/dropin/work", "./Bar", "./LinkButton"] as const;
const SPOT = { lat: 1, lon: 1 };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const m of [...CITY, "@/lib/dropin/actions", "./DropIn"]) vi.doUnmock(m);
  vi.resetModules();
});

describe.each(["page", "1", ""])("a build without the city page (%j)", (built) => {
  it("goes every way it went before, and loads nothing of the city", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", built);
    vi.resetModules();
    const work = vi.fn(() => ({}));
    for (const m of CITY) vi.doMock(m, work);
    const us = { dropInBusy: vi.fn(() => true), dropInClick: vi.fn(() => true), cancelDropIn: vi.fn(), startDropIn: vi.fn(), dropInAt: vi.fn() };
    vi.doMock("@/lib/dropin/actions", () => us);
    vi.doMock("./DropIn", () => ({ default: ({ mobile }: { mobile: boolean }) => `the bar, ${mobile}` }));
    const door = await import("@/lib/dropin/door");
    const { default: Door, DropLinkButton } = await import("./Door");
    const at = { x: 1, y: 2 };
    expect([door.dropInBusy(), door.dropInClick(at)]).toEqual([true, true]);
    // At once, in the same click: nothing is waited for.
    door.startDropIn("keys");
    door.dropInAt(SPOT);
    door.cancelDropIn();
    expect([us.dropInClick, us.startDropIn, us.dropInAt].map((f) => f.mock.calls)).toEqual([[[at]], [["keys"]], [[SPOT]]]);
    expect(us.cancelDropIn).toHaveBeenCalledOnce();
    expect(renderToStaticMarkup(<><Door mobile /><DropLinkButton spot={SPOT} /></>)).toBe("the bar, true");
    // What only the city page needs is not there.
    expect([door.cityBefore(), door.beenToCity(), door.takeReturnView(), door.openShared("?lat=1&lon=1&drop=1")]).toEqual([null, false, false, false]);
    expect(await door.workReady).toBeNull();
    expect(work).not.toHaveBeenCalled();
  });
});

it("has no other way in: the rest of the app names only the doors", () => {
  const root = join(__dirname, "../..");
  const files = ["app", "components", "lib"].flatMap((d) => (readdirSync(join(root, d), { recursive: true }) as string[]).map((f) => join(d, f)))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/(components|lib)\/drop(in)?\/|app\/\(drop\)|api\/world\/block/.test(f));
  const named = new Set(files.flatMap((f) => [...readFileSync(join(root, f), "utf8").matchAll(/["']((?:@\/|\.{1,2}\/)[^"']*\/drop(?:in)?\/[^"']+)["']/g)].map((m) => m[1])));
  expect([...named].sort()).toEqual(["@/components/dropin/CityButton", "@/components/dropin/Door", "@/components/dropin/DropInButton", "@/lib/dropin/door", "@/lib/dropin/setting", "@/lib/dropin/store"]);
});

it("with the city page the same names do its work", async () => {
  vi.stubEnv("BREAKWATER_DROP_IN", "city");
  vi.resetModules();
  const real = { dropInBusy: () => true, dropInClick: vi.fn(() => true), startDropIn: vi.fn(), takeReturnView: vi.fn(() => false), openShared: vi.fn(() => true) };
  const us = { dropInBusy: vi.fn(), dropInClick: vi.fn(), cancelDropIn: vi.fn(), startDropIn: vi.fn(), dropInAt: vi.fn() };
  vi.doMock("@/lib/dropin/work", () => real);
  vi.doMock("@/lib/dropin/actions", () => us);
  vi.stubGlobal("window", { location: { search: "?in=1" } });
  const door = await import("@/lib/dropin/door");
  // Asked before the file is here: the globe opens as always, and is put right after.
  expect(door.takeReturnView()).toBe(false);
  door.startDropIn("keys");
  await door.workReady;
  expect(real.takeReturnView).toHaveBeenCalledOnce();
  expect(real.openShared).toHaveBeenCalledWith("?in=1");
  expect(real.startDropIn).toHaveBeenCalledWith("keys");
  door.startDropIn("mouse");
  expect(real.startDropIn).toHaveBeenLastCalledWith("mouse");
  expect([door.dropInBusy(), door.dropInClick({ x: 1, y: 2 })]).toEqual([true, true]);
  for (const f of Object.values(us)) expect(f).not.toHaveBeenCalled();
});
