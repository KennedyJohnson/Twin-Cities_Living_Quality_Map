"""
Clean Entertainment Venue Access data: fetch movie theaters, performing-arts
theaters, museums/galleries, nightlife (nightclubs/casinos), and
recreation-entertainment venues (bowling alleys, arcades) from OpenStreetMap
(via the local OSM extract) and count them within each district as a proxy
for entertainment/culture access.

Point-record metric like groceries/restaurants: one row per venue, counted
per district_id by aggregate_by_source().
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


from core.osm_extract import query_osm, osm_points_by_district

_ENTERTAINMENT_NODE_AMENITIES = {"cinema", "theatre", "nightclub", "casino", "arts_centre"}
_ENTERTAINMENT_NODE_LEISURE = {"bowling_alley", "amusement_arcade", "adult_gaming_centre", "escape_game"}
_ENTERTAINMENT_NODE_TOURISM = {"museum", "gallery", "aquarium", "zoo", "theme_park"}


def _is_entertainment_node(tags):
    return (
        tags.get("amenity") in _ENTERTAINMENT_NODE_AMENITIES
        or tags.get("leisure") in _ENTERTAINMENT_NODE_LEISURE
        or tags.get("tourism") in _ENTERTAINMENT_NODE_TOURISM
    )


def _is_entertainment_way(tags):
    # Ways (buildings/grounds) are much more common than nodes for
    # museums/theaters/theme parks, matched with "out center" like
    # clean_restaurants.py does for restaurant buildings.
    return (
        tags.get("amenity") in {"cinema", "theatre", "arts_centre"}
        or tags.get("tourism") in _ENTERTAINMENT_NODE_TOURISM
        or tags.get("leisure") == "bowling_alley"
    )


def _fetch_nodes():
    """Fetch entertainment-venue nodes+ways from the local OSM extract (see
    core/osm_extract.py)."""
    return query_osm(node_matcher=_is_entertainment_node, way_matcher=_is_entertainment_way, relation_matcher=_is_entertainment_way, cache_key="entertainment")


def clean_entertainment(fallback_behavior="exclude_from_scoring_if_geography_fails", city="stpaul"):
    """
    Fetch movie theaters, performing-arts venues, museums/galleries,
    nightlife, and entertainment-recreation venues from OpenStreetMap and
    count them within each district (point-in-polygon). city:
    'stpaul' or 'mpls'.

    Returns:
        DataFrame with columns: node_id, district_id, name
        (one row per venue found inside a zone; aggregate_by_source()
        counts rows per district_id since there is no "value" column)
    """
    return osm_points_by_district(
        city, _fetch_nodes, lambda tags: {"name": tags.get("name", "Entertainment Venue")},
        columns=["node_id", "district_id", "name"],
        label="entertainment venues", empty_error="No entertainment venue data could be joined to districts",
        fallback_behavior=fallback_behavior,
    )


if __name__ == "__main__":
    cleaned = clean_entertainment()
    print(f"[OK] Cleaned entertainment venue data: {len(cleaned)} venues")
    if not cleaned.empty:
        totals = cleaned.groupby("district_id").size()
        print("Entertainment venues by district:")
        print(totals)
