"""
Post-build validation gate for the exported web data. Run in CI after
build.py and export_all.py, before the workflow commits anything.

Catches the class of regression that shipped in late 2026: a failed OSM
download zero-filled every St. Paul amenity/transit metric and a renamed
Minneapolis permit field dropped permits from Minneapolis only, yet the
workflow still committed corrupted scores and score drivers.

Run from pipeline/: python validate_outputs.py
"""
import json
import math
import sys
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parent
DATA_DIR = PIPELINE_DIR.parent / "web" / "public" / "data"
CONFIG_DIR = PIPELINE_DIR / "config"

REQUIRED_INDEX_KEYS = {
    "safety", "opportunity", "amenities", "transportation", "affordability",
    "walkability_score", "education_score", "commute_score", "broadband_score",
}
AFFORDABILITY_FIELDS = {
    "median_home_value", "median_gross_rent", "median_household_income",
    "poverty_rate", "housing_cost_burden_rate", "homeownership_rate",
    "gini_index", "vacancy_rate",
}
AFFORDABILITY_INVERTED = {
    "median_home_value", "median_gross_rent", "poverty_rate",
    "housing_cost_burden_rate", "gini_index", "vacancy_rate",
}
MIN_RADIUS_SAFETY_TRACT_FIELDS = {"chronic_disease_prevalence", "disaster_risk_score"}


def _load(name):
    return json.loads((DATA_DIR / name).read_text())


def _assert(cond, msg, errors):
    if not cond:
        errors.append(msg)


