import { getLetterGrade, gradeColor, gradeTextColor } from '@/lib/letterGrade';

interface GradeBadgeProps {
  // Percentile among the comparison pool; picks the badge color (same bands
  // as the map fill).
  percentile: number | null;
  // Rank among the 28 districts (1 = best). Districts show "#2 of 28";
  // radius/place results, which rank against sampled 1-mile areas instead,
  // show "Top N%".
  rank?: { rank: number; total: number } | null;
  size?: 'small' | 'large';
}

// Scores sit in a narrow band around 50 (logistic-squashed z-scores, see
// letterGrade.ts), so a letter grade on a 61 read as odd ("61 = A?"). A rank
// says the same thing without the school-grade baggage.
export function rankAmong(value: number, pool: number[]): { rank: number; total: number } | null {
  if (pool.length === 0) return null;
  return { rank: 1 + pool.filter((v) => v > value).length, total: pool.length };
}

export default function GradeBadge({ percentile, rank = null, size = 'small' }: GradeBadgeProps) {
  if (percentile == null) return null;
  const grade = getLetterGrade(percentile);
  const isLarge = size === 'large';
  const label = rank
    ? isLarge
      ? `#${rank.rank} of ${rank.total}`
      : `#${rank.rank}`
    : `Top ${Math.max(1, Math.round(100 - percentile))}%`;
  const title = rank
    ? `Ranked ${rank.rank} of ${rank.total} districts`
    : `Better than ${Math.round(percentile)}% of nearby 1-mile areas`;

  return (
    <span
      title={title}
      style={{
        display: 'inline-block',
        marginLeft: isLarge ? '10px' : '6px',
        padding: isLarge ? '2px 10px' : '1px 6px',
        borderRadius: '4px',
        fontSize: isLarge ? '16px' : '11px',
        fontWeight: 700,
        color: gradeTextColor(grade),
        background: gradeColor(grade),
        verticalAlign: 'middle',
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </span>
  );
}
