// No DOM or persistence. Positions use the simulation's local x-east, z-south coordinates.
import { enuToLonLat, type DriveInput, type DriveState } from "./drive";
import type { Fleet } from "./pilots";

type Pose = Pick<DriveState, "x" | "z" | "speed" | "heading">;
type Sample = Pose & {
  tick: number; pilot: string; boat: boolean; segment: number; event: string;
  gas: number; brake: number; turn: number; drift: boolean;
};
const r = (v: number) => Math.round(v * 1000) / 1000;
const gap = (a: Pose, b: Pose) => Math.hypot(a.x - b.x, a.z - b.z);
export function createRunLog(lon: number, lat: number, nyc: boolean, waterfrontSeed?: number) {
  let samples: Sample[] = [];
  let segment = 0, owner = -1, meters = 0, startTick = 0, chain = 0;
  let start: Pose | null = null, previous: Pose | null = null;
  let message = "", until = 0, trimmed = false;
  const best = new Map<number, number>();

  function split() {
    owner = -1; previous = start = null; meters = chain = until = 0;
  }

  function record(f: Fleet, input: DriveInput, mask = 0) {
    if (f.spectate !== f.controlled) { split(); return; }
    const v = f.vehicles[f.controlled], s = v.state;
    const boat = nyc && v.id >= 6;
    if (owner !== v.id || (previous && gap(s, previous) > 5)) split();
    const tick = f.tick;
    let event = "";
    if (!start) {
      if (!input.gas && !input.brake) return;
      owner = v.id; start = s; startTick = tick; segment++; event = "start";
    }
    previous = s;
    meters = gap(start, s);
    if (mask & (1 << owner)) {
      chain = 0; event = "impact"; message = "Contact · try again";
    } else if (meters >= (boat ? 25 : 100)) {
      chain++; event = "finish";
      const seconds = (tick - startTick) / 60;
      best.set(owner, Math.min(seconds, best.get(owner) ?? Infinity));
      message = "✓ " + seconds.toFixed(1) + " s · streak " + chain;
    }
    if (event === "impact" || event === "finish") {
      until = tick + 135; start = s; meters = 0; startTick = tick;
    }
    if (!event && tick % 12 !== 0) return;
    samples.push({ tick, pilot:v.name, boat, segment, event, x:s.x, z:s.z,
      speed:s.speed, heading:s.heading, gas:input.gas, turn:input.turn,
      brake:input.brake, drift:input.handbrake });
    if (samples.length > 900) { samples = samples.slice(-900); trimmed = true; }
  }

  function hud(f: Fleet) {
    const target = nyc && f.controlled >= 6 ? 25 : 100;
    const pb = best.get(f.controlled);
    const watching = f.spectate !== f.controlled;
    return {
      title: watching ? "Spectating" : (nyc ? "Clean " : "Sprint ") + target + " m",
      detail: watching ? f.vehicles[f.spectate].name : f.tick < until ? message :
        !start ? "Accelerate to start" :
        Math.floor(meters) + " m · " + ((f.tick-startTick)/60).toFixed(1) + " s",
      best: !watching && pb ? pb.toFixed(1) + " s" : "",
      progress: watching ? 0 : Math.min(1, meters / target),
      ready: samples.length > 0,
    };
  }

  function exportGeoJSON() {
    const chunks: Sample[][] = [];
    for (const s of samples) {
      if (!chunks.length || chunks[chunks.length-1][0].segment !== s.segment) chunks.push([]);
      chunks[chunks.length-1].push(s);
    }
    return { type:"FeatureCollection", schema:"arxiviq.run.v1", tickHz:60, trimmed,
      // Keep the v1 base scene and distinguish Hudson from general NYC
      // without guessing from overlapping coordinates or the active camera.
      scene:nyc ? "midtown" : "free", simulated:true,
      ...(nyc && waterfrontSeed !== undefined ? {district:"hudson-v1", scenarioSeed:waterfrontSeed} : {}),
      attribution:nyc ? "© OpenStreetMap contributors, ODbL · https://www.openstreetmap.org/copyright" : undefined,
      features:chunks.map(rows => {
        const coords = rows.map(s => {
          const [lng, latitude] = enuToLonLat(lon,lat,s.x,s.z);
          return [((lng + 180) % 360 + 360) % 360 - 180, Math.max(-90,Math.min(90,latitude))];
        });
        return { type:"Feature", geometry:rows.length === 1 ?
          {type:"Point",coordinates:coords[0]} : {type:"LineString",coordinates:coords},
          properties:{ pilot:rows[0].pilot, vehicle:rows[0].boat ? "boat":"car",
            ticks:rows.map(s=>s.tick), speedMps:rows.map(s=>r(s.speed)),
            headingDeg:rows.map(s=>r((s.heading*180/Math.PI%360+360)%360)%360),
            events:rows.map(s=>s.event), gas:rows.map(s=>r(s.gas)), brake:rows.map(s=>r(s.brake)),
            turn:rows.map(s=>r(s.turn)), handbrake:rows.map(s=>s.drift) } };
      }) };
  }
  return { record, split, hud, exportGeoJSON,
    trail:() => owner < 0 ? [] : samples.slice(-100).filter(s=>s.segment===segment) };
}
