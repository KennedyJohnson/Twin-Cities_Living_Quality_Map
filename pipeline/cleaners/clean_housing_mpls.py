"""
Clean Minneapolis Housing Production data. No dedicated housing dataset exists
for Minneapolis, so this derives a proxy from CCS_Permits filtered to
permitType == 'Res' (residential permits), joined to Communities via the
neighborhood->community crosswalk.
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

def clean_housing_mpls(crosswalk_file=CROSSWALK_FILE, apply_window=True):
    """
    Fetch Minneapolis residential permits (proxy for housing production) and
    assign district_id via the neighborhood->community crosswalk.

    Returns:
        DataFrame with columns: district_id, permit_number, issue_date, permit_type
    """
    features = fetch_arcgis_points(
        FEATURE_SERVER,
        where="permitType='Res'",
        out_fields="Neighborhoods_Desc,permitNumber,issueDate,permitType,Display,dwellingUnitsNew,occupancyType",
    )
    housing = pd.DataFrame(features)

    if "Neighborhoods_Desc" not in housing.columns:
        raise ValueError("Minneapolis permits data missing Neighborhoods_Desc column")

    housing = housing.rename(columns={
        "permitNumber": "permit_number",
        "issueDate": "issue_date",
        "permitType": "permit_type",
        "Display": "address",
        "dwellingUnitsNew": "new_dwelling_units",
        "occupancyType": "occupancy_type",
    })

    housing = assign_mpls_districts(housing, "Neighborhoods_Desc", crosswalk_file, "housing (Res permit)")

    # St. Paul's housing_rate_pc counts actual new dwelling units produced,
    # not permit records - a single MPLS permit can cover a 100-unit
    # building, so counting rows (as this used to) badly undercounts large
    # developments and overcounts single-unit remodel permits equally with
    # new construction. "value" is aggregate.py's convention for a column to
    # sum instead of counting rows; dwellingUnitsNew makes the two cities'
    # housing_rate_pc comparable.
    if "new_dwelling_units" in housing.columns:
        housing["value"] = pd.to_numeric(housing["new_dwelling_units"], errors="coerce").fillna(0)

    # Restricted to a shared recent-years window - see core/date_window.py.
    if apply_window:
        housing = filter_recent_years(housing, "issue_date", epoch_ms=True)

    cols = ["district_id", "permit_number", "issue_date", "permit_type"]
    for extra in ["address", "new_dwelling_units", "occupancy_type", "value"]:
        if extra in housing.columns:
            cols.append(extra)
    if "longitude" in housing.columns:
        cols += ["longitude", "latitude"]
    return housing[cols]


if __name__ == "__main__":
    cleaned = clean_housing_mpls()
    print(f"[OK] Cleaned MPLS housing (Res permits) data: {len(cleaned)} records")
    print(f"Districts represented: {sorted(cleaned['district_id'].unique())}")
    print(cleaned["district_id"].value_counts())
