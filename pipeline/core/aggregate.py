"""
Aggregate cleaned data by district.
Computes per-district counts and per-capita rates for each registered data source.
Config-driven via sources.json for extensibility.
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


import json
import math
import inspect
import pandas as pd
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed
from core.load import load_population
from core.date_window import shared_window_bounds, filter_between

PIPELINE_DIR = Path(__file__).resolve().parent.parent

def load_config(city="stpaul"):
    """Load sources config. city: 'stpaul' or 'mpls'."""
    filename = "sources_mpls.json" if city == "mpls" else "sources.json"
    config_file = PIPELINE_DIR / "config" / filename
    with open(config_file) as f:
        return json.load(f)

# Sources where a district missing from the cleaned data genuinely means
# "we have no data for this district" (e.g. Zillow's ZIP-code coverage
# doesn't reach every district) rather than "this district has zero of the
# thing" - these keep the old drop-and-rescale-weight behavior instead of
# zero-fill. Every other count/sum-based source (crime, permits, requests,
# housing, schools, groceries, restaurants, healthcare, transit, trails,
# crashes, disaster risk, chronic disease, traffic) DOES successfully join
# every district's geometry, so an absent district there means a real zero
# (e.g. zero grocery stores) - treating that as "excused from scoring"
# instead of "scored as zero" silently rewards zero over a low-but-nonzero
# count, and lets districts within the same city be scored on different
# metric sets. See Severity 5 in the pipeline fairness audit.
NO_ZERO_FILL_SOURCES = {"housing_market"}


def aggregate_by_source(source_id, cleaned_data, population_df):
    """
    Aggregate a single data source by district.

    Args:
        source_id: source ID (e.g., "crime", "permits")
        cleaned_data: DataFrame with district_id column
        population_df: DataFrame with district_id and population columns

    Returns:
        dict: {district_id: {metric_name: rate_per_1000, raw_count: count}}
    """
    # Group by district_id: sum a "value" column if present (e.g. trail km),
    # otherwise fall back to counting rows (point-record sources)
    if "value" in cleaned_data.columns:
        grouped = cleaned_data.groupby("district_id")["value"].sum().reset_index(name="raw_count")
    else:
        grouped = cleaned_data.groupby("district_id").size().reset_index(name="raw_count")

    if source_id in NO_ZERO_FILL_SOURCES:
        # Inner join against population - NOT left. A row whose district_id
        # isn't in population_df would otherwise survive with
        # population=NaN, producing rate_per_1000=NaN. A single NaN in the
        # rates list poisons zscore_logistic_normalize's mean/std for EVERY
        # district sharing that metric, not just the offending one - silently
        # zeroing out an entire component (e.g. Opportunity) and the overall
        # health_score for the whole pool. Inner join drops any row whose
        # district isn't a real, scored one, same as the fillna(0) branch
        # below does for its own set of valid ids.
        merged = grouped.merge(population_df[["district_id", "population"]], on="district_id", how="inner")
    else:
        # Reindex against every district in the city, filling absent
        # districts with a real zero rather than dropping them.
        merged = population_df[["district_id", "population"]].merge(grouped, on="district_id", how="left")
        merged["raw_count"] = merged["raw_count"].fillna(0)

    # Compute per-capita rate (per 1000)
    merged["rate_per_1000"] = (merged["raw_count"] / merged["population"]) * 1000

    # Convert to dict: {district_id: {metric_name: rate, raw_count: count}}
    result = {}
    for _, row in merged.iterrows():
        result[int(row["district_id"])] = {
            "raw_count": int(row["raw_count"]),
            "rate_per_1000": round(row["rate_per_1000"], 2)
        }

    return result

# Count-based scoring sources that share a trailing date window across
# cities. The window end is capped at the earlier of the two cities' last
# available record for that source, so a feed that stops updating (St.
# Paul's permits end mid-2025) can't be compared against a city that has
# data through today.
SHARED_WINDOW_DATE_COLUMNS = {
    "crime": {"stpaul": "DATE", "mpls": "occurred_date"},
    "permits": {"stpaul": "ISSUEDATE", "mpls": "issue_date"},
    "requests": {"stpaul": "REQUEST_DATE", "mpls": "opened_date"},
    "housing": {"stpaul": "ProjectPermitIssueDate", "mpls": "issue_date"},
}


def _load_source(source, city, apply_window=None):
    """Import a source's loader module and fetch+clean its data. Runs in a worker thread."""
    source_id = source["id"]
    loader_module_name = source["loader_module"]

    loader_module = __import__(f"cleaners.{loader_module_name}", fromlist=[loader_module_name])
    # The loader module should have a function named clean_<source_id>
    # Use the loader_module_name as the function name (e.g., "clean_crime" -> clean_crime())
    loader_func_name = loader_module_name
    if not hasattr(loader_module, loader_func_name):
        raise AttributeError(f"No function {loader_func_name} in {loader_module_name}")

    loader_func = getattr(loader_module, loader_func_name)
    params = inspect.signature(loader_func).parameters
    kwargs = {}
    # City-agnostic loaders (OSM-based: walkability, transit, schools,
    # groceries) accept a `city` kwarg; city-specific loader modules
    # (e.g. clean_crime_mpls) don't, so only pass it when supported.
    if "city" in params:
        kwargs["city"] = city
    if "fallback_behavior" in params:
        # Never silently exclude a source / zero-fill an outage: a missing
        # source makes cross-city comparison invalid.
        kwargs["fallback_behavior"] = source.get("fallback_behavior", "strict")
    if apply_window is not None and "apply_window" in params:
        kwargs["apply_window"] = apply_window
    return loader_func(**kwargs)


