"""
Clean Minneapolis Crime Data (ArcGIS FeatureServer) and map to Communities
via the neighborhood->community crosswalk.
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


import json
import pandas as pd
from pathlib import Path
from core.load import fetch_arcgis_points, assign_mpls_districts
from core.date_window import filter_recent_years

PIPELINE_DIR = Path(__file__).resolve().parent.parent
MPLS_SOURCES = json.loads((PIPELINE_DIR / "config" / "mpls_sources.json").read_text())
CROSSWALK_FILE = PIPELINE_DIR / "config" / "mpls_neighborhood_to_community.json"

FEATURE_SERVER = MPLS_SOURCES["crime"]["featureServer"]

EXCLUDED_OFFENSE_CATEGORIES = {
    "Subset of NIBRS Assault Offenses",
    "Subset of NIBRS Robbery",
    "Gunshot Wound Victims",
    "Shots Fired Calls",
}


def clean_crime_mpls(crosswalk_file=CROSSWALK_FILE, apply_window=True):
    """
    Fetch Minneapolis crime data and assign district_id via the
    neighborhood->community crosswalk.

    Returns:
        DataFrame with columns: district_id, offense_category, occurred_date
    """
    features = fetch_arcgis_points(
        FEATURE_SERVER, out_fields="Neighborhood,Offense_Category,Occurred_Date,Offense,Address,Precinct"
    )
    crime = pd.DataFrame(features)
    # Drop categories that aren't distinct reported offenses (2026-09 audit):
    # the "Subset of NIBRS ..." rows (domestic aggravated assault,
    # carjacking) and "Gunshot Wound Victims" matched an existing
    # Assault/Robbery/Homicide record on the same day and address 99.5-100%
    # of the time, so they double-count; "Shots Fired Calls" are 911/
    # ShotSpotter activations, not confirmed incidents, with no equivalent
    # in St. Paul's offense feed.
    if "Offense_Category" in crime.columns:
        crime = crime[~crime["Offense_Category"].astype(str).str.strip().isin(EXCLUDED_OFFENSE_CATEGORIES)]

    if "Neighborhood" not in crime.columns:
        raise ValueError("Minneapolis crime data missing Neighborhood column")

    crime = crime.rename(columns={
        "Offense_Category": "offense_category",
        "Occurred_Date": "occurred_date",
        "Offense": "offense",
        "Address": "address",
        "Precinct": "precinct",
    })

    crime = assign_mpls_districts(crime, "Neighborhood", crosswalk_file, "crime")

    # Restricted to a shared recent-years window so this compares fairly
    # against St. Paul's longer crime history - see core/date_window.py.
    # aggregate.py's combined build applies the shared window itself.
    if apply_window:
        crime = filter_recent_years(crime, "occurred_date", epoch_ms=True)

    cols = ["district_id", "offense_category", "occurred_date"]
    for extra in ["offense", "address", "precinct"]:
        if extra in crime.columns:
            cols.append(extra)
    if "longitude" in crime.columns:
        cols += ["longitude", "latitude"]
    return crime[cols]


if __name__ == "__main__":
    cleaned = clean_crime_mpls()
    print(f"[OK] Cleaned MPLS crime data: {len(cleaned)} records")
    print(f"Districts represented: {sorted(cleaned['district_id'].unique())}")
    print(cleaned["district_id"].value_counts())
