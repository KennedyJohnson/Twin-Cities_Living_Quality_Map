"""
Clean Grocery Store Access data: fetch supermarkets and grocery stores from
OpenStreetMap (via the Overpass API) and count them within each district as
a proxy for food access.

Point-record metric like transit/schools: one row per store, counted per
district_id by aggregate_by_source().
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


from core.osm_extract import query_osm, osm_points_by_district


def _is_grocery_node(tags):
    return tags.get("shop") in ("supermarket", "grocery")


def _is_grocery_way(tags):
    return tags.get("shop") == "supermarket"


def _fetch_nodes():
    """Fetch grocery/supermarket nodes+ways from the local OSM extract (see
    core/osm_extract.py) - replaces the live Overpass query this used to
    make, which was slow/flaky on the public instance."""
    return query_osm(node_matcher=_is_grocery_node, way_matcher=_is_grocery_way, relation_matcher=_is_grocery_way, cache_key="groceries")


def clean_groceries(fallback_behavior="exclude_from_scoring_if_geography_fails", city="stpaul"):
    """
    Fetch grocery store/supermarket data from Overpass API and count
    them within each district (point-in-polygon). city: 'stpaul'
    or 'mpls'.

    Returns:
        DataFrame with columns: node_id, district_id, name
        (one row per store found inside a zone; aggregate_by_source()
        counts rows per district_id since there is no "value" column)
    """
    return osm_points_by_district(
        city, _fetch_nodes, lambda tags: {"name": tags.get("name", "Grocery Store")},
        columns=["node_id", "district_id", "name"],
        label="groceries", empty_error="No grocery store data could be joined to districts",
        fallback_behavior=fallback_behavior,
    )


if __name__ == "__main__":
    cleaned = clean_groceries()
    print(f"[OK] Cleaned grocery store data: {len(cleaned)} stores")
    if not cleaned.empty:
        totals = cleaned.groupby("district_id").size()
        print("Grocery stores by district:")
        print(totals)
