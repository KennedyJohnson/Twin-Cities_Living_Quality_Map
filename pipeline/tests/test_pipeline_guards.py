"""Regression tests for cross-city fairness and data-integrity guards."""
import json
import sys
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

from core.date_window import shared_window_bounds, filter_between
from core.aggregate import validate_combined_metrics
from core import walk_score as ws


CONFIG_DIR = Path(__file__).parent.parent / "config"


def test_source_configs_match_on_scoring_fields():
    sp = {s["id"]: s for s in json.loads((CONFIG_DIR / "sources.json").read_text())["sources"]}
    mp = {s["id"]: s for s in json.loads((CONFIG_DIR / "sources_mpls.json").read_text())["sources"]}
    assert set(sp) == set(mp)
    for sid in sp:
        for field in ("health_component", "rate_direction", "weight_in_component", "metric_name"):
            assert sp[sid][field] == mp[sid][field], f"{sid}.{field} differs between city configs"


def _epoch_ms(dates):
    return [int(pd.Timestamp(d, tz="UTC").timestamp() * 1000) for d in dates]


def test_shared_window_bounds_uses_earliest_last_date():
    a = pd.DataFrame({"DATE": _epoch_ms(["2024-01-15", "2024-01-31"]), "v": [1, 2]})
    b = pd.DataFrame({"DATE": _epoch_ms(["2024-02-01", "2024-06-30"]), "v": [3, 4]})
    start, end = shared_window_bounds({"stpaul": a, "mpls": b}, {"stpaul": "DATE", "mpls": "DATE"}, since=2024)
    assert start == pd.Timestamp("2024-01-01", tz="UTC")
    assert end == pd.Timestamp("2024-01-31", tz="UTC")


def test_filter_between_keeps_inclusive_common_range():
    df = pd.DataFrame({"d": _epoch_ms(["2024-01-15", "2024-02-01"])})
    start = pd.Timestamp("2024-01-01", tz="UTC")
    end = pd.Timestamp("2024-01-31", tz="UTC")
    out = filter_between(df, "d", start, end)
    assert len(out) == 1


def _base_metrics():
    return {
        "crime": {"metric_name": "crime_rate_pc", "metrics": {
            1: {"raw_count": 10, "rate_per_1000": 1.0},
            2: {"raw_count": 20, "rate_per_1000": 2.0},
        }},
    }


def test_validate_combined_rejects_missing_source():
    pops = {"stpaul": pd.DataFrame({"district_id": [1]}), "mpls": pd.DataFrame({"district_id": [2]})}
    cfg = [{"id": "crime", "metric_name": "crime_rate_pc"}, {"id": "permits", "metric_name": "permit_rate_pc"}]
    with pytest.raises(ValueError, match="Missing scored source"):
        validate_combined_metrics(_base_metrics(), pops, cfg)


def test_validate_combined_rejects_zero_city_records():
    pops = {"stpaul": pd.DataFrame({"district_id": [1]}), "mpls": pd.DataFrame({"district_id": [2]})}
    cfg = [{"id": "crime", "metric_name": "crime_rate_pc"}]
    combined = _base_metrics()
    combined["crime"]["metrics"][2] = {"raw_count": 0, "rate_per_1000": 0.0}
    with pytest.raises(ValueError, match="zero total records for mpls"):
        validate_combined_metrics(combined, pops, cfg)


def test_walk_intersection_points_need_and_use_node_ids():
    ways = [
        {"id": 1, "nodes": [10, 11], "geometry": [{"lon": -93.1, "lat": 44.9}, {"lon": -93.2, "lat": 44.9}]},
        {"id": 2, "nodes": [11, 12], "geometry": [{"lon": -93.1, "lat": 44.9}, {"lon": -93.1, "lat": 45.0}]},
    ]
    pts = ws._intersection_points(ways)
    assert len(pts) == 1
    assert pts[0][0] == pytest.approx(-93.1)
    # ways without node ids (the old osm_extract output) produce nothing
    stripped = [{k: v for k, v in w.items() if k != "nodes"} for w in ways]
    assert len(ws._intersection_points(stripped)) == 0


def test_walk_nearest_distance_scales_longitude_by_cos_latitude():
    import numpy as np
    grid = np.array([[-93.25, 44.95]])
    east = np.array([[-93.25 + 0.01, 44.95]])
    north = np.array([[-93.25, 44.95 + 0.01]])
    d_east = ws._nearest_distances_km(grid, east)[0]
    d_north = ws._nearest_distances_km(grid, north)[0]
    assert d_north / d_east == pytest.approx(1 / np.cos(np.radians(44.95)), rel=1e-3)


def test_timeseries_complete_years_excludes_partial_coverage():
    from exports import export_timeseries as et
    df = pd.DataFrame({"DATE": _epoch_ms([
        "2024-01-05", "2024-12-20",          # complete year
        "2025-01-05", "2025-06-30",          # ends mid-year -> incomplete
        "2016-12-01", "2016-12-31",          # starts late -> incomplete
        "2026-01-05", "2026-12-14",          # current year -> incomplete
    ])})
    years = et._complete_years(df, "DATE")
    assert years == {2024}


def test_timeseries_alignment_uses_common_complete_years():
    from exports import export_timeseries as et
    entry = {"years": [2024, 2025], "crime": [10, 20], "permits": [5, 6], "requests": [None, None], "housing": [None, None]}
    sp = {"citywide": {**entry, "population": 1}, "districts": {"1": dict(entry)}}
    mp = {"citywide": {**entry, "population": 2}, "districts": {"101": dict(entry)}}
    sp_c = {"crime": {2024, 2025}, "permits": {2023, 2024, 2025}, "requests": {2024}, "housing": {2024}}
    mp_c = {"crime": {2024, 2025}, "permits": {2024}, "requests": {2024}, "housing": {2024}}
    sp2, mp2 = et._align_common_years(sp, mp, sp_c, mp_c)
    assert sp2["citywide"]["crime"] == [10, 20]
    # permits 2025 is not complete in Minneapolis, so both cities get null there
    assert sp2["citywide"]["permits"] == [5, None]
    assert mp2["citywide"]["permits"] == [5, None]
