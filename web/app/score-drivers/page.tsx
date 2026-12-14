import Link from 'next/link';
import ScoreDrivers from '@/components/ScoreDrivers';
import ScoreValidation from '@/components/ScoreValidation';

export default function ScoreDriversPage() {
  return (
    <div className="page">
      <Link href="/" className="page-back">
        ← Back to map
      </Link>
      <h1 className="page-title">
        What Actually Drives the Score
      </h1>

      <p className="page-lead">
        Nominal weights don&apos;t say which inputs actually move the score: a metric that barely
        differs between districts moves nothing, whatever its weight. To measure realized influence,
        we fit a linear surrogate model to each score across the 28 districts and explain it with{' '}
        <a href="https://shap.readthedocs.io" target="_blank" rel="noopener noreferrer">SHAP</a>.
        Each bar is an input&apos;s average absolute SHAP value: how many points it typically
        pushes a district above or below the average, shown as a share of all inputs combined.
        Inputs are correlated (e.g. poverty, income, and chronic disease move together), so credit
        among related inputs is approximate.
      </p>
      <ScoreDrivers />
      <ScoreValidation />

    </div>
  );
}
