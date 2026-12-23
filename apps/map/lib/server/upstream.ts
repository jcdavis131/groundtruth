// Helpers for talking to upstream public APIs from route handlers.
import { NextResponse } from "next/server";
import { USER_AGENT } from "./ua";

// Defined in ./ua (no next/* import) so plain-Node runners can share it.
export { USER_AGENT };

export class UpstreamError extends Error {
  constructor(
    public readonly upstream: string,
    public readonly status: number,
    message: string,
    /** How long the publisher asked callers to stay away (its Retry-After header), when it said so in a form that could be read. */
    public readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

/**
 * The longest a publisher's Retry-After is allowed to hold a gate shut. A
 * publisher can ask for any wait, and a wrong or hostile value must not close a
 * source for a day; past this the gate opens and asks once more.
 */
export const RETRY_AFTER_CAP_MS = 15 * 60_000;

/**
 * A Retry-After header as milliseconds from `now`: whole seconds, or an HTTP
 * date. Absent, unreadable or already past gives undefined, so the caller keeps
 * its own wait.
 */
export function retryAfterMs(res: Response, now = Date.now()): number | undefined {
  let raw: unknown;
  try {
    raw = res.headers?.get?.("retry-after");
  } catch {
    // headers that cannot be read must not replace the refusal the caller is about to get
    return undefined;
  }
  if (typeof raw !== "string") return undefined;
  const v = raw.trim();
  if (/^\d{1,9}$/.test(v)) return Number(v) > 0 ? Number(v) * 1000 : undefined;
  // Only a value that reads as a date is given to Date.parse, which would otherwise take "5.5" or "-3" as a year.
  if (!/^[A-Za-z]{3},? /.test(v)) return undefined;
  const at = Date.parse(v);
  return Number.isFinite(at) && at > now ? at - now : undefined;
}

/** Headers a publisher uses to say what its limit is and when to come back. */
const REFUSAL_HEADERS = ["retry-after", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "ratelimit-limit", "ratelimit-remaining", "ratelimit-reset"];

const MINUTE_MS = 60_000;
/** The count covers this minute and the 59 before it. */
const WINDOW_MINUTES = 60;
/** More hosts than this app talks to; past it the oldest host's count is dropped. */
const MAX_HOSTS = 256;
const bootedAt = Date.now();
/**
 * Calls this process started in the last hour, per publisher host, as one
 * number per minute: at most WINDOW_MINUTES numbers a host and MAX_HOSTS hosts,
 * whatever the call rate. By host and not by upstream name: several names can
 * talk to one host, and a publisher counts what reaches it. A call is counted
 * when it starts, so one that never left (a refused connection, a timeout) is
 * counted too.
 */
const sent = new Map<string, Map<number, number>>();

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "unparsed-url";
  }
}

function noteSent(host: string, now: number): void {
  const minute = Math.floor(now / MINUTE_MS);
  let m = sent.get(host);
  if (!m) {
    if (sent.size >= MAX_HOSTS) sent.delete(sent.keys().next().value as string);
    sent.set(host, (m = new Map()));
  }
  m.set(minute, (m.get(minute) ?? 0) + 1);
  if (m.size > WINDOW_MINUTES) for (const k of m.keys()) if (k <= minute - WINDOW_MINUTES) m.delete(k);
}

/** How many per-minute numbers are held for a host: the test that the count's memory is bounded reads this. */
export function sentMinutesHeld(host: string): number {
  return sent.get(host)?.size ?? 0;
}

function sentInWindow(host: string, now: number): number {
  const minute = Math.floor(now / MINUTE_MS);
  let n = 0;
  for (const [k, c] of sent.get(host) ?? []) if (k > minute - WINDOW_MINUTES && k <= minute) n += c;
  return n;
}

/** Plain characters only, so a value can neither break the line nor carry markup. */
function plain(v: unknown, max: number): string {
  return String(v).replace(/[^\w.,;:=-]/g, "_").slice(0, max);
}

/**
 * The log line for a 429. upstream() keeps 120 characters of a refusal's body
 * and none of its headers, so a refusal could not be read: how large the limit
 * is, when it lifts, and whether this process's own calls could have reached
 * it. Of the URL the line names the host only: a path or a query can carry a
 * visitor's key. The header values are the publisher's own words, cut to 80
 * plain characters. The count is this server process's alone, not the site's.
 */
export function refusalLine(name: string, url: string, res: Response, now = Date.now()): string {
  const host = hostOf(url);
  const said = REFUSAL_HEADERS.flatMap((h) => {
    const v: unknown = res.headers?.get?.(h);
    return typeof v === "string" && v ? [`${h}=${plain(v, 80)}`] : [];
  });
  return `upstream.refused name=${plain(name, 60)} status=${res.status} host=${host} ${said.length ? said.join(" ") : "no-limit-headers"} this-process-sent-to-host-1h=${sentInWindow(host, now)} process-age-s=${Math.round((now - bootedAt) / 1000)}`;
}

/** Write the line; a failure to write it must never replace the refusal the caller is about to get. */
function logRefusal(name: string, url: string, res: Response): void {
  try {
    console.warn(refusalLine(name, url, res));
  } catch {
    // the log line is a courtesy; the UpstreamError below is the contract
  }
}

