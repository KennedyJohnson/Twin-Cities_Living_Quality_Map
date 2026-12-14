// Fetches the static data files with a timeout, one retry and a shape check, so a hung request or a
// half-written file leaves one layer empty instead of hanging a panel or crashing the page.

/** How long one data request may take before it is abandoned */
const DEFAULT_TIMEOUT_MS = 10_000;
/** Pause before the one retry of a failed request */
const RETRY_MS = 400;

export interface DataFetchOptions {
  timeoutMs?: number;
  /** Tries after the first (0 disables the retry) */
  retries?: number;
}

/**
 * Fetches a URL, aborting it after a timeout so a stalled network can't hang the page
 */
async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches a JSON file, returning undefined when the request fails, the body isn't JSON, or `isValid`
 * rejects its shape. A timeout is not retried: the seconds are already spent.
 * @param url     file to fetch
 * @param isValid shape check for the parsed value, when the file's contents are used as-is
 */
export async function fetchJson<T = unknown>(
  url: string,
  isValid?: (value: unknown) => boolean,
  { timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1 }: DataFetchOptions = {}
): Promise<T | undefined> {
  const attempt = async (): Promise<{ ok: true; value: T } | { ok: false; retryable: boolean }> => {
    try {
      const response = await fetchWithTimeout(url, timeoutMs);
      if (!response.ok) return { ok: false, retryable: true };
      const value = (await response.json()) as T;
      if (isValid && !isValid(value)) return { ok: false, retryable: true };
      return { ok: true, value };
    } catch (error) {
      const aborted = (error as Error)?.name === 'AbortError';
      if (process.env.NODE_ENV !== 'production') {
        console.warn(`Could not load ${url}:`, aborted ? 'timed out' : (error as Error)?.message);
      }
      return { ok: false, retryable: !aborted };
    }
  };

  for (let tryIndex = 0; tryIndex <= Math.max(0, retries); tryIndex++) {
    if (tryIndex > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    const result = await attempt();
    if (result.ok) return result.value;
    if (!result.retryable) return undefined;
  }
  return undefined;
}

/** A GeoJSON file of features (point layers, boundaries, outlines) */
export function isFeatureCollection(value: unknown): boolean {
  return !!value && typeof value === 'object' && Array.isArray((value as { features?: unknown }).features);
}

/** A file that is a plain list of records */
export function isRecordArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => !!item && typeof item === 'object');
}
