'use client';

import { useEffect, useState } from 'react';
import { loadNeighborhoodData } from '@/lib/loadNeighborhoodData';
import { SCORE_METRIC_LABELS, ScoreMetricKey, MatchWeights, computeMatchScore, getScoreValue } from '@/lib/scoreMetric';
import type { Neighborhood } from '@/types/neighborhood';

const SCORE_METRIC_KEYS = Object.keys(SCORE_METRIC_LABELS) as ScoreMetricKey[];

interface TopDistrictsRankingProps {
  onSelectDistrict?: (district: Neighborhood) => void;
  // When set, the overall row re-ranks by the visitor's weighted blend.
  personalWeights?: MatchWeights | null;
}

export default function TopDistrictsRanking({ onSelectDistrict, personalWeights = null }: TopDistrictsRankingProps) {
  const [neighborhoods, setNeighborhoods] = useState<Neighborhood[]>([]);

  useEffect(() => {
    Promise.all([loadNeighborhoodData('stpaul'), loadNeighborhoodData('mpls')])
      .then(([stpaul, mpls]) => {
        setNeighborhoods([...stpaul.neighborhoods, ...mpls.neighborhoods]);
      })
      .catch(() => setNeighborhoods([]));
  }, []);

  const pool = neighborhoods;

  if (pool.length === 0) return null;

  return (
    <div className="top-districts">
      <div className="top-districts-title">Top Districts</div>
      <div className="top-districts-grid">
        {SCORE_METRIC_KEYS.map((metric) => {
          const weighted = metric === 'health_score' && personalWeights != null;
          const scoreOf = (n: Neighborhood) =>
            weighted ? computeMatchScore(n, personalWeights) : getScoreValue(n, metric);
          const top3 = [...pool]
            .filter((n) => scoreOf(n) != null)
            .sort((a, b) => scoreOf(b) - scoreOf(a))
            .slice(0, 3);

          if (top3.length === 0) return null;

          return (
            <section key={metric} className="top-district-group">
              <h3 className="top-district-metric">
                {weighted ? 'Your Weighted Score' : SCORE_METRIC_LABELS[metric]}
              </h3>
              <ol className="top-district-list">
                {top3.map((n, i) => (
                  <li key={n.district_id}>
                    <button
                      type="button"
                      className="top-district-row"
                      onClick={() => onSelectDistrict?.(n)}
                      disabled={!onSelectDistrict}
                    >
                      <span className="top-district-rank">{i + 1}</span>
                      <span className="top-district-name">{n.district_name}</span>
                      <span className="top-district-score">{Math.round(scoreOf(n))}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
      </div>
    </div>
  );
}
