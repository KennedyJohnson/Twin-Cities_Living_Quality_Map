import Link from 'next/link';
import DataSourcesSection from '@/components/DataSourcesSection';

export default function AboutPage() {
  return (
    <div style={{ maxWidth: '800px', margin: '0 auto', padding: '32px 20px', lineHeight: 1.6 }}>
      <Link href="/" style={{ fontSize: '13px', color: '#1f5f7a' }}>
        ← Back to map
      </Link>
      <h1 style={{ fontSize: '24px', fontWeight: 700, margin: '12px 0 24px' }}>
        Methods &amp; Data Sources
      </h1>

      <p style={{ marginBottom: '20px' }}>
        The Twin Cities Living Quality Map is a data pipeline and interactive dashboard built to
        explore public safety, development, amenities and services, and housing affordability across St.
        Paul and Minneapolis districts, combining open government data, OpenStreetMap, Census, and
        MnDOT/CDC figures into a single comparable Living Quality Score per district. See below for the
        scoring methodology,{' '}
        <a href="#data-sources" style={{ color: '#1f5f7a' }}>Data Sources</a> (bottom of this page) for where the data comes from and the tech stack,{' '}
        <Link href="/score-drivers" style={{ color: '#1f5f7a' }}>Score Drivers</Link> for what actually moves the score,{' '}
        <Link href="/trends" style={{ color: '#1f5f7a' }}>Trends</Link> for the underlying data over
        time, and{' '}
        <Link href="/home-value-model" style={{ color: '#1f5f7a' }}>Home Prices</Link>{' '}
        for how the price gap between neighborhoods narrowed from 2017 to 2024, and whether public
        Census data can predict home prices.
      </p>

      <p style={{ marginBottom: '20px', fontSize: '14px', color: '#666', fontStyle: 'italic' }}>
        The Living Quality Score is an <strong>estimate</strong> produced by the methodology and
        algorithms described on this page. It is <strong>not a definitive or deterministic measure
        of quality of life</strong>, and it is not an official rating by either city. It reflects a
        specific choice of metrics, geography, normalization and weighting, and it is only as complete
        as the public data available for each city. Use it to compare districts or addresses against
        each other, not as a verdict on any one of them. This is an independent project, not affiliated
        with or endorsed by the City of Minneapolis, the City of St. Paul, the Metropolitan Council,
        Hennepin County, or any other government agency.
      </p>

      <p style={{ marginBottom: '20px', fontSize: '14px', color: '#666', fontStyle: 'italic' }}>
        The score also tracks neighborhood demographics closely: across the 28 districts, poverty rate
        and racial/ethnic diversity alone explain about 60% of the variation in the overall score.
        Part of that reflects real differences in conditions, but part is how the inputs are built. CDC
        chronic-disease figures are modeled partly from demographics (they correlate −0.85 with
        bachelor&apos;s-degree share), poverty and unemployment each appear directly, and police-reported
        crime depends partly on where reporting and enforcement are concentrated. Read a low score as
        &quot;these measures are less favorable here,&quot; not as a judgment of the people who live there.
      </p>

      <p style={{ marginBottom: '20px', fontSize: '14px', color: '#666', fontStyle: 'italic' }}>
        This is a description of places, not of the people who live in them. Don&apos;t use it to screen
        tenants or decide who may live somewhere.
      </p>

      <h2 style={{ fontSize: '18px', fontWeight: 600, marginTop: '32px', marginBottom: '12px' }}>
        Why Just St. Paul and Minneapolis?
      </h2>
      <p style={{ marginBottom: '20px' }}>
        Mainly because St. Paul and Minneapolis publish genuinely comparable free, open data:
        matching crime/permit feeds, the same Census geography, similar OSM/CDC/MnDOT coverage.
        Adding a third city means finding one whose open data holds up to that same standard, so
        every district stays on the same 0–100 scale.
      </p>

      <h2 style={{ fontSize: '18px', fontWeight: 600, marginTop: '32px', marginBottom: '12px' }}>
        Author
      </h2>
      <p style={{ marginBottom: '20px' }}>
        Built by Kennedy Johnson. More projects at{' '}
        <a href="https://kennedyjohnson.github.io/" target="_blank" rel="noopener noreferrer" style={{ color: '#1f5f7a' }}>
          kennedyjohnson.github.io
        </a>.
      </p>

      <h2 style={{ fontSize: '18px', fontWeight: 600, marginTop: '32px', marginBottom: '12px' }}>
        How We Calculate the Overall Score and Each Component
      </h2>

      <p style={{ marginBottom: '20px' }}>
        Every district gets an overall <strong>Living Quality Score</strong> (0–100) built from five
        component indices, each also scored 0–100:
      </p>

      <ul style={{ marginBottom: '24px', paddingLeft: '20px' }}>
        <li><strong>Safety &amp; Health (20%)</strong>: crime rate, pedestrian/cyclist crash rate, natural hazard risk, and chronic disease burden (obesity/diabetes prevalence), all inverted</li>
        <li><strong>Opportunity (20%)</strong>: building permit rate per capita, unemployment rate (inverted), and Zillow for-sale home-listing tightness (fewer listings relative to population reads as a tighter, more in-demand market)</li>
        <li><strong>Amenities &amp; Services (20%)</strong>: schools, grocery stores, restaurants/bars, healthcare access, and entertainment venues (movie theaters, performing-arts venues, museums/galleries, nightlife, bowling/arcades), blended 85/15 with a Census broadband/internet-access rate</li>
        <li><strong>Transportation (20%)</strong>: trail/path length and transit stop rate, minus traffic volume (inverted); blended 70/30 with a Zillow-style Walk/Bike Score (distance-decay proximity to daily-need amenities plus street-intersection density)</li>
        <li><strong>Economic Profile (20%)</strong>: Census median home value, rent, poverty rate, and housing cost burden (all inverted), plus median household income and homeownership rate</li>
      </ul>

      <p style={{ marginBottom: '20px' }}>
        All 28 districts across both cities (17 St. Paul District Councils + 11 Minneapolis
        Communities) are normalized together in one pool, not city-by-city, so a &quot;72&quot; means
        the same thing in either city. Crime and permit counts are restricted to a shared trailing
        recent-years window before becoming rates, so the two cities&apos; differing data-history
        lengths (e.g. one dataset back to 2014, another only to 2019) don&apos;t skew which city
        looks safer or more active than it really is.
      </p>

      <h3 style={{ fontSize: '16px', fontWeight: 600, marginTop: '24px', marginBottom: '12px' }}>
        How a District Score Is Built
      </h3>
      <p style={{ marginBottom: '20px' }}>
        Raw counts (crime incidents, permits, etc.) first become a rate per 1,000 residents, so a
        small district isn&apos;t unfairly penalized against a large one. Each rate is then
        normalized against every other district with a z-score, squashed through a logistic curve
        into 0–100, deliberately not simple min-max scaling, which would force the single most
        extreme district to exactly 0 or 100 and overstate how unusual it really is; z-score +
        logistic compresses outliers asymptotically, landing near but never exactly at the floor
        or ceiling. Metrics where a higher raw number is worse (crime rate, traffic volume,
        housing cost) are inverted first, so a lower rate produces a higher score.
      </p>
      <p style={{ marginBottom: '20px' }}>
        Within a component, each metric&apos;s normalized value is weight-averaged into that
        component&apos;s index, and the five indices are then blended into the overall Living
        Quality Score using the equal 20/20/20/20/20 weights above, chosen deliberately to avoid
        imposing a subjective preference for any one dimension of quality of life. A
        district-by-district breakdown of all five is always shown alongside the overall score, so
        you can weigh them differently yourself.
      </p>

      <h3 style={{ fontSize: '16px', fontWeight: 600, marginTop: '24px', marginBottom: '12px' }}>
        1-Mile Radius Scores
      </h3>
      <p style={{ marginBottom: '20px' }}>
        Clicking anywhere on the map or searching an address scores that point&apos;s 1-mile
        radius instead of the enclosing district, comparing it against a dense grid of thousands
        of other 1-mile circles sampled across the same city, not whole-district averages, which
        are diluted by sparse edges and parks a small circle would never actually cover. Each
        source is normalized independently before blending, the same z-score treatment district
        scores get. Safety blends the same four signals as the district-level index (crime,
        pedestrian/cyclist crashes, tract-level chronic disease burden, natural hazard risk); the
        one exclusion is the Walk/Bike Score&apos;s distance decay and any metric only available at
        the district level (its weight redistributed among the rest). A clicked/searched point
        gets its name from a local index of named OpenStreetMap places built at data-refresh time
        rather than a live lookup on every click, falling back to Nominatim only for addresses not
        already in that index.
      </p>

      <h3 style={{ fontSize: '16px', fontWeight: 600, marginTop: '24px', marginBottom: '12px' }}>
        Ranks and Map Colors
      </h3>
      <p style={{ marginBottom: '20px' }}>
        Because every metric is z-scored and squashed onto 0–100, scores bunch up around 50: the
        top district overall sits in the low 60s. So the detail panel shows each district&apos;s rank
        among all 28 (for example &quot;#2 of 28&quot;) next to its score rather than a letter grade.
        A searched or clicked 1-mile area shows &quot;Top N%&quot; instead, since it&apos;s compared
        against a sample of other 1-mile areas, not ranked against the districts. Map colors use the
        same percentile bands: top 10%, 70th–90th, 40th–70th, 15th–40th, and bottom 15%.
      </p>

      <DataSourcesSection />
    </div>
  );
}