def _check_no_nonfinite(obj, label, errors, path=""):
    if isinstance(obj, float) and not math.isfinite(obj):
        errors.append(f"{label}: non-finite number at {path or '$'}")
    elif isinstance(obj, dict):
        for k, v in obj.items():
            _check_no_nonfinite(v, label, errors, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            _check_no_nonfinite(v, label, errors, f"{path}[{i}]")


def validate(errors):
    sp_sources = json.loads((CONFIG_DIR / "sources.json").read_text())["sources"]
    mp_sources = json.loads((CONFIG_DIR / "sources_mpls.json").read_text())["sources"]
    sp_cfg = {s["id"]: s for s in sp_sources}
    mp_cfg = {s["id"]: s for s in mp_sources}
    _assert(set(sp_cfg) == set(mp_cfg), "sources.json and sources_mpls.json have different source ids", errors)
    for sid in set(sp_cfg) & set(mp_cfg):
        for field in ("health_component", "rate_direction", "weight_in_component", "metric_name"):
            _assert(sp_cfg[sid].get(field) == mp_cfg[sid].get(field),
                    f"source config mismatch {sid}.{field}: {sp_cfg[sid].get(field)!r} != {mp_cfg[sid].get(field)!r}", errors)
    expected_metrics = {s["metric_name"] for s in sp_sources}

    cities = {"stpaul": ("neighborhoods.json", 17, 1, 17),
              "mpls": ("neighborhoods_mpls.json", 11, 101, 111)}
    all_ids = set()
    for city, (fname, count, lo, hi) in cities.items():
        data = _load(fname)
        _check_no_nonfinite(data, fname, errors)
        hoods = data["neighborhoods"]
        _assert(len(hoods) == count, f"{fname}: expected {count} districts, got {len(hoods)}", errors)
        ids = {h["district_id"] for h in hoods}
        all_ids.update(ids)
        for h in hoods:
            did = h["district_id"]
            _assert(lo <= did <= hi, f"{fname}: district_id {did} out of range", errors)
            metrics = h.get("metrics", {})
            missing = expected_metrics - set(metrics)
            _assert(not missing, f"{fname} district {did}: missing metrics {sorted(missing)}", errors)
            idx = h.get("indices", {})
            missing_idx = REQUIRED_INDEX_KEYS - set(idx)
            _assert(not missing_idx, f"{fname} district {did}: missing index keys {sorted(missing_idx)}", errors)
            score = h.get("health_score")
            _assert(isinstance(score, (int, float)) and 0 <= score <= 100,
                    f"{fname} district {did}: bad health_score {score!r}", errors)
            if not missing_idx:
                comps = [idx[k] for k in ("safety", "opportunity", "amenities", "transportation", "affordability")]
                _assert(abs(sum(comps) / 5 - score) <= 1.5,
                        f"{fname} district {did}: health_score {score} != mean components {sum(comps)/5:.1f}", errors)
            for m, v in metrics.items():
                _assert(v.get("raw_count", 0) >= 0 and v.get("rate_per_1000", -1) >= 0,
                        f"{fname} district {did} {m}: negative metric {v}", errors)
        for s in sp_sources:
            mname = s["metric_name"]
            total = sum(h.get("metrics", {}).get(mname, {}).get("raw_count", 0) for h in hoods)
            _assert(total > 0, f"{fname}: source {s['id']} ({mname}) has zero total records for {city}", errors)

    _assert(len(all_ids) == 28, f"Expected 28 total districts across both cities, got {len(all_ids)}", errors)

    # Trend files must exist for both cities, align on years, and not be all-null.
    ts = {}
    for city in ("stpaul", "mpls"):
        fname = f"timeseries_{city}.json"
        data = _load(fname)
        _check_no_nonfinite(data, fname, errors)
        ts[city] = data
        for key in ("crime", "permits"):
            vals = [v for v in data["citywide"].get(key, []) if v is not None]
            _assert(len(vals) > 0, f"{fname}: no data for {key}", errors)
    _assert(ts["stpaul"]["citywide"]["years"] == ts["mpls"]["citywide"]["years"],
            "timeseries files have different year axes", errors)
    for city in ("stpaul", "mpls"):
        years = ts[city]["citywide"]["years"]
        for key in ("crime", "permits"):
            arrs = [ts[city]["citywide"][key]] + [d[key] for d in ts[city]["districts"].values()]
            for arr in arrs:
                _assert(len(arr) == len(years), f"timeseries_{city} {key} array length != years", errors)

    # Radius baseline invariants: all affordability fields present/directions
    # match the district index, and inverted baselines are stored signed.
    for city in ("stpaul", "mpls"):
        fname = f"radius_baseline_{city}.json"
        base = _load(fname)
        _check_no_nonfinite(base, fname, errors)
        fields = base.get("affordability_fields", {})
        _assert(set(fields) == AFFORDABILITY_FIELDS,
                f"{fname}: affordability fields {sorted(fields)} != {sorted(AFFORDABILITY_FIELDS)}", errors)
        for field, spec in fields.items():
            expected_dir = "invert" if field in AFFORDABILITY_INVERTED else "direct"
            _assert(spec.get("direction") == expected_dir,
                    f"{fname}: {field} direction {spec.get('direction')} != {expected_dir}", errors)
            _assert(spec.get("std", 0) > 0, f"{fname}: {field} baseline std is 0", errors)
        for comp, spec in base.get("components", {}).items():
            for src in spec.get("sources", []):
                _assert(math.isfinite(src.get("mean", float("nan"))) and src.get("std", 0) >= 0,
                        f"{fname}: bad baseline stats for {comp}/{src.get('id')}", errors)
                if src.get("geometry_type") == "tract":
                    _assert(src.get("mean", 1) <= 0 if src.get("rate_direction") == "invert" else True,
                            f"{fname}: inverted tract source {src.get('id')} has positive baseline mean "
                            f"{src.get('mean')} (client negates rate before normalizing)", errors)
        if city:
            tracts = _load(f"tracts_affordability_{city}.json")["tracts"]
            for field in ("gini_index", "vacancy_rate", "chronic_disease_prevalence", "disaster_risk_score"):
                _assert(any(t.get(field) is not None for t in tracts),
                        f"tracts_affordability_{city}.json: field {field} is entirely null", errors)

    d = _load("score_drivers.json")
    _assert(d.get("total", {}).get("n_districts") == 28,
            f"score_drivers.json total n_districts={d.get('total', {}).get('n_districts')}, expected 28", errors)
    v = _load("score_validation.json")
    _assert(v.get("n_districts") == 28, f"score_validation.json n_districts={v.get('n_districts')}, expected 28", errors)


def main():
    errors = []
    try:
        validate(errors)
    except Exception as e:
        errors.append(f"validation crashed: {e}")
    if errors:
        print(f"[FAIL] Output validation found {len(errors)} problem(s):")
        for e in errors[:80]:
            print(f"  - {e}")
        return 1
    print("[OK] Exported web data passed validation.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
