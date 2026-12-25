import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { santaAt } from "@/lib/santa/route";
import { useSanta } from "@/lib/santa/store";
import SantaButton from "./SantaButton";
import SantaTracker, { headline, midnightLine, nextLine } from "./SantaTracker";

const utc = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h, m);

describe("what the card says", () => {
  it.each([
    [utc(24, 9), "Santa is getting ready at the North Pole", "Take-off in 30:00"],
    [utc(25, 0, 8), "Santa is in London, United Kingdom!", "Next: Dublin, Ireland, in 5:00"],
    [utc(25, 0, 11), "Santa is flying to Dublin, Ireland", "Lands in 2:00"],
    [utc(25, 6, 1), "Santa is in Austin, Texas!", "Next: Dallas, Texas, in 4:00"],
    [utc(25, 11, 30), "Santa is flying home to the North Pole", "Lands in 15:00"],
    [utc(25, 13), "Santa is home at the North Pole. Merry Christmas!", null],
  ])("at %i: %s", (now, says, next) => {
    expect([headline(santaAt(now)), nextLine(santaAt(now), now)]).toEqual([says, next]);
  });

  it("counts to Christmas Day on the visitor's clock", () => {
    expect([utc(25, 0), utc(25, 6), utc(26, 6)].map((now) => midnightLine(now, utc(25, 6)))).toEqual([
      "6 h 0 min until Christmas Day where you are", "It is Christmas Day where you are!", "Merry Christmas!",
    ]);
  });

  it("says that it is a story and not a source, and has big buttons", () => {
    const html = renderToStaticMarkup(<SantaTracker />);
    expect(html).toContain("A Christmas story from our elves, not one of this map&#x27;s data sources.");
    expect(html).toMatch(/min-h-12[^>]*>.*?Find Santa/);
    expect(html).toMatch(/min-h-12[^>]*>.*?Back to the map/);
    expect(html).toMatch(/<canvas role="img" aria-label="Santa in his sleigh[^>]*>.*?aria-label="Say hello to Santa"/);
  });

  it("he is there before any picture has come: the first render holds the plain drawing", () => {
    expect(renderToStaticMarkup(<SantaTracker />)).toMatch(/<canvas role="img"[^>]*><\/canvas><span aria-hidden="true"><svg/);
  });
});

it("the server never draws the door, so the first paint agrees with it", () => {
  expect(renderToStaticMarkup(<SantaButton />)).toBe("");
});

describe("the link", () => {
  const replaceState = vi.fn();
  beforeEach(() => {
    replaceState.mockClear();
    vi.stubGlobal("window", { location: { href: "https://atlas.test/?lat=30&santa=1" }, history: { state: 7, replaceState } });
    return () => vi.unstubAllGlobals();
  });
  const to = () => String(replaceState.mock.calls[0][2]);

  it("keeps ?santa=1 while the tracker is open and drops only that on closing", () => {
    useSanta.getState().start(null);
    expect([useSanta.getState().open, to()]).toEqual([true, "https://atlas.test/?lat=30&santa=1"]);
    replaceState.mockClear();
    useSanta.getState().stop();
    expect([useSanta.getState().open, to()]).toEqual([false, "https://atlas.test/?lat=30"]);
  });
});
