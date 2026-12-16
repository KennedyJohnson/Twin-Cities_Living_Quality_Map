import { NextRequest, NextResponse } from 'next/server';
import { isRateLimited } from '@/lib/rateLimit';

// Proxies Nominatim search so requests carry a proper User-Agent - browsers
// won't let client-side fetch() set one, and Nominatim's usage policy
// requires it to identify the app, so direct client calls can be silently
// rate-limited/blocked even when the same query works server-side.
export async function GET(request: NextRequest) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      { error: 'Too many searches, try again shortly' },
      { status: 429, headers: { 'Retry-After': '60' } }
    );
  }
  const q = request.nextUrl.searchParams.get('q')?.trim();
  if (!q) {
    return NextResponse.json({ error: 'Missing q parameter' }, { status: 400 });
  }
  // Bound the query before it reaches Nominatim: this route is public and unauthenticated.
  if (q.length > 200) {
    return NextResponse.json({ error: 'Query too long' }, { status: 400 });
  }

  const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
    q
  )}&bounded=1&viewbox=-93.4,44.8,-92.8,45.1&limit=10`;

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
      return NextResponse.json({ error: 'Address search is unavailable right now' }, { status: 502 });
    }

    const data = await response.json();
    // Same query, same answer: let repeat searches come from the edge cache instead of hitting Nominatim.
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'public, max-age=86400, s-maxage=86400' },
    });
  } catch {
    return NextResponse.json({ error: 'Address search is unavailable right now' }, { status: 502 });
  }
}
