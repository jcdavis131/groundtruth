import { createHash } from "node:crypto";

/**
 * A short, one-way tag for a visitor-supplied credential, for use in cache
 * keys. Data fetched with one visitor's key must not be served to a caller
 * holding a different (or fake) key, and the key itself must never sit in a
 * cache key or log line.
 */
export function keyTag(...secrets: string[]): string {
  return createHash("sha256").update(secrets.join("\u0000")).digest("hex").slice(0, 16);
}
