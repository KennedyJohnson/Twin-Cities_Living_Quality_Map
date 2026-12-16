// Best-effort per-IP burst limit for the public Nominatim proxy routes.
// Each Workers isolate keeps its own window, so a client spread across isolates
// can still exceed this; edge caching of the normalized query is the main cap
// on upstream Nominatim traffic.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
const MAX_TRACKED = 5_000;

const windows = new Map<string, { start: number; count: number }>();

function clientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}

export function isRateLimited(request: Request): boolean {
  const now = Date.now();
  if (windows.size >= MAX_TRACKED) {
    for (const [key, window] of windows) {
      if (now - window.start >= WINDOW_MS) windows.delete(key);
    }
    if (windows.size >= MAX_TRACKED) windows.clear();
  }
  const ip = clientIp(request);
  const current = windows.get(ip);
  if (!current || now - current.start >= WINDOW_MS) {
    windows.set(ip, { start: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > MAX_PER_WINDOW;
}
