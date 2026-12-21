import { describe, expect, it } from "vitest";
import { createFleet, takeover, spectate } from "./pilots";
import { IDLE_INPUT } from "./drive";
import { createRunLog } from "./run-log";

const gas = { ...IDLE_INPUT, gas:1 };
const setup = () => {
  const f = createFleet();
  const log = createRunLog(-73.98553, 40.75856, true);
  function move(distance:number, mask=0) {
    const v = f.vehicles[f.controlled];
    for (let i=0; i<distance; i++) {
      f.tick++;
      v.state = {...v.state, x:v.state.x + 0.5};
      log.record(f,gas,mask);
    }
  }
  return {f,log,move};
};
describe("portable player runs", () => {
  it("starts on input, ignores other impacts and scores net distance", () => {
    const {f,log,move} = setup();
    log.record(f,IDLE_INPUT);
    expect(log.hud(f).ready).toBe(false);
    move(200);
    expect(log.hud(f).best).toBe("");
    move(1,2);
    expect(log.hud(f).best).toBe("3.3 s");
    move(1,1);
    const lines = log.exportGeoJSON().features;
    expect(lines[0].properties.events.slice(-2)).toEqual(["finish","impact"]);
    expect(lines[0].geometry.coordinates).toHaveLength(lines[0].properties.ticks.length);
  });
  it("splits at transfers, never credits spectating and scores boats separately", () => {
    const {f,log,move} = setup();
    move(1);
    spectate(f,2); move(300);
    takeover(f,6); move(51);
    const lines = log.exportGeoJSON().features;
    expect(lines).toHaveLength(2);
    expect(lines[0].geometry.type).toBe("Point");
    expect(lines[1].properties.vehicle).toBe("boat");
    expect(lines[1].properties.events.at(-1)).toBe("finish");
  });
  it("doesn't award teleports and caps memory", () => {
    const {f,log,move} = setup();
    move(10); f.vehicles[0].state = {...f.vehicles[0].state,x:200};
    move(1);
    expect(log.hud(f).best).toBe("");
    move(12000);
    const data = log.exportGeoJSON();
    expect(data.trimmed).toBe(true);
    expect(data.features.flatMap(x => x.properties.ticks)).toHaveLength(900);
  });
});
