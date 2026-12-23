// "Go anywhere" by hand: what is typed, what is sent. There is no browser here, so the panel's state is kept
// by the few lines below, and the test finds the field and the form in what the panel returns.

import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Game } from "@/lib/drop/engine";

const kept = vi.hoisted(() => ({ cells: [] as unknown[], at: 0, effects: [] as { deps: unknown; end?: void | (() => void) }[], todo: [] as (() => void)[] }));
vi.mock("react", async (orig) => {
  const cell = (first: unknown) => {
    const i = kept.at++;
    if (!(i in kept.cells)) kept.cells[i] = typeof first === "function" ? first() : first;
    return i;
  };
  return {
    ...(await orig<typeof import("react")>()),
    useState: (first: unknown) => { const i = cell(first); return [kept.cells[i], (v: unknown) => { kept.cells[i] = typeof v === "function" ? v(kept.cells[i]) : v; }]; },
    useRef: (first: unknown) => kept.cells[cell({ current: first })],
    useEffect: (run: () => void | (() => void), deps?: unknown[]) => {
      const i = cell({ deps: null });
      const was = kept.cells[i] as { deps: unknown[] | null; end?: void | (() => void) };
      if (was.deps && deps && deps.every((d, k) => Object.is(d, was.deps![k]))) return;
      kept.todo.push(() => { was.end?.(); was.deps = deps ?? null; was.end = run(); });
    },
  };
});
import { SearchSheet } from "./Panels";

type Any = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function* all(node: ReactNode): Generator<Any> {
  if (Array.isArray(node)) for (const n of node) yield* all(n);
  else if (node && typeof node === "object" && "props" in node) { yield node as Any; yield* all((node as Any).props.children); }
}
const text = (node: ReactNode): string => (Array.isArray(node) ? node.map(text).join("") : typeof node === "string" || typeof node === "number" ? String(node) : node && typeof node === "object" && "props" in node ? text((node as Any).props.children) : "");

const flights: [number, number][] = [];
const game = { go: async (lat: number, lon: number) => void flights.push([lat, lon]) } as unknown as Game;
const draw = () => { kept.at = 0; const tree = SearchSheet({ game, onClose: () => {} }); kept.todo.splice(0).forEach((f) => f()); return [...all(tree)]; };
const part = (type: string) => draw().find((n) => n.type === type)!;
const words = () => text(draw()[0]);
const type = (value: string) => { (part("input").props.onChange as (e: unknown) => void)({ target: { value } }); draw(); };
/** Enter in the field and a press on the form's own button are both this. */
const send = async () => { (part("form").props.onSubmit as (e: unknown) => void)({ preventDefault() {} }); draw(); await vi.advanceTimersByTimeAsync(0); draw(); };

const city = (name: string, lat: number, lon: number, type = "city") => ({ name, lat, lon, type });
const asked: string[] = [];
let reply: () => Promise<Response>;
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(kept, { cells: [], at: 0, todo: [] });
  asked.length = flights.length = 0;
  reply = async () => Response.json({ data: [city("Lisbon, Portugal", 38.7078, -9.1366)] });
  vi.stubGlobal("fetch", (url: string) => { asked.push(url); return reply(); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("asks nobody while a person types, however long they rest", async () => {
  for (const s of ["L", "Li", "Lis", "Lisb", "Lisbo", "Lisbon"]) { type(s); await vi.advanceTimersByTimeAsync(5_000); }
  expect(asked).toEqual([]);
  expect(words()).toMatch(/Enter|Search/);
});

it("asks once on Enter or on its button, and once more only for other words", async () => {
  expect(draw().filter((n) => n.type === "button" && n.props.type === "submit").map(text)).toEqual(["Search"]);
  type("  Lisbon ");
  await send();
  expect(asked).toEqual(["/api/geocode?q=Lisbon"]);
  expect(words()).toContain("Lisbon");
  type("Lisbon, P");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(asked).toHaveLength(1);
  expect(words()).not.toContain("Portugal"); // an answer to other words is not shown for these
});

it("goes to the first place when Enter is pressed again over its answer", async () => {
  type("Lisbon");
  await send();
  expect(flights).toEqual([]);
  await send();
  expect(flights).toEqual([[38.7078, -9.1366]]);
  expect(asked).toHaveLength(1);
});

it("sends one question while it waits, and drops the answer to words that are gone", async () => {
  const answers: ((r: Response) => void)[] = [];
  reply = () => new Promise((ok) => answers.push(ok));
  type("Lisbon");
  await send();
  await send();
  expect(asked).toHaveLength(1);
  type("Porto");
  await send();
  expect(asked).toHaveLength(2);
  answers[1](Response.json({ data: [city("Porto, Portugal", 41.1494, -8.6108)] }));
  await vi.advanceTimersByTimeAsync(0);
  answers[0](Response.json({ data: [city("Lisbon, Portugal", 38.7078, -9.1366)] }));
  await vi.advanceTimersByTimeAsync(0);
  expect(words()).toContain("Porto");
  expect(words()).not.toContain("Lisbon");
});

it("does not ask for nothing or one letter, says when the search fails, and may then be asked again", async () => {
  await send();
  type("L");
  await send();
  expect(asked).toEqual([]);
  reply = async () => new Response("", { status: 502 });
  type("東京"); // two signs are a whole name
  await send();
  expect(words()).toContain("not answering");
  reply = async () => Response.json({ data: [{ name: "France", lat: 46, lon: 2, type: "country" }] });
  await send();
  expect(asked).toHaveLength(2);
  expect(words()).toContain("whole country");
});
