// The 400 m squares of /api/world/block: UTM arithmetic, the strict reading of a request, and the
// list of squares a traveller needs next. Pure: no network, no server imports, so a page may use it.

/** Side of a square in metres. Squares sit at whole multiples of it in their UTM zone. */
export const BLOCK_M = 400;
/** Squares along one side of a group: the public services are asked by group, never by square. */
export const GROUP = 2;
/** Degrees a square's middle may lie past the edge of its zone, so that a walk can cross it in one frame. */
const OVER_EDGE_DEG = 0.5;
const MIN_LAT = -80;
const MAX_LAT = 84;

/** Side of a square of the skyline, and how many of them are asked for at once along one side. */
export const FAR_M = 2_000;
export const FAR_GROUP = 2;

export interface FarId { epsg: number; fx: number; fy: number }
export interface FarGroupId { epsg: number; gx: number; gy: number }
export interface BlockId { epsg: number; bx: number; by: number }
export interface GroupId { epsg: number; gx: number; gy: number }
export type Box = [west: number, south: number, east: number, north: number];
export type Stage = "block" | "first" | "fine";

// Krueger's series to the third order in n: better than a millimetre anywhere inside a zone.
const F = 1 / 298.257223563;
const N1 = F / (2 - F);
const N2 = N1 * N1;
const N3 = N2 * N1;
const E1 = Math.sqrt(F * (2 - F));
const SCALE = 0.9996 * (6378137 / (1 + N1)) * (1 + N2 / 4 + (N2 * N2) / 64);
const ALPHA = [N1 / 2 - (2 * N2) / 3 + (5 * N3) / 16, (13 * N2) / 48 - (3 * N3) / 5, (61 * N3) / 240];
const BETA = [N1 / 2 - (2 * N2) / 3 + (37 * N3) / 96, N2 / 48 + N3 / 15, (17 * N3) / 480];
const RAD = Math.PI / 180;

const middleLon = (epsg: number) => (epsg % 100) * 6 - 183;
const falseNorthing = (epsg: number) => (epsg >= 32700 ? 10_000_000 : 0);
/** Degrees from -180 up to 180. */
export const turn = (deg: number) => deg - 360 * Math.floor((deg + 180) / 360);

export function utmZone(lon: number, lat: number): number {
  return (lat < 0 ? 32700 : 32600) + Math.floor((turn(lon) + 180) / 6) + 1;
}

/** WGS84 degrees to [easting, northing] in a zone. */
export function toUtm(lon: number, lat: number, epsg: number): [number, number] {
  const l = turn(lon - middleLon(epsg)) * RAD;
  const s = Math.sin(lat * RAD);
  const t = Math.sinh(Math.atanh(s) - E1 * Math.atanh(E1 * s));
  const x = Math.atan2(t, Math.cos(l));
  const y = Math.atanh(Math.sin(l) / Math.hypot(1, t));
  let nx = x;
  let ny = y;
  ALPHA.forEach((a, i) => {
    const k = 2 * (i + 1);
    nx += a * Math.sin(k * x) * Math.cosh(k * y);
    ny += a * Math.cos(k * x) * Math.sinh(k * y);
  });
  return [500_000 + SCALE * ny, falseNorthing(epsg) + SCALE * nx];
}

/** [easting, northing] in a zone to WGS84 [longitude, latitude]. */
export function fromUtm(easting: number, northing: number, epsg: number): [number, number] {
  const x = (northing - falseNorthing(epsg)) / SCALE;
  const y = (easting - 500_000) / SCALE;
  let nx = x;
  let ny = y;
  BETA.forEach((b, i) => {
    const k = 2 * (i + 1);
    nx -= b * Math.sin(k * x) * Math.cosh(k * y);
    ny -= b * Math.cos(k * x) * Math.sinh(k * y);
  });
  const chi = Math.asin(Math.sin(nx) / Math.cosh(ny));
  // Newton's method on the conformal latitude; two rounds reach the last digit, the third is free.
  const want = Math.tan(chi);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const s = Math.sinh(E1 * Math.atanh((E1 * t) / Math.hypot(1, t)));
    const g = t * Math.hypot(1, s) - s * Math.hypot(1, t);
    t += ((want - g) / Math.hypot(1, g)) * ((1 + (1 - E1 * E1) * t * t) / ((1 - E1 * E1) * Math.hypot(1, t)));
  }
  return [turn(middleLon(epsg) + Math.atan2(Math.sinh(ny), Math.cos(nx)) / RAD), Math.atan(t) / RAD];
}

