export interface LayerStatusLike {
  count: number;
  fetchedAt: number;
  loading: boolean;
  error?: string;
  picture?: boolean;
}

/**
 * Panel status text for an enabled layer. Simulated fixtures settle with
 * fetchedAt 0 (no fake freshness), so 0 must not read as still loading for
 * them; real layers keep the original semantics, where 0 means no answer yet.
 */
export function layerStatusText(
  on: boolean,
  simulated: boolean | undefined,
  status: LayerStatusLike | undefined,
): string | null {
  if (!on) return null;
  if (status?.error) return "Error";
  if (!status || status.loading || (!status.fetchedAt && !simulated)) return "Loading…";
  if (status.picture) return "Map";
  return status.count.toLocaleString();
}

/** Screen-reader form: a settled count is announced as records. */
export function layerStatusSrText(
  simulated: boolean | undefined,
  status: LayerStatusLike | undefined,
  statusText: string,
): string {
  const settledCount = status && !status.loading && !status.error && !status.picture
    && (status.fetchedAt > 0 || simulated);
  return settledCount ? `${statusText} records` : statusText;
}