def validate_combined_metrics(combined, populations, sources_config):
    """Fail loudly if any scored source is missing, has no records for a
    city, or doesn't cover every district. A partial source silently
    changes that component's weights for one city only and breaks the
    pooled cross-city comparison."""
    expected_ids = [s["id"] for s in sources_config]
    missing_sources = [sid for sid in expected_ids if sid not in combined]
    if missing_sources:
        raise ValueError(f"Missing scored source(s) after aggregation: {missing_sources}")

    all_ids = set()
    for df in populations.values():
        all_ids.update(int(d) for d in df["district_id"])

    for source_id in expected_ids:
        metrics = combined[source_id].get("metrics", {})
        missing_districts = sorted(all_ids - set(metrics))
        if missing_districts:
            raise ValueError(f"{source_id}: missing district metrics for {missing_districts}")
        total_raw = sum(m.get("raw_count", 0) for m in metrics.values())
        if total_raw <= 0:
            raise ValueError(f"{source_id}: zero total records across all districts")
        for city, pop_df in populations.items():
            city_ids = {int(d) for d in pop_df["district_id"]}
            city_total = sum(metrics[d].get("raw_count", 0) for d in city_ids)
            if city_total <= 0:
                raise ValueError(f"{source_id}: zero total records for {city} "
                                 f"(source fetch/join likely failed)")
        for district_id, m in metrics.items():
            raw = m.get("raw_count")
            rate = m.get("rate_per_1000")
            if raw is None or rate is None or raw < 0 or rate < 0 or not math.isfinite(rate):
                raise ValueError(f"{source_id}: invalid metric for district {district_id}: {m}")


def aggregate_all(city="stpaul"):
    """
    Aggregate all registered data sources and return per-district metrics.
    city: 'stpaul' or 'mpls'.

    Sources are fetched/cleaned concurrently (each is a network-bound API
    call), since they're independent of each other and dominate wall-clock
    time; aggregation itself stays sequential since it's cheap in-memory work.

    Returns:
        dict: {source_id: {district_id: {metric_name: rate, raw_count: count}}}
    """
    config = load_config(city=city)
    population = load_population(city=city)

    sources = config["sources"]
    results = {}

    with ThreadPoolExecutor(max_workers=min(8, len(sources)) or 1) as executor:
        future_to_source = {
            executor.submit(_load_source, source, city): source
            for source in sources
        }

        errors = []
        for future in as_completed(future_to_source):
            source = future_to_source[future]
            source_id = source["id"]
            metric_name = source["metric_name"]

            try:
                cleaned_data = future.result()
                metrics = aggregate_by_source(source_id, cleaned_data, population)
                results[source_id] = {
                    "metric_name": metric_name,
                    "metrics": metrics
                }
                print(f"Aggregating {source_id}... [OK] {len(metrics)} districts")
            except Exception as e:
                print(f"Aggregating {source_id}... [ERROR] {e}")
                errors.append((source_id, str(e)))
        if errors:
            raise RuntimeError(f"Source aggregation failed for {city}: {errors}")

    # Preserve config's source order in the returned dict (order-independent
    # for downstream consumers, but keeps output/log diffs stable).
    ordered = {s["id"]: results[s["id"]] for s in sources if s["id"] in results}
    return ordered


