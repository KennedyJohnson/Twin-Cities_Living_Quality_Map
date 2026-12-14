'use client';

import { SCORE_METRIC_LABELS, ScoreMetricKey } from '@/lib/scoreMetric';
import { COLOR_METRICS, ColorMetricKey } from '@/lib/colorMetric';

interface ScoreSelectorProps {
  value: ScoreMetricKey;
  onChange: (value: ScoreMetricKey) => void;
  colorMetric: ColorMetricKey | null;
  onColorMetricChange: (value: ColorMetricKey | null) => void;
}

// One dropdown for both scores and raw Census metrics (their keys never
// collide), grouped so the scores stay at the top.
export default function ScoreSelector({ value, onChange, colorMetric, onColorMetricChange }: ScoreSelectorProps) {
  return (
    <div className="score-selector">
      <label htmlFor="score-metric-select" className="score-selector-label">
        Color districts by
      </label>
      <select
        id="score-metric-select"
        value={colorMetric ?? value}
        onChange={(e) => {
          const key = e.target.value;
          if (key in COLOR_METRICS) {
            onColorMetricChange(key as ColorMetricKey);
          } else {
            onColorMetricChange(null);
            onChange(key as ScoreMetricKey);
          }
        }}
      >
        <optgroup label="Scores">
          {(Object.keys(SCORE_METRIC_LABELS) as ScoreMetricKey[]).map((key) => (
            <option key={key} value={key}>
              {SCORE_METRIC_LABELS[key]}
            </option>
          ))}
        </optgroup>
        <optgroup label="Census & crime figures">
          {(Object.keys(COLOR_METRICS) as ColorMetricKey[]).map((key) => (
            <option key={key} value={key}>
              {COLOR_METRICS[key].label}
            </option>
          ))}
        </optgroup>
      </select>
    </div>
  );
}
