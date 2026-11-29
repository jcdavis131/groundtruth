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
  ) {
    super(message);
  }
}

/** Headers a publisher uses to say what its limit is and when to come back. */
const REFUSAL_HEADERS = ["retry-after", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "ratelimit-limit", "ratelimit-remaining", "ratelimit-reset", "ratelimit-policy"];

const HOUR_MS = 3600_000;
const bootedAt = Date.now();
/**
 * Start times of this process's calls in the last hour, per publisher host. By
 * host and not by upstream name: several names can talk to one host, and a
 * publisher counts what reaches it.
 */
const sent = new Map<string, number[]>();

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "unparsed-url";
  }
}

function noteSent(host: string, now: number): void {
  let t = sent.get(host);
  if (!t) sent.set(host, (t = []));
  t.push(now);
  while (t.length && now - t[0] >= HOUR_MS) t.shift();
}

/**
 * The log line for a 429. upstream() keeps 120 characters of a refusal's body
 * and none of its headers, so a refusal could not be read: how large the limit
 * is, when it lifts, and whether this process's own calls could have reached
 * it. The line names the publisher's host only: a path or a query can carry a
 * visitor's key. The count is this server process's alone, not the site's.
 */
export function refusalLine(name: string, url: string, res: Response, now = Date.now()): string {
  const host = hostOf(url);
  const said = REFUSAL_HEADERS.flatMap((h) => {
    const v = res.headers?.get(h);
    return v ? [`${h}=${v.replace(/[^\w.,;:=-]/g, "_").slice(0, 80)}`] : [];
  });
  const mine = sent.get(host)?.filter((t) => now - t < HOUR_MS).length ?? 0;
  return `upstream.refused name=${name} status=${res.status} host=${host} ${said.length ? said.join(" ") : "no-limit-headers"} this-process-sent-to-host-1h=${mine} process-age-s=${Math.round((now - bootedAt) / 1000)}`;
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
    if (res.status === 429) console.warn(refusalLine(name, url, res));
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      // Upstreams often answer with an HTML error page; keep only readable text.
      const body = raw
        .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      throw new UpstreamError(name, res.status, `${name} ${res.status}${body ? ": " + body : ""}`);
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
 * `backoffMs` and callers fail fast with the last error instead of piling on,
 * the ones already queued behind the 429 included (they re-check when their
 * turn comes). The gate is keyed by name and kept per server process: it does
 * not cap a host that several names talk to, or several instances.
 */
const gates = new Map<string, { next: number; blockedUntil: number; lastError?: Error }>();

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
    g = { next: 0, blockedUntil: 0 };
    gates.set(upstreamName, g);
  }
  const now = Date.now();
  if (g.blockedUntil > now) throw closedError(upstreamName, g);
  const slot = Math.max(now, g.next);
  g.next = slot + minIntervalMs;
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
      g.blockedUntil = Date.now() + backoffMs;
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
  const message = err instanceof Error ? err.message : fallback;
  return NextResponse.json({ error: message }, { status: 502 });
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
