// Santa's round on Christmas Eve: a story we wrote, not map data. Nothing here is a layer, a record
// or a source. He follows midnight west around the Earth, so he reaches every place while it sleeps.
// Times are UTC, as hours and minutes after 00:00 UTC on 24 December ("30:00" is 06:00 UTC on the 25th).

export interface Stop {
  name: string;
  country: string;
  lon: number;
  lat: number;
  /** Minutes after 00:00 UTC on 24 December. */
  at: number;
  /** Only the test reads it: he lands around midnight there. */
  tz: string;
}

const RAW: ReadonlyArray<readonly [at: string, name: string, country: string, lon: number, lat: number, tz: string]> = [
  ["10:00", "Kiritimati", "Kiribati", -157.4, 1.87, "Pacific/Kiritimati"],
  ["10:46", "Apia", "Samoa", -171.76, -13.83, "Pacific/Apia"],
  ["11:00", "Nuku'alofa", "Tonga", -175.2, -21.14, "Pacific/Tongatapu"],
  ["11:14", "Auckland", "New Zealand", 174.76, -36.85, "Pacific/Auckland"],
  ["11:24", "Wellington", "New Zealand", 174.78, -41.29, "Pacific/Auckland"],
  ["11:32", "Christchurch", "New Zealand", 172.64, -43.53, "Pacific/Auckland"],
  ["11:54", "Suva", "Fiji", 178.44, -18.14, "Pacific/Fiji"],
  ["12:10", "Majuro", "Marshall Islands", 171.38, 7.09, "Pacific/Majuro"],
  ["12:32", "Petropavlovsk", "Russia", 158.65, 53.02, "Asia/Kamchatka"],
  ["12:56", "Honiara", "Solomon Islands", 159.95, -9.43, "Pacific/Guadalcanal"],
  ["13:10", "Sydney", "Australia", 151.21, -33.87, "Australia/Sydney"],
  ["13:20", "Hobart", "Australia", 147.33, -42.88, "Australia/Hobart"],
  ["13:28", "Melbourne", "Australia", 144.96, -37.81, "Australia/Melbourne"],
  ["13:40", "Adelaide", "Australia", 138.6, -34.93, "Australia/Adelaide"],
  ["13:54", "Brisbane", "Australia", 153.03, -27.47, "Australia/Brisbane"],
  ["14:08", "Port Moresby", "Papua New Guinea", 147.18, -9.44, "Pacific/Port_Moresby"],
  ["14:20", "Hagåtña", "Guam", 144.75, 13.47, "Pacific/Guam"],
  ["14:38", "Darwin", "Australia", 130.84, -12.46, "Australia/Darwin"],
  ["14:56", "Tokyo", "Japan", 139.69, 35.69, "Asia/Tokyo"],
  ["15:06", "Sapporo", "Japan", 141.35, 43.06, "Asia/Tokyo"],
  ["15:20", "Seoul", "South Korea", 126.98, 37.57, "Asia/Seoul"],
  ["15:46", "Beijing", "China", 116.4, 39.9, "Asia/Shanghai"],
  ["15:56", "Shanghai", "China", 121.47, 31.23, "Asia/Shanghai"],
  ["16:06", "Hong Kong", "China", 114.17, 22.32, "Asia/Hong_Kong"],
  ["16:16", "Manila", "Philippines", 120.98, 14.6, "Asia/Manila"],
  ["16:28", "Singapore", "Singapore", 103.82, 1.35, "Asia/Singapore"],
  ["16:44", "Perth", "Australia", 115.86, -31.95, "Australia/Perth"],
  ["17:00", "Jakarta", "Indonesia", 106.85, -6.21, "Asia/Jakarta"],
  ["17:12", "Bangkok", "Thailand", 100.5, 13.76, "Asia/Bangkok"],
  ["17:22", "Hanoi", "Vietnam", 105.85, 21.03, "Asia/Ho_Chi_Minh"],
  ["17:36", "Yangon", "Myanmar", 96.16, 16.84, "Asia/Yangon"],
  ["17:50", "Dhaka", "Bangladesh", 90.41, 23.81, "Asia/Dhaka"],
  ["18:00", "Thimphu", "Bhutan", 89.64, 27.47, "Asia/Thimphu"],
  ["18:12", "Kathmandu", "Nepal", 85.32, 27.71, "Asia/Kathmandu"],
  ["18:22", "Kolkata", "India", 88.36, 22.57, "Asia/Kolkata"],
  ["18:34", "Colombo", "Sri Lanka", 79.86, 6.93, "Asia/Colombo"],
  ["18:44", "Mumbai", "India", 72.88, 19.08, "Asia/Kolkata"],
  ["18:52", "New Delhi", "India", 77.21, 28.61, "Asia/Kolkata"],
  ["19:02", "Almaty", "Kazakhstan", 76.89, 43.24, "Asia/Almaty"],
  ["19:10", "Tashkent", "Uzbekistan", 69.24, 41.3, "Asia/Tashkent"],
  ["19:20", "Karachi", "Pakistan", 67.0, 24.86, "Asia/Karachi"],
  ["19:42", "Tbilisi", "Georgia", 44.79, 41.72, "Asia/Tbilisi"],
  ["19:56", "Dubai", "United Arab Emirates", 55.27, 25.2, "Asia/Dubai"],
  ["20:14", "Port Louis", "Mauritius", 57.5, -20.16, "Indian/Mauritius"],
  ["20:28", "Antananarivo", "Madagascar", 47.51, -18.88, "Indian/Antananarivo"],
  ["20:42", "Nairobi", "Kenya", 36.82, -1.29, "Africa/Nairobi"],
  ["20:52", "Addis Ababa", "Ethiopia", 38.75, 9.03, "Africa/Addis_Ababa"],
  ["21:04", "Riyadh", "Saudi Arabia", 46.68, 24.71, "Asia/Riyadh"],
  ["21:16", "Istanbul", "Türkiye", 28.98, 41.01, "Europe/Istanbul"],
  ["21:28", "Moscow", "Russia", 37.62, 55.76, "Europe/Moscow"],
  ["21:42", "Rovaniemi", "Finland", 25.73, 66.5, "Europe/Helsinki"],
  ["21:50", "Helsinki", "Finland", 24.94, 60.17, "Europe/Helsinki"],
  ["21:58", "Kyiv", "Ukraine", 30.52, 50.45, "Europe/Kiev"],
  ["22:06", "Athens", "Greece", 23.73, 37.98, "Europe/Athens"],
  ["22:14", "Cairo", "Egypt", 31.24, 30.04, "Africa/Cairo"],
  ["22:32", "Johannesburg", "South Africa", 28.05, -26.2, "Africa/Johannesburg"],
  ["22:42", "Cape Town", "South Africa", 18.42, -33.93, "Africa/Johannesburg"],
  ["22:56", "Kinshasa", "DR Congo", 15.31, -4.33, "Africa/Kinshasa"],
  ["23:06", "Lagos", "Nigeria", 3.38, 6.52, "Africa/Lagos"],
  ["23:16", "Algiers", "Algeria", 3.06, 36.75, "Africa/Algiers"],
  ["23:22", "Rome", "Italy", 12.5, 41.9, "Europe/Rome"],
  ["23:28", "Berlin", "Germany", 13.4, 52.52, "Europe/Berlin"],
  ["23:34", "Stockholm", "Sweden", 18.07, 59.33, "Europe/Stockholm"],
  ["23:42", "Amsterdam", "Netherlands", 4.9, 52.37, "Europe/Amsterdam"],
  ["23:47", "Paris", "France", 2.35, 48.86, "Europe/Paris"],
  ["23:53", "Madrid", "Spain", -3.7, 40.42, "Europe/Madrid"],
  ["23:59", "Lisbon", "Portugal", -9.14, 38.72, "Europe/Lisbon"],
  ["24:07", "London", "United Kingdom", -0.13, 51.51, "Europe/London"],
  ["24:13", "Dublin", "Ireland", -6.26, 53.35, "Europe/Dublin"],
  ["24:19", "Edinburgh", "United Kingdom", -3.19, 55.95, "Europe/London"],
  ["24:28", "Reykjavik", "Iceland", -21.94, 64.15, "Atlantic/Reykjavik"],
  ["24:44", "Dakar", "Senegal", -17.45, 14.72, "Africa/Dakar"],
  ["24:54", "Praia", "Cabo Verde", -23.51, 14.93, "Atlantic/Cape_Verde"],
  ["25:08", "Ponta Delgada", "Portugal", -25.67, 37.74, "Atlantic/Azores"],
  ["25:34", "Nuuk", "Greenland", -51.72, 64.18, "America/Nuuk"],
  ["26:02", "Fernando de Noronha", "Brazil", -32.42, -3.85, "America/Noronha"],
  ["26:20", "Recife", "Brazil", -34.88, -8.05, "America/Recife"],
  ["26:30", "Salvador", "Brazil", -38.5, -12.97, "America/Bahia"],
  ["26:40", "Rio de Janeiro", "Brazil", -43.17, -22.91, "America/Sao_Paulo"],
  ["26:48", "São Paulo", "Brazil", -46.63, -23.55, "America/Sao_Paulo"],
  ["26:58", "Montevideo", "Uruguay", -56.16, -34.9, "America/Montevideo"],
  ["27:05", "Buenos Aires", "Argentina", -58.38, -34.6, "America/Argentina/Buenos_Aires"],
  ["27:16", "Ushuaia", "Argentina", -68.3, -54.8, "America/Argentina/Ushuaia"],
  ["27:28", "Santiago", "Chile", -70.67, -33.45, "America/Santiago"],
  ["27:42", "Cayenne", "French Guiana", -52.33, 4.92, "America/Cayenne"],
  ["27:56", "St. John's", "Canada", -52.71, 47.56, "America/St_Johns"],
  ["28:03", "Halifax", "Canada", -63.57, 44.65, "America/Halifax"],
  ["28:14", "San Juan", "Puerto Rico", -66.11, 18.47, "America/Puerto_Rico"],
  ["28:20", "Bridgetown", "Barbados", -59.62, 13.1, "America/Barbados"],
  ["28:27", "Caracas", "Venezuela", -66.9, 10.48, "America/Caracas"],
  ["28:35", "Manaus", "Brazil", -60.02, -3.12, "America/Manaus"],
  ["28:43", "La Paz", "Bolivia", -68.15, -16.5, "America/La_Paz"],
  ["28:50", "Lima", "Peru", -77.04, -12.05, "America/Lima"],
  ["28:56", "Quito", "Ecuador", -78.47, -0.18, "America/Guayaquil"],
  ["29:01", "Bogotá", "Colombia", -74.07, 4.71, "America/Bogota"],
  ["29:07", "Kingston", "Jamaica", -76.79, 18.0, "America/Jamaica"],
  ["29:12", "Havana", "Cuba", -82.37, 23.11, "America/Havana"],
  ["29:16", "Miami", "Florida", -80.19, 25.76, "America/New_York"],
  ["29:20", "Atlanta", "Georgia, USA", -84.39, 33.75, "America/New_York"],
  ["29:24", "Washington", "D.C.", -77.04, 38.91, "America/New_York"],
  ["29:28", "New York", "New York", -74.01, 40.71, "America/New_York"],
  ["29:32", "Montréal", "Canada", -73.57, 45.5, "America/Toronto"],
  ["29:36", "Toronto", "Canada", -79.38, 43.65, "America/Toronto"],
  ["29:41", "Winnipeg", "Canada", -97.14, 49.9, "America/Winnipeg"],
  ["29:46", "Chicago", "Illinois", -87.63, 41.88, "America/Chicago"],
  ["29:51", "New Orleans", "Louisiana", -90.07, 29.95, "America/Chicago"],
  ["29:55", "Houston", "Texas", -95.37, 29.76, "America/Chicago"],
  ["30:00", "Austin", "Texas", -97.74, 30.27, "America/Chicago"],
  ["30:05", "Dallas", "Texas", -96.8, 32.78, "America/Chicago"],
  ["30:11", "Kansas City", "Missouri", -94.58, 39.1, "America/Chicago"],
  ["30:17", "Minneapolis", "Minnesota", -93.27, 44.98, "America/Chicago"],
  ["30:27", "Calgary", "Canada", -114.07, 51.05, "America/Edmonton"],
  ["30:39", "Mexico City", "Mexico", -99.13, 19.43, "America/Mexico_City"],
  ["30:45", "Guatemala City", "Guatemala", -90.51, 14.63, "America/Guatemala"],
  ["30:51", "San José", "Costa Rica", -84.09, 9.93, "America/Costa_Rica"],
  ["31:06", "Phoenix", "Arizona", -112.07, 33.45, "America/Phoenix"],
  ["31:12", "Santa Fe", "New Mexico", -105.94, 35.69, "America/Denver"],
  ["31:18", "Denver", "Colorado", -104.99, 39.74, "America/Denver"],
  ["31:24", "Salt Lake City", "Utah", -111.89, 40.76, "America/Denver"],
  ["31:42", "Vancouver", "Canada", -123.12, 49.28, "America/Vancouver"],
  ["31:50", "Seattle", "Washington", -122.33, 47.61, "America/Los_Angeles"],
  ["32:02", "San Francisco", "California", -122.42, 37.77, "America/Los_Angeles"],
  ["32:09", "Los Angeles", "California", -118.24, 34.05, "America/Los_Angeles"],
  ["32:16", "Las Vegas", "Nevada", -115.14, 36.17, "America/Los_Angeles"],
  ["32:42", "Juneau", "Alaska", -134.42, 58.3, "America/Juneau"],
  ["32:54", "Anchorage", "Alaska", -149.9, 61.22, "America/Anchorage"],
  ["33:02", "North Pole", "the town in Alaska", -147.35, 64.75, "America/Anchorage"],
  ["33:14", "Nome", "Alaska", -165.41, 64.5, "America/Nome"],
  ["33:58", "Honolulu", "Hawaii", -157.86, 21.31, "Pacific/Honolulu"],
  ["34:06", "Hilo", "Hawaii", -155.09, 19.72, "Pacific/Honolulu"],
  ["34:24", "Papeete", "Tahiti", -149.57, -17.53, "Pacific/Tahiti"],
  ["34:38", "Rarotonga", "Cook Islands", -159.78, -21.23, "Pacific/Rarotonga"],
  ["35:02", "Pago Pago", "American Samoa", -170.7, -14.28, "Pacific/Pago_Pago"],
];

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

