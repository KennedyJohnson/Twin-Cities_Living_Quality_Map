"""
Clean Building Permits data and assign districts via existing District Council column.
"""

import sys
from pathlib import Path as _BootstrapPath
sys.path.insert(0, str(_BootstrapPath(__file__).resolve().parent.parent))


import pandas as pd
from core.load import load_permits
from core.date_window import filter_recent_years

COMPARABLE_FOLDER_TYPES = {
    "Building Permit",
    "Mechanical Permit",
    "Plumbing/Gasfitting/Inside Water Piping",
    "Warm Air, Ventilation & General Sheet",
    "Demolition Permit",
}


def clean_permits(apply_window=True):
    """
    Clean permits data, using the existing 'District Council' column
    (already 1-17) as district_id.

    Returns:
        DataFrame with columns: permit_id (or index), district_id, date, Latitude, Longtitude
    """
    permits = load_permits()
    # Restricted to a shared recent-years window so this compares fairly
    # against Minneapolis's permit history - see core/date_window.py.
    # aggregate.py's combined build applies the shared-window bounds itself.
    if apply_window:
        permits = filter_recent_years(permits, "ISSUEDATE", epoch_ms=True)
    # Keep only permit categories Minneapolis's CCS_Permits feed also
    # contains (building/residential/commercial, plumbing, mechanical,
    # demolition). St. Paul's feed additionally includes electrical (~24% of
    # rows), fence, fire engineering, elevator, sign, and stucco permits,
    # which Minneapolis doesn't publish in this feed -- counting them
    # inflated St. Paul's permit rate and Opportunity index (2026-09 audit).
    if "FOLDER_TYPE" in permits.columns:
        permits = permits[permits["FOLDER_TYPE"].astype(str).str.strip().isin(COMPARABLE_FOLDER_TYPES)]

    # Ensure required columns exist
    required_cols = ["District Council", "Latitude", "Longtitude"]
    missing = [col for col in required_cols if col not in permits.columns]
    if missing:
        raise ValueError(f"Permits data missing columns: {missing}")

    # Filter for valid lat/long
    permits = permits.dropna(subset=["Latitude", "Longtitude"])

    # Use District Council column directly (already 1-17)
    permits["district_id"] = permits["District Council"]
    # Filter for valid district_id (1-17)
    permits = permits[(permits["district_id"] >= 1) & (permits["district_id"] <= 17)]

    return permits

if __name__ == "__main__":
    cleaned = clean_permits()
    print(f"[OK] Cleaned permits data: {len(cleaned)} records")
    print(f"Districts represented: {sorted(cleaned['district_id'].unique())}")
