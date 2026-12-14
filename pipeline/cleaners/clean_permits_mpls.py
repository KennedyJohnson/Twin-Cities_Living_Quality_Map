"""
Clean Minneapolis Building Permits data (ArcGIS FeatureServer) and map to Communities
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

FEATURE_SERVER = MPLS_SOURCES["permits"]["featureServer"]

def clean_permits_mpls(crosswalk_file=CROSSWALK_FILE, apply_window=True):
    """
    Fetch Minneapolis permits data and assign district_id via the
    neighborhood->community crosswalk.

    Returns:
        DataFrame with columns: district_id, permit_number, issue_date, permit_type
    """
    features = fetch_arcgis_points(
        FEATURE_SERVER, out_fields="Neighborhoods_Desc,permitNumber,issueDate,permitType,Display,workType,status,permit_Value"
    )
    permits = pd.DataFrame(features)
    # The CCS_Permits feed repeats a permit once per parcel it covers (e.g.
    # 1201 Yale Pl: 13 permits x 510 condo-unit rows = 6,630 rows, 9% of all
    # MPLS permits in the window). ~19% of rows were such repeats; count each
    # permit once so a single multi-unit building can't dominate its
    # community's permit rate. St. Paul's feed has one row per permit.
    if "permitNumber" in permits.columns:
        permits = permits.drop_duplicates(subset="permitNumber")

    if "Neighborhoods_Desc" not in permits.columns:
        raise ValueError("Minneapolis permits data missing Neighborhoods_Desc column")

    permits = permits.rename(columns={
        "permitNumber": "permit_number",
        "issueDate": "issue_date",
        "permitType": "permit_type",
        "Display": "address",
        "workType": "work_type",
        "status": "permit_status",
        "permit_Value": "permit_value",
    })

    permits = assign_mpls_districts(permits, "Neighborhoods_Desc", crosswalk_file, "permit")

    # Restricted to a shared recent-years window - see core/date_window.py.
    # aggregate.py's combined build applies the shared-window bounds itself.
    if apply_window:
        permits = filter_recent_years(permits, "issue_date", epoch_ms=True)

    cols = ["district_id", "permit_number", "issue_date", "permit_type"]
    for extra in ["address", "work_type", "permit_status", "permit_value"]:
        if extra in permits.columns:
            cols.append(extra)
    if "longitude" in permits.columns:
        cols += ["longitude", "latitude"]
    return permits[cols]


if __name__ == "__main__":
    cleaned = clean_permits_mpls()
    print(f"[OK] Cleaned MPLS permits data: {len(cleaned)} records")
    print(f"Districts represented: {sorted(cleaned['district_id'].unique())}")
    print(cleaned["district_id"].value_counts())