/** The box in degrees around a square of metres, a hair larger. West is above east when it crosses 180 degrees. */
export function boxAround(epsg: number, x0: number, y0: number, size: number): Box {
  const [mid] = fromUtm(x0 + size / 2, y0 + size / 2, epsg);
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const u of [0, 0.5, 1]) {
    for (const v of [0, 0.5, 1]) {
      const [lon, lat] = fromUtm(x0 + u * size, y0 + v * size, epsg);
      const d = turn(lon - mid);
      w = Math.min(w, d);
      e = Math.max(e, d);
      s = Math.min(s, lat);
      n = Math.max(n, lat);
    }
  }
  const down = (v: number) => Math.floor(v * 1e6) / 1e6;
  const up = (v: number) => Math.ceil(v * 1e6) / 1e6;
  return [turn(down(mid + w)), down(s), turn(up(mid + e)), up(n)];
}

export const blockBox = (b: BlockId): Box => boxAround(b.epsg, b.bx * BLOCK_M, b.by * BLOCK_M, BLOCK_M);
export const groupOf = (b: BlockId): GroupId => ({ epsg: b.epsg, gx: Math.floor(b.bx / GROUP), gy: Math.floor(b.by / GROUP) });

export const farBox = (f: FarId): Box => boxAround(f.epsg, f.fx * FAR_M, f.fy * FAR_M, FAR_M);
export const farGroupOf = (f: FarId): FarGroupId => ({ epsg: f.epsg, gx: Math.floor(f.fx / FAR_GROUP), gy: Math.floor(f.fy / FAR_GROUP) });

const onGrid = ({ epsg, bx, by }: BlockId) => inZone(epsg, (bx + 0.5) * BLOCK_M, (by + 0.5) * BLOCK_M);
/** Whether a square's middle lies in its zone, or at most half a degree past the edge. */
function inZone(epsg: number, x: number, y: number): boolean {
  // Past these the series means nothing; they are wider than any zone.
  if (x < 0 || x > 1_000_000 || Math.abs(y - falseNorthing(epsg)) > 9_400_000) return false;
  const [lon, lat] = fromUtm(x, y, epsg);
  if (Math.abs(turn(lon - middleLon(epsg))) > 3 + OVER_EDGE_DEG) return false;
  return epsg < 32700 ? lat >= -OVER_EDGE_DEG && lat <= MAX_LAT : lat <= OVER_EDGE_DEG && lat >= MIN_LAT;
}

const DIRECTIONS = { N: [0, 1], NE: [1, 1], E: [1, 0], SE: [1, -1], S: [0, -1], SW: [-1, -1], W: [-1, 0], NW: [-1, 1], here: [0, 0] } as const;
export type Near = keyof typeof DIRECTIONS;
export const MAX_AHEAD = 6;
const DEFAULT_AHEAD = 2;

export type BlockRequest =
  | { kind: "block"; block: BlockId; stage: Stage }
  | { kind: "far"; far: FarId }
  | { kind: "near"; block: BlockId; near: Near; ahead: number };

export const BLOCK_HELP = "Ask for one square of the grid: epsg=32614&bx=1552&by=8372, optionally with stage=first or stage=fine; or for a list with near=N|NE|E|SE|S|SW|W|NW|here and ahead=1..6; or for the skyline of 2 km with epsg=32614&fx=310&fy=1674.";

/** One spelling per number, so that one square has one address in the CDN. */
const whole = (v: string | undefined) => (v !== undefined && /^(?:0|-?[1-9]\d{0,5})$/.test(v) ? Number(v) : null);

/** The one query of a request: the CDN keeps by address, so every other order or spelling is sent to this one. */
export function blockQuery(r: BlockRequest): string {
  if (r.kind === "far") return `epsg=${r.far.epsg}&fx=${r.far.fx}&fy=${r.far.fy}`;
  const at = `epsg=${r.block.epsg}&bx=${r.block.bx}&by=${r.block.by}`;
  if (r.kind === "near") return `near=${r.near}&${at}${r.ahead === DEFAULT_AHEAD ? "" : `&ahead=${r.ahead}`}`;
  return r.stage === "block" ? at : `${at}&stage=${r.stage}`;
}