/** fetch() with a timeout, a polite User-Agent and no Next.js data cache. */
export async function upstream(
  name: string,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = 20_000, headers, ...rest } = init;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    noteSent(hostOf(url), Date.now());
    const res = await fetch(url, {
      ...rest,
      cache: "no-store",
      signal: ctrl.signal,
      headers: { "user-agent": USER_AGENT, accept: "application/json", ...(headers ?? {}) },
    });
    if (res.status === 429) logRefusal(name, url, res);
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      // Upstreams often answer with an HTML error page; keep only readable text.
      const body = raw
        .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      throw new UpstreamError(name, res.status, `${name} ${res.status}${body ? ": " + body : ""}`, retryAfterMs(res));
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Per-upstream politeness gate: at most one request every `minIntervalMs`,
 * callers queue behind each other. After a 429 (or any status in
 * `backoffOn`, e.g. a 503 from a county server) the gate closes for
 * `backoffMs`, or for the publisher's own Retry-After when that is longer (up
 * to RETRY_AFTER_CAP_MS): a call sent before then is refused again and can
 * only lengthen the wait. Callers fail fast with the last error instead of
 * piling on, the ones already queued behind the 429 included (they re-check
 * when their turn comes). The gate is keyed by name and kept per server
 * process: it does not cap a host that several names talk to, or several
 * instances.
 */
interface Gate { next: number; blockedUntil: number; lastError?: Error; /** Calls let in since the process started. */ passed: number }
const gates = new Map<string, Gate>();

/** What a caller may want to know of a gate before it asks: until when a refusal has closed it, when its next turn is, and how many calls it has let in. */
export function gateState(upstreamName: string): Omit<Gate, "lastError"> {
  return gates.get(upstreamName) ?? { next: 0, blockedUntil: 0, passed: 0 };
}

/** For a caller who gives way to everybody else: how long the gate has been free, with nobody waiting and nobody let in. 0 while it is closed. */
export function gateFreeMs(upstreamName: string): number {
  const g = gates.get(upstreamName);
  return g ? Math.max(0, Date.now() - Math.max(g.next, g.blockedUntil)) : Infinity;
}

/**
 * Longest a caller may queue at a gate. Without a cap, a burst of distinct
 * cache misses books slots past the function's time limit and every later
 * visitor's call to that upstream times out; past this a caller is refused
 * with a 429 and books no slot.
 */
export const MAX_GATE_WAIT_MS = 20_000;

/** What a caller turned away by a closed gate gets: the error that closed it, or a 429 saying so. */
function closedError(upstreamName: string, g: { lastError?: Error }): Error {
  return g.lastError ?? new UpstreamError(upstreamName, 429, `${upstreamName} cooling down after 429`);
}

export async function polite<T>(
  upstreamName: string,
  minIntervalMs: number,
  backoffMs: number,
  fn: () => Promise<T>,
  backoffOn: readonly number[] = [429],
): Promise<T> {
  let g = gates.get(upstreamName);
  if (!g) {
    g = { next: 0, blockedUntil: 0, passed: 0 };
    gates.set(upstreamName, g);
  }
  const now = Date.now();
  if (g.blockedUntil > now) throw closedError(upstreamName, g);
  const slot = Math.max(now, g.next);
  if (slot - now > MAX_GATE_WAIT_MS) {
    throw new UpstreamError(upstreamName, 429, `${upstreamName} queue full, try again shortly`);
  }
  g.next = slot + minIntervalMs;
  g.passed++;
  const wait = slot - now;
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
    // A publisher that answered 429 while this caller queued has closed the gate for everyone behind it.
    if (g.blockedUntil > Date.now()) throw closedError(upstreamName, g);
  }
  try {
    return await fn();
  } catch (err) {
    if (err instanceof UpstreamError && backoffOn.includes(err.status)) {
      // Raised, never moved back: a call already in flight can be refused later with a shorter wait, or none.
      g.blockedUntil = Math.max(g.blockedUntil, Date.now() + Math.max(backoffMs, Math.min(err.retryAfterMs ?? 0, RETRY_AFTER_CAP_MS)));
      g.lastError = err;
    }
    throw err;
  }
}

export async function upstreamJson<T = unknown>(
  name: string,
  url: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const res = await upstream(name, url, init);
  return (await res.json()) as T;
}

/** Read an optional operator key forwarded by the browser. */
export function keyFrom(req: Request, id: string): string | undefined {
  const v = req.headers.get(`x-gev-${id.toLowerCase().replace(/_/g, "-")}`);
  return v && v.trim() ? v.trim() : undefined;
}

export function jsonError(err: unknown, fallback = "upstream failure") {
  if (err instanceof UpstreamError) {
    return NextResponse.json(
      { error: err.message, upstream: err.upstream, status: err.status },
      { status: 502 },
    );
  }
  // Anything that is not an upstream answer is an internal failure. Its text
  // can name file paths (ENOENT) or internal hosts, so it goes to the server
  // log and the caller gets the generic fallback.
  console.error("route error:", err);
  return NextResponse.json({ error: fallback }, { status: 502 });
}

export function num(v: string | null, fallback: number, min?: number, max?: number): number {
  const n = v == null ? NaN : Number(v);
  let out = Number.isFinite(n) ? n : fallback;
  if (min != null) out = Math.max(min, out);
  if (max != null) out = Math.min(max, out);
  return out;
}

/** Standard JSON response for a proxied upstream payload. */
export function proxied(data: unknown, meta: Record<string, unknown> = {}) {
  return NextResponse.json({ ...meta, data });
}