export const STOPS: readonly Stop[] = RAW.map(([at, name, country, lon, lat, tz]) => ({ at: minutes(at), name, country, lon, lat, tz }));

/** Home, a little off the pole itself so that north stays up on the globe. */
export const NORTH_POLE = { lon: -100, lat: 86 } as const;
const TAKE_OFF = minutes("09:30");
const HOME = minutes("35:45");
/** The door is open from 24 December 00:00 UTC (the evening of the 23rd in America) to 26 December 12:00 UTC. */
const DOOR_SHUTS = 60 * 60;
const MIN = 60_000;
/** The story's number, not a count of anything. */
const PRESENTS = 2_000_000_000;

/** 00:00 UTC on 24 December of the round that `now` belongs to: this one until its door shuts, then the next. */
export function eve(now: number): number {
  const year = new Date(now).getUTCFullYear();
  const start = Date.UTC(year, 11, 24);
  return now < start + DOOR_SHUTS * MIN ? start : Date.UTC(year + 1, 11, 24);
}

export function inSeason(now: number): boolean {
  return now >= eve(now);
}

export const landsAt = (stop: Stop, now: number) => eve(now) + stop.at * MIN;

export interface Santa {
  phase: "before" | "stop" | "fly" | "home";
  lon: number;
  lat: number;
  /** How many stops he has reached. */
  visited: number;
  /** Where he is, or was last. */
  last: Stop | null;
  next: Stop | null;
  /** When the next thing happens: take-off, or the next landing. Null once he is home. */
  nextAt: number | null;
  facesWest: boolean;
  presents: number;
}

