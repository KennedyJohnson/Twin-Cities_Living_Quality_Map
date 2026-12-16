import { NextRequest, NextResponse } from 'next/server';
import { isRateLimited } from '@/lib/rateLimit';

// Proxies Nominatim reverse geocoding (same reasoning as /api/geocode: a
// server-side User-Agent header is required by Nominatim's usage policy and
// browsers won't let client fetch() set one). Used to backfill a street
// address for local place-index search results that don't carry one (e.g. a
// named shop/amenity node with no addr:housenumber/addr:street of its own).
export async function GET(request: NextRequest) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      { error: 'Too many address lookups, try again shortly' },
      { status: 429, headers: { 'Retry-After': '60' } }
    );
  }
  const rawLat = request.nextUrl.searchParams.get('lat');
  const rawLon = request.nextUrl.searchParams.get('lon');
  if (!rawLat || !rawLon) {
    return NextResponse.json({ error: 'Missing lat/lon parameter' }, { status: 400 });
  }
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return NextResponse.json({ error: 'Invalid lat/lon parameter' }, { status: 400 });
  }

  // ~1 m precision is plenty for a street address and gives repeat clicks the same cache key.
  const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat.toFixed(
    5
  )}&lon=${lon.toFixed(5)}&zoom=18`;

  // A hung, rate-limited or unreachable Nominatim is reported as a bad gateway instead of an unhandled
  // server error; the upstream status and its body are not passed through
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'TwinCitiesLivingQualityMap/1.0 (https://github.com/KennedyJohnson/Twin-Cities_Living_Quality_Map)',
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return NextResponse.json({ error: 'Address lookup is unavailable right now' }, { status: 502 });
    }

    const data = await response.json();
    // Same rounded point, same answer: let repeat lookups come from the edge cache instead of hitting Nominatim.
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'public, max-age=86400, s-maxage=86400' },
    });
  } catch {
    return NextResponse.json({ error: 'Address lookup is unavailable right now' }, { status: 502 });
  }
}