export function parseBlockRequest(q: URLSearchParams): BlockRequest | { error: string } {
  const no = (what: string) => ({ error: `${what}. ${BLOCK_HELP}` });
  const near = q.has("near");
  const far = !near && !q.has("bx") && (q.has("fx") || q.has("fy"));
  const known = far ? ["epsg", "fx", "fy"] : near ? ["epsg", "bx", "by", "near", "ahead"] : ["epsg", "bx", "by", "stage"];
  const got = new Map<string, string>();
  for (const [k, v] of q) {
    const name = k.replace(/[^\w-]/g, "").slice(0, 20);
    if (!known.includes(k)) return no(`The parameter ${name} is not used here`);
    if (got.has(k)) return no(`The parameter ${name} is given twice`);
    got.set(k, v);
  }
  const epsg = whole(got.get("epsg"));
  if (epsg === null || !((epsg >= 32601 && epsg <= 32660) || (epsg >= 32701 && epsg <= 32760))) return no("epsg must be a WGS84 UTM zone, 32601 to 32660 or 32701 to 32760");
  if (far) {
    const fx = whole(got.get("fx"));
    const fy = whole(got.get("fy"));
    if (fx === null) return no("fx must be a whole number in its plain spelling");
    if (fy === null) return no("fy must be a whole number in its plain spelling");
    return inZone(epsg, (fx + 0.5) * FAR_M, (fy + 0.5) * FAR_M) ? { kind: "far", far: { epsg, fx, fy } } : no(`fx=${fx}, fy=${fy} lies outside zone ${epsg}`);
  }
  const bx = whole(got.get("bx"));
  const by = whole(got.get("by"));
  if (bx === null) return no("bx must be a whole number in its plain spelling");
  if (by === null) return no("by must be a whole number in its plain spelling");
  const block = { epsg, bx, by };
  if (!onGrid(block)) return no(`bx=${bx}, by=${by} lies outside zone ${epsg}`);
  if (near) {
    const d = got.get("near")!;
    if (!Object.hasOwn(DIRECTIONS, d)) return no("near must be a grid direction or here");
    const ahead = got.has("ahead") ? whole(got.get("ahead")) : DEFAULT_AHEAD;
    if (ahead === null || ahead < 1 || ahead > MAX_AHEAD) return no(`ahead must be 1 to ${MAX_AHEAD}`);
    return { kind: "near", block, near: d as Near, ahead };
  }
  const stage = got.get("stage");
  if (stage !== undefined && stage !== "first" && stage !== "fine") return no("stage must be first or fine, or left out");
  return { kind: "block", block, stage: stage ?? "block" };
}

export interface NearBlock extends BlockId { ring: number }

/**
 * The squares to ask for next, most urgent first: far along the way, one to three to each side, one behind.
 * One square of every group that is not yet warm comes before the rest of the groups.
 */
export function nearBlocks(at: BlockId, near: Near, ahead: number): NearBlock[] {
  const [dx, dy] = DIRECTIONS[near];
  const len = Math.hypot(dx, dy) || 1;
  const reach = Math.max(1, ahead);
  const found: (NearBlock & { cost: number })[] = [];
  for (let j = -reach; j <= reach; j++) {
    for (let i = -reach; i <= reach; i++) {
      const ring = Math.max(Math.abs(i), Math.abs(j));
      if (!ring) continue;
      const along = (i * dx + j * dy) / len;
      const aside = Math.abs(i * dy - j * dx) / len;
      if (near !== "here" && ring > 1 && (along < 0 || aside > Math.max(1, along / 2))) continue;
      const b = { epsg: at.epsg, bx: at.bx + i, by: at.by + j };
      if (!onGrid(b)) continue;
      found.push({ ...b, ring, cost: Math.hypot(i, j) - (near === "here" ? 0 : 0.6 * along) });
    }
  }
  found.sort((a, b) => a.cost - b.cost || a.bx - b.bx || a.by - b.by);
  const name = (b: BlockId) => { const g = groupOf(b); return `${g.gx},${g.gy}`; };
  const warm = new Set([name(at)]);
  const first: NearBlock[] = [];
  const rest: NearBlock[] = [];
  for (const { epsg, bx, by, ring } of found) {
    const b = { epsg, bx, by, ring };
    if (warm.has(name(b))) rest.push(b);
    else {
      warm.add(name(b));
      first.push(b);
    }
  }
  return [...first, ...rest];
}