export function santaAt(now: number): Santa {
  const start = eve(now);
  const t = (now - start) / MIN;
  const presents = Math.floor(PRESENTS * Math.min(1, Math.max(0, (t - STOPS[0].at) / (HOME - STOPS[0].at))));
  if (t < TAKE_OFF) return { phase: "before", ...NORTH_POLE, visited: 0, last: null, next: STOPS[0], nextAt: start + TAKE_OFF * MIN, facesWest: true, presents };
  if (t >= HOME) return { phase: "home", ...NORTH_POLE, visited: STOPS.length, last: STOPS[STOPS.length - 1], next: null, nextAt: null, facesWest: true, presents };
  const visited = STOPS.filter((s) => s.at <= t).length;
  const last = STOPS[visited - 1] ?? null;
  const next = STOPS[visited] ?? null;
  const from = last ?? NORTH_POLE;
  const to = next ?? NORTH_POLE;
  const leaves = last?.at ?? TAKE_OFF;
  const lands = next?.at ?? HOME;
  // A third of the time on the roofs, five minutes at most; the rest in the air, gently off and gently down.
  const rest = last ? Math.min(5, (lands - leaves) / 3) : 0;
  const f = Math.max(0, (t - leaves - rest) / (lands - leaves - rest));
  const [lon, lat] = along(from, to, f * f * (3 - 2 * f));
  return {
    phase: last && t < leaves + rest ? "stop" : "fly",
    lon, lat, visited, last, next, presents,
    nextAt: start + lands * MIN,
    facesWest: turn(from.lon, to.lon) <= 0,
  };
}

