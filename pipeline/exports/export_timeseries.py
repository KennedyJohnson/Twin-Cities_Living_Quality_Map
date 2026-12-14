"""
Export yearly counts of crime, permits, service requests, and housing
production - both citywide and per-district - for time-series charts on the
frontend (web/public/data/timeseries_<city>.json).

Trend data is limited to sources that carry a real historical date field
(crime, permits, requests, housing). The OSM-snapshot sources (trails,
transit, schools, groceries) and Census ACS affordability figures are
point-in-time only, so there's no meaningful trend to show for those.

Accuracy rules:
- Crime and permits are loaded WITHOUT the scoring window (apply_window=False)
  so the trend charts show full available history. Requests/housing stay on
  the recent-years window (they aren't charted today and MPLS 311 would
  require many extra per-year fetches).
- Incomplete years are dropped: the current year, and any year whose last
  record is before Dec 15 (e.g. St. Paul permits/requests stop in June 2025).
- For each source only years complete in BOTH cities are emitted, so the
  two city lines are compared over the same calendar years and a feed that
  stopped updating can't read as a real drop.
- Years a source didn't cover are null, not 0.

Run: python export_timeseries.py
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


import datetime
import json
from pathlib import Path

import pandas as pd

from cleaners.clean_crime import clean_crime
from cleaners.clean_permits import clean_permits
from cleaners.clean_requests import clean_requests
from cleaners.clean_housing import clean_housing
from cleaners.clean_crime_mpls import clean_crime_mpls
from cleaners.clean_permits_mpls import clean_permits_mpls
from cleaners.clean_requests_mpls import clean_requests_mpls
from cleaners.clean_housing_mpls import clean_housing_mpls
from core.load import load_population

PIPELINE_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = PIPELINE_DIR.parent / "web" / "public" / "data"

# Keep only plausible years - raw source data occasionally has stray
# far-past/far-future dates from data entry errors.
MIN_YEAR = 2015
SOURCE_KEYS = ["crime", "permits", "requests", "housing"]


def _years_from_epoch_ms(series):
    numeric = pd.to_numeric(series, errors="coerce")
    dates = pd.to_datetime(numeric, unit="ms", errors="coerce", utc=True)
    return dates.dt.year


def _parsed_dates(series):
    numeric = pd.to_numeric(series, errors="coerce")
    return pd.to_datetime(numeric, unit="ms", errors="coerce", utc=True)


def _complete_years(df, date_col):
    """Years with coverage from January through mid-December (both ends are
    required: a feed starting in June or ending in June is partial, not a
    full year), excluding the current partial year and implausible dates."""
    if df.empty or date_col not in df.columns:
        return set()
    dates = _parsed_dates(df[date_col]).dropna()
    current_year = datetime.date.today().year
    years = set()
    for year, group in dates.groupby(dates.dt.year):
        year = int(year)
        if year < MIN_YEAR or year >= current_year:
            continue
        start_cutoff = pd.Timestamp(year=year, month=1, day=15, tz="UTC")
        end_cutoff = pd.Timestamp(year=year, month=12, day=15, tz="UTC")
        if group.min() <= start_cutoff and group.max() >= end_cutoff:
            years.add(year)
    return years


def _district_year_counts(df, year_col):
    """Returns {district_id: {year: count}} for a df with 'district_id' and
    a precomputed 'year' column."""
    valid = df.dropna(subset=["district_id", "year"])
    current_year = datetime.date.today().year
    valid = valid[(valid["year"] >= MIN_YEAR) & (valid["year"] < current_year)]
    grouped = valid.groupby(["district_id", "year"]).size()
    result = {}
    for (district_id, year), count in grouped.items():
        district_id = int(district_id)
        result.setdefault(district_id, {})[int(year)] = int(count)
    return result


def _build_city_timeseries(sources):
    """sources: {source_key: (df, year_col)}. Returns (result, complete_years_by_source),
    for one city. Missing (not covered / incomplete) years are null."""
    per_source_district_counts = {}
    complete_by_source = {}
    all_years = set()

    for source_key, (df, year_col) in sources.items():
        complete = _complete_years(df, year_col)
        complete_by_source[source_key] = complete
        if "year" not in df.columns:
            df = df.copy()
            df["year"] = _years_from_epoch_ms(df[year_col])
        complete_df = df[df["year"].isin(complete)] if complete else df.iloc[0:0]
        district_counts = _district_year_counts(complete_df, "year")
        per_source_district_counts[source_key] = district_counts
        for counts_by_year in district_counts.values():
            all_years.update(counts_by_year.keys())

    years = sorted(all_years)

    citywide = {"years": years}
    for source_key in SOURCE_KEYS:
        district_counts = per_source_district_counts.get(source_key, {})
        totals_by_year = {}
        for counts_by_year in district_counts.values():
            for year, count in counts_by_year.items():
                totals_by_year[year] = totals_by_year.get(year, 0) + count
        citywide[source_key] = [totals_by_year.get(y) for y in years]

    districts = {}
    all_district_ids = set()
    for district_counts in per_source_district_counts.values():
        all_district_ids.update(district_counts.keys())

    for district_id in all_district_ids:
        entry = {"years": years}
        for source_key in SOURCE_KEYS:
            counts_by_year = per_source_district_counts.get(source_key, {}).get(district_id, {})
            entry[source_key] = [counts_by_year.get(y) for y in years]
        districts[str(district_id)] = entry

    return {"citywide": citywide, "districts": districts}, complete_by_source


def _citywide_population(city):
    pop = load_population(city)
    return int(pop["population"].sum())


def export_stpaul_timeseries():
    crime = clean_crime(apply_window=False)
    crime["year"] = _years_from_epoch_ms(crime["DATE"])

    permits = clean_permits(apply_window=False)
    permits["year"] = _years_from_epoch_ms(permits["ISSUEDATE"])

    requests = clean_requests()
    requests["year"] = _years_from_epoch_ms(requests["REQUEST_DATE"])

    housing = clean_housing()
    housing["year"] = _years_from_epoch_ms(housing["ProjectPermitIssueDate"])

    result, complete = _build_city_timeseries({
        "crime": (crime, "DATE"),
        "permits": (permits, "ISSUEDATE"),
        "requests": (requests, "REQUEST_DATE"),
        "housing": (housing, "ProjectPermitIssueDate"),
    })
    result["citywide"]["population"] = _citywide_population("stpaul")
    return result, complete


def export_mpls_timeseries():
    crime = clean_crime_mpls(apply_window=False)
    crime["year"] = _years_from_epoch_ms(crime["occurred_date"])

    permits = clean_permits_mpls(apply_window=False)
    permits["year"] = _years_from_epoch_ms(permits["issue_date"])

    requests = clean_requests_mpls()
    requests["year"] = _years_from_epoch_ms(requests["opened_date"])

    housing = clean_housing_mpls()
    housing["year"] = _years_from_epoch_ms(housing["issue_date"])

    result, complete = _build_city_timeseries({
        "crime": (crime, "occurred_date"),
        "permits": (permits, "issue_date"),
        "requests": (requests, "opened_date"),
        "housing": (housing, "issue_date"),
    })
    result["citywide"]["population"] = _citywide_population("mpls")
    return result, complete


def _align_common_years(sp_data, mp_data, sp_complete, mp_complete):
    """Keep only years complete in both cities for each source; emit one
    shared year axis across both files with null where a source has no data."""
    allowed = {}
    for key in SOURCE_KEYS:
        common = sp_complete.get(key, set()) & mp_complete.get(key, set())
        if not common:
            raise ValueError(f"Timeseries source '{key}' has no complete year covered by both cities")
        allowed[key] = common

    all_years = sorted(set().union(*allowed.values()))
    for data in (sp_data, mp_data):
        def reindex_entry(entry):
            old_years = entry["years"]
            old_idx = {y: i for i, y in enumerate(old_years)}
            new = {"years": all_years}
            for key in SOURCE_KEYS:
                old_vals = entry.get(key, [])
                new[key] = [
                    old_vals[old_idx[y]] if (y in old_idx and y in allowed[key]) else None
                    for y in all_years
                ]
            if "population" in entry:
                new["population"] = entry["population"]
            return new

        data["citywide"] = reindex_entry(data["citywide"])
        data["districts"] = {did: reindex_entry(entry) for did, entry in data["districts"].items()}
    return sp_data, mp_data


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print("Exporting St. Paul time-series...")
    stpaul, sp_complete = export_stpaul_timeseries()
    print("Exporting Minneapolis time-series...")
    mpls, mp_complete = export_mpls_timeseries()

    stpaul, mpls = _align_common_years(stpaul, mpls, sp_complete, mp_complete)

    for name, data in (("stpaul", stpaul), ("mpls", mpls)):
        out_file = OUT_DIR / f"timeseries_{name}.json"
        out_file.write_text(json.dumps(data, separators=(",", ":")))
        print(f"[OK] {name}: {len(data['citywide']['years'])} years, {len(data['districts'])} districts")


if __name__ == "__main__":
    main()
