'use client';

import { useEffect, useState } from 'react';
import { fetchJson } from '@/lib/dataFetch';

// Refresh runs monthly; past this the data is considered stale.
const STALE_AFTER_DAYS = 45;

// `inline` renders "Data updated <date>" text; otherwise renders only a banner when stale.
export default function DataFreshness({ inline = false }: { inline?: boolean | 'compact' }) {
  const [updated, setUpdated] = useState<Date | null>(null);

  useEffect(() => {
    fetchJson<{ updated?: string }>('/data/last_updated.json', (value) => !!value && typeof (value as { updated?: unknown }).updated === 'string')
      .then((j) => {
        // Only a real date from the build counts: a missing or malformed file shows no date at all
        const parsed = j?.updated ? new Date(j.updated) : null;
        if (parsed && !Number.isNaN(parsed.getTime())) setUpdated(parsed);
      });
  }, []);

  if (!updated) return null;
  const label = updated.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  if (inline === 'compact') return <span>Data updated {label}</span>;
  if (inline) return <p style={{ fontSize: '0.9em', opacity: 0.8 }}>Data updated {label}.</p>;

  const ageDays = (Date.now() - updated.getTime()) / 86_400_000;
  if (ageDays < STALE_AFTER_DAYS) return null;
  return (
    <div
      role="status"
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 10000,
        background: '#f6f3ec', color: '#6b6257', padding: '6px 12px',
        fontSize: '13px', textAlign: 'center', borderBottom: '1px solid #e3ddd1',
      }}
    >
      Heads up: this data was last refreshed {label} and may be out of date.
    </div>
  );
}