/** Degrees from one longitude to another, the short way round; west is negative. */
function turn(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/** The point a fraction of the way along the great circle. */
export function along(a: { lon: number; lat: number }, b: { lon: number; lat: number }, f: number): [lon: number, lat: number] {
  const rad = Math.PI / 180;
  const unit = (p: { lon: number; lat: number }) => [
    Math.cos(p.lat * rad) * Math.cos(p.lon * rad),
    Math.cos(p.lat * rad) * Math.sin(p.lon * rad),
    Math.sin(p.lat * rad),
  ];
  const [u, v] = [unit(a), unit(b)];
  const angle = Math.acos(Math.min(1, Math.max(-1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2])));
  if (angle < 1e-9) return [b.lon, b.lat];
  const [p, q] = [Math.sin((1 - f) * angle) / Math.sin(angle), Math.sin(f * angle) / Math.sin(angle)];
  const [x, y, z] = [0, 1, 2].map((i) => p * u[i] + q * v[i]);
  return [Math.atan2(y, x) / rad, Math.atan2(z, Math.hypot(x, y)) / rad];
}

/** Midnight into Christmas Day on this device's own clock. No location is asked for. */
export function yourMidnight(now: number): number {
  return new Date(new Date(eve(now)).getUTCFullYear(), 11, 25).getTime();
}

/** "6 h 12 min", or "3:41" within the hour. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s >= 86_400) return `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h`;
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
