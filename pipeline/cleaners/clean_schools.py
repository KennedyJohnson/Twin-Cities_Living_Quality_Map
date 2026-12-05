"""
Clean School Proximity data: fetch schools from OpenStreetMap (via the
Overpass API) and count schools within each district as a proxy for
educational access.

Point-record metric like crime/permits/transit: one row per school,
counted per district_id by aggregate_by_source().
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


from core.osm_extract import query_osm, osm_points_by_district


def _is_school_node(tags):
    return tags.get("amenity") in ("school", "college", "university")


def _is_school_way(tags):
    return tags.get("amenity") == "school"


def _fetch_nodes():
    """Fetch school/college/university nodes+ways from the local OSM
    extract (see core/osm_extract.py) - replaces the live Overpass query
    this used to make, which was slow/flaky on the public instance."""
    return query_osm(node_matcher=_is_school_node, way_matcher=_is_school_way, relation_matcher=_is_school_way, cache_key="schools")

def clean_schools(fallback_behavior="exclude_from_scoring_if_geography_fails", city="stpaul"):
    """
    Fetch school/college/university data from Overpass API and count
    them within each district (point-in-polygon). city: 'stpaul'
    or 'mpls'.

    Returns:
        DataFrame with columns: node_id, district_id, kind
        (one row per school found inside a zone; aggregate_by_source()
        counts rows per district_id since there is no "value" column)
    """
    return osm_points_by_district(
        city, _fetch_nodes, lambda tags: {"kind": tags.get("amenity", "school")},
        columns=["node_id", "district_id", "kind"],
        label="schools", empty_error="No school data could be joined to districts",
        fallback_behavior=fallback_behavior,
    )


if __name__ == "__main__":
    cleaned = clean_schools()
    print(f"[OK] Cleaned schools data: {len(cleaned)} schools")
    if not cleaned.empty:
        totals = cleaned.groupby("district_id").size()
        print("Schools by district:")
        print(totals)
        print("\nBy kind:")
        print(cleaned["kind"].value_counts())
