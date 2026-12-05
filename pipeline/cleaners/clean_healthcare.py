"""
Clean Healthcare Access data: fetch hospitals, clinics, doctors' offices,
and pharmacies from OpenStreetMap (via the Overpass API) and count them
within each district as a proxy for access to healthcare.

Point-record metric like groceries/schools: one row per facility, counted
per district_id by aggregate_by_source().
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


from core.osm_extract import query_osm, osm_points_by_district

_HEALTHCARE_AMENITIES = {"hospital", "clinic", "doctors", "pharmacy"}
_HEALTHCARE_TAGS = {"hospital", "clinic", "doctor", "pharmacy"}


def _is_healthcare(tags):
    return tags.get("amenity") in _HEALTHCARE_AMENITIES or tags.get("healthcare") in _HEALTHCARE_TAGS


def _fetch_nodes():
    """Fetch healthcare facility nodes+ways from the local OSM extract (see
    core/osm_extract.py) - replaces the live Overpass query this used to
    make, which was slow/flaky on the public instance."""
    return query_osm(node_matcher=_is_healthcare, way_matcher=_is_healthcare, relation_matcher=_is_healthcare, cache_key="healthcare")


def clean_healthcare(fallback_behavior="exclude_from_scoring_if_geography_fails", city="stpaul"):
    """
    Fetch healthcare facility data from Overpass API and count them within
    each district (point-in-polygon). city: 'stpaul' or 'mpls'.
   

    Returns:
        DataFrame with columns: node_id, district_id, kind
        (one row per facility found inside a zone; aggregate_by_source()
        counts rows per district_id since there is no "value" column)
    """
    return osm_points_by_district(
        city, _fetch_nodes, lambda tags: {"kind": tags.get("amenity") or tags.get("healthcare") or "healthcare"},
        columns=["node_id", "district_id", "kind"],
        label="healthcare", empty_error="No healthcare facility data could be joined to districts",
        fallback_behavior=fallback_behavior,
    )


if __name__ == "__main__":
    cleaned = clean_healthcare()
    print(f"[OK] Cleaned healthcare facility data: {len(cleaned)} facilities")
    if not cleaned.empty:
        totals = cleaned.groupby("district_id").size()
        print("Healthcare facilities by district:")
        print(totals)
        print("\nBy kind:")
        print(cleaned["kind"].value_counts())
