'use client';

import { useEffect, useState } from 'react';

// Minneapolis's 11 Communities are much bigger than St. Paul's districts, so
// list the official neighborhoods each one covers. Scores stay
// community-level (the pipeline doesn't score individual neighborhoods).
let crosswalk: Promise<Record<string, string>> | null = null;
function loadCrosswalk() {
  if (!crosswalk) {
    crosswalk = fetch('/data/mpls_neighborhood_to_community.json')
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
  }
  return crosswalk;
}

export default function CommunityNeighborhoods({ communityName }: { communityName: string }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    loadCrosswalk().then((map) => {
      if (cancelled) return;
      setNames(
        Object.entries(map)
          .filter(([, community]) => community === communityName)
          .map(([hood]) => hood.replace(/ - /g, '-'))
          .sort()
      );
    });
    return () => {
      cancelled = true;
    };
  }, [communityName]);

  if (names.length === 0) return null;
  return (
    <details className="community-neighborhoods">
      <summary>Includes {names.length} neighborhoods</summary>
      <p>{names.join(', ')}</p>
    </details>
  );
}