def aggregate_all_combined():
    """
    Aggregate both cities and merge into one per-source dict spanning all 28
    districts, so scoring can normalize St. Paul and Minneapolis together
    instead of each city only against itself (see Severity 1 in the
    pipeline fairness audit - two independently-normalized 0-100 scales
    aren't actually comparable even though the frontend displays and ranks
    them as if they were).

    Count sources (crime, permits, requests, housing) are loaded WITHOUT
    their per-cleaned default window, then filtered here to an exact shared
    date range: Jan 1 of since_year() through the earlier of the two
    cities' last available record for that source. That keeps both cities
    on the same calendar interval even when one feed lags the other.

    St. Paul district_ids (1-17) and Minneapolis's (101-111) never collide,
    so merging is a plain dict union per source_id. Both cities' source
    configs define the same 15 source ids with matching health_component/
    rate_direction/weight_in_component (see config parity test) - they only
    differ in metric_name/label text and loader_module, which don't affect
    scoring. Any source error or missing city/district raises instead of
    silently changing the metric set for one city.

    Returns:
        dict: {source_id: {district_id: {rate_per_1000, raw_count}}} for
        all 28 districts, plus each source's "metric_name".
    """
    sp_config = load_config(city="stpaul")["sources"]
    mp_config = load_config(city="mpls")["sources"]
    sp_by_id = {s["id"]: s for s in sp_config}
    mp_by_id = {s["id"]: s for s in mp_config}
    if set(sp_by_id) != set(mp_by_id):
        raise ValueError(f"City source configs differ: stpaul-only={set(sp_by_id)-set(mp_by_id)}, "
                         f"mpls-only={set(mp_by_id)-set(sp_by_id)}")
    sources_config = sp_config
    populations = {"stpaul": load_population(city="stpaul"),
                   "mpls": load_population(city="mpls")}

    print("Aggregating both cities together for one pooled normalization...")
    tasks = [("stpaul", s) for s in sp_config] + [("mpls", s) for s in mp_config]
    cleaned = {}
    errors = []
    with ThreadPoolExecutor(max_workers=min(8, len(tasks)) or 1) as executor:
        future_to_key = {
            executor.submit(_load_source, source, city, apply_window=False): (city, source["id"])
            for city, source in tasks
        }
        for future in as_completed(future_to_key):
            city, source_id = future_to_key[future]
            try:
                cleaned[(city, source_id)] = future.result()
            except Exception as e:
                print(f"Loading {source_id} ({city})... [ERROR] {e}")
                errors.append((city, source_id, str(e)))
    if errors:
        raise RuntimeError(f"Data source load failed: {errors}")

    for source_id, date_cols in SHARED_WINDOW_DATE_COLUMNS.items():
        if source_id not in sp_by_id:
            continue
        dfs = {city: cleaned[(city, source_id)] for city in ("stpaul", "mpls")}
        start, end = shared_window_bounds(dfs, date_cols, epoch_ms=True)
        for city, date_col in date_cols.items():
            cleaned[(city, source_id)] = filter_between(
                cleaned[(city, source_id)], date_col, start, end, epoch_ms=True)
        print(f"  {source_id}: shared window {start.date()} .. {end.date()} "
              f"({', '.join(f'{c}={len(cleaned[(c, source_id)])}' for c in ('stpaul', 'mpls'))})")

    combined = {}
    for source in sources_config:
        source_id = source["id"]
        metric_name = source["metric_name"]
        metrics = {}
        for city in ("stpaul", "mpls"):
            city_metrics = aggregate_by_source(source_id, cleaned[(city, source_id)], populations[city])
            metrics.update(city_metrics)
            print(f"Aggregating {source_id} ({city})... [OK] {len(city_metrics)} districts")
        combined[source_id] = {"metric_name": metric_name, "metrics": metrics}

    validate_combined_metrics(combined, populations, sources_config)
    return combined


if __name__ == "__main__":
    print("Aggregating all data sources by district...")
    print()

    aggregated = aggregate_all()

    print()
    print("=" * 70)
    print("AGGREGATION SUMMARY")
    print("=" * 70)

    for source_id, data in aggregated.items():
        metric_name = data["metric_name"]
        metrics = data["metrics"]
        print(f"\n{source_id} ({metric_name}):")
        for district_id in sorted(metrics.keys()):
            m = metrics[district_id]
            print(f"  District {district_id}: count={m['raw_count']}, rate={m['rate_per_1000']} per 1000")
