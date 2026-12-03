/**
 * A link target from data (an upstream feed, a provenance record) only when it
 * is an absolute http(s) URL; anything else (javascript:, data:, a relative
 * path a feed should never send) yields undefined, so the <a> renders as
 * plain text instead of a live link.
 */
export function safeHref(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  const u = url.trim();
  return /^https?:\/\//i.test(u) ? u : undefined;
}
