'use client';

import Link from 'next/link';
import TimeSeriesComparisonChart from '@/components/TimeSeriesComparisonChart';
import AffordabilityComparisonChart from '@/components/AffordabilityComparisonChart';
import BiggestMoversTable from '@/components/BiggestMoversTable';
import InequalityRanking from '@/components/InequalityRanking';
import PanelBoundary from '@/components/PanelBoundary';

function SectionTitle({ children, subtitle }: { children: React.ReactNode; subtitle: string }) {
  return (
    <div className="section-heading">
      <h2>{children}</h2>
      <p className="section-subtitle">{subtitle}</p>
    </div>
  );
}

export default function TrendsPage() {
  return (
    <div className="page page-wide">
      <Link href="/" className="page-back">
        ← Back to map
      </Link>
      <h1 className="page-title">
        Trends Over Time
      </h1>
      <p className="page-lead">
        Citywide totals per year, scaled per 1,000 residents (using each city&apos;s current Census
        population) so St. Paul and Minneapolis are comparable despite their different population
        sizes, grouped by the same component score categories used for the Living Quality Score on
        the map. Crime and permit data show every complete year available in both cities&apos; open
        data (from 2015 onward); partial years, including the current year and any feed that stops
        mid-year, are excluded. Affordability figures (Census ACS 5-year estimates) cover 2017–2024,
        averaged across districts.
      </p>

      <section style={{ marginBottom: '24px' }}>
        <SectionTitle subtitle="Which districts changed the most, first year to latest, on the metrics with real year-by-year history">
          Biggest Changes Over Time
        </SectionTitle>
        <p className="page-note">
          This isn&apos;t the full Living Quality Score over time: most of its inputs (schools,
          transit, crash rate, chronic disease, etc.) are single-snapshot data with no historical
          archive to compare against. Only crime, permits, and the Census Economic Profile fields
          below have genuine multi-year history.
        </p>
        <PanelBoundary title="This chart">
          <BiggestMoversTable />
        </PanelBoundary>
      </section>

      <section style={{ marginBottom: '24px' }}>
        <SectionTitle subtitle="Per 1,000 residents, per year">Crime Incidents</SectionTitle>
        <PanelBoundary title="This chart">
          <TimeSeriesComparisonChart metric="crime" />
        </PanelBoundary>
      </section>

      <section style={{ marginBottom: '24px' }}>
        <SectionTitle subtitle="Per 1,000 residents, per year">Building Permits</SectionTitle>
        <PanelBoundary title="This chart">
          <TimeSeriesComparisonChart metric="permits" />
        </PanelBoundary>
      </section>

      <section style={{ marginBottom: '24px' }}>
        <SectionTitle subtitle="Census ACS figures, averaged across districts, compared side by side">
          Economic Profile
        </SectionTitle>
        <PanelBoundary title="This chart">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: '16px' }}>
            <AffordabilityComparisonChart field="median_home_value" />
            <AffordabilityComparisonChart field="median_gross_rent" />
            <AffordabilityComparisonChart field="median_household_income" />
            <AffordabilityComparisonChart field="poverty_rate" />
            <AffordabilityComparisonChart field="homeownership_rate" />
            <AffordabilityComparisonChart field="unemployment_rate_pc" />
          </div>
        </PanelBoundary>
      </section>

      <section style={{ marginBottom: '24px' }}>
        <SectionTitle subtitle="Census ACS Gini index (0 = perfect equality, 1 = maximum inequality), most unequal district first - used inverted in the Economic Profile component">
          Income Inequality by District
        </SectionTitle>
        <PanelBoundary title="This chart">
          <InequalityRanking />
        </PanelBoundary>
      </section>
    </div>
  );
}
