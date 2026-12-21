// Historical AIS, isolated from player physics and route recording.
// menhao / ais-hudson-river (MIT per dataset metadata), retrieved 2026-12-21 UTC.
// https://huggingface.co/datasets/menhao/ais-hudson-river/viewer/default/train?p=1
// Pages 1–3. Attribution and source URLs in /practice/hudson-passage.txt.
// UTC start 2026-04-17T11:01:08.950069Z. WGS84. No vessel identifiers.
// Seconds from start, longitude, latitude, speed over ground (knots), course (°).
import { lonLatToEnu, type MidtownScene } from "./traffic";

type Observation = readonly [number, number, number, number, number];
export const PASSAGE_OBSERVATIONS: readonly Observation[] = [
  [0.000000, -74.003393, 40.771785, 24.4, 162.3],
  [1.709524, -74.003318, 40.771578, 22.7, 165.7],
  [3.838479, -74.003267, 40.771380, 21.5, 169.7],
  [6.059856, -74.003232, 40.771190, 20.6, 173.1],
  [7.763909, -74.003215, 40.771003, 19.9, 176.9],
  [11.774726, -74.003217, 40.770642, 19.2, 182.2],
  [14.081072, -74.003230, 40.770470, 18.3, 184.1],
  [15.870527, -74.003248, 40.770318, 15.7, 185.8],
  [19.796701, -74.003280, 40.770075, 11.8, 185.7],
  [21.761179, -74.003290, 40.769973, 10.8, 184.7],
  [23.724759, -74.003300, 40.769875, 10.5, 183.7],
  [25.772656, -74.003312, 40.769777, 10.7, 185.3],
  [28.074612, -74.003322, 40.769677, 11.0, 184.1],
  [29.783420, -74.003333, 40.769573, 11.1, 185.0],
  [31.913660, -74.003342, 40.769470, 11.0, 184.6],
  [33.965903, -74.003352, 40.769370, 10.7, 184.0],
  [36.010838, -74.003362, 40.769273, 10.4, 185.3],
  [37.975090, -74.003373, 40.769177, 10.2, 185.6],
  [40.020456, -74.003385, 40.769082, 10.3, 185.4],
  [42.070781, -74.003398, 40.768985, 10.5, 186.4],
  [43.945584, -74.003412, 40.768887, 10.6, 186.7],
  [52.052369, -74.003480, 40.768500, 10.2, 188.1],
  [58.028306, -74.003533, 40.768217, 10.4, 188.4],
  [59.990482, -74.003552, 40.768120, 10.5, 187.7],
  [61.699620, -74.003570, 40.768023, 10.6, 187.9],
  [63.828724, -74.003585, 40.767927, 10.4, 187.1],
  [66.050120, -74.003602, 40.767832, 10.2, 187.4],
  [69.891903, -74.003647, 40.767647, 10.3, 191.7],
  [71.765052, -74.003675, 40.767553, 10.3, 193.0],
  [74.071602, -74.003707, 40.767460, 10.4, 195.3],
  [75.860929, -74.003740, 40.767363, 10.9, 194.9],
  [77.913027, -74.003778, 40.767262, 11.4, 195.2],
  [79.786921, -74.003817, 40.767157, 12.0, 196.6],
  [81.753646, -74.003858, 40.767047, 12.4, 195.8],
  [83.796115, -74.003900, 40.766933, 12.6, 196.4],
  [85.762401, -74.003943, 40.766822, 12.7, 196.7],
  [88.064429, -74.003988, 40.766708, 12.7, 197.2],
  [89.773006, -74.004035, 40.766595, 12.9, 197.8],
];

// Conditional means of the two adjacent space-time Gaussians, with
// Cov(position,t) = velocity * sigmaT², sigmaT = local sample interval.
// A quadratic taper at one interval makes the blend hit each observation
// with its reported velocity, even when sample spacing is irregular.
function weight(offset: number) {
  return (1 - offset) ** 2 * Math.exp(-0.5 * offset ** 2);
}

export function createPassage(
  origin: MidtownScene["origin"],
  samples: readonly Observation[] = PASSAGE_OBSERVATIONS,
) {
  if (samples.length < 2 || samples[0][0] !== 0 ||
      samples.some((row, i) => !row.every(Number.isFinite) || (i > 0 && row[0] <= samples[i - 1][0]))) {
    throw new RangeError("Invalid AIS sample sequence");
  }
  const points = samples.map(([t, lon, lat, knots, course]) => {
    const heading = course * Math.PI / 180, speed = knots * 1852 / 3600;
    return { ...lonLatToEnu(origin, lon, lat), t, heading, speed,
      vx: Math.sin(heading) * speed, vz: -Math.cos(heading) * speed };
  });
  const path = points.map(({ x, z }) => ({ x, z }));
  const duration = points[points.length - 1].t;

  // Input is elapsed simulation time. A dark interval hides the reset
  // without inventing a northbound return leg or interpolating over land.
  function at(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    const t = seconds % (duration + 2);
    if (t > duration) return null;
    let i = 1;
    while (points[i].t < t) i++;
    const a = points[i - 1], b = points[i];
    const u = (t - a.t) / (b.t - a.t);
    const wa = weight(u), wb = weight(1 - u);
    const fade = Math.min(1, t / 2, (duration - t) / 2);
    // Course stays between 162° and 198° throughout this excerpt.
    return {
      x: (wa * (a.x + a.vx * (t - a.t)) + wb * (b.x + b.vx * (t - b.t))) / (wa + wb),
      z: (wa * (a.z + a.vz * (t - a.t)) + wb * (b.z + b.vz * (t - b.t))) / (wa + wb),
      heading: a.heading + (b.heading - a.heading) * u,
      speed: a.speed + (b.speed - a.speed) * u,
      alpha: fade * fade * (3 - 2 * fade),
    };
  }
  return { at, path, duration };
}
