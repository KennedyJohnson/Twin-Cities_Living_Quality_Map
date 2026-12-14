"""
Shared "recent years" date filter for count-based sources (crime, permits,
service requests, housing) that are otherwise compared directly between
St. Paul and Minneapolis.

Why this exists: without it, each city's raw record count reflects however
many years of history that particular ArcGIS/Socrata dataset happens to
carry - St. Paul's crime data went back to 2014 while Minneapolis's only
had real coverage from ~2019, and Minneapolis's 311 requests were fetched
from a single-year FeatureServer while St. Paul's spanned 2015-2025. A
longer history window inflates a city's per-capita rate independent of
anything actually happening on the ground, which breaks the pooled
cross-city normalization the health score relies on. Restricting both
cities to the same trailing window makes the comparison apples-to-apples.

The window also has to end at a date BOTH cities actually cover. St. Paul's
permit feed currently stops in mid-2025 while Minneapolis's runs to the
present; counting Minneapolis through 2026 and St. Paul only through mid-2025
would understate St. Paul's permit rate by ~40%. build.py therefore computes
a shared (start, end) date range per source from the two cities' data and
filters both cities to that exact range.
"""

import datetime
import pandas as pd

# Trailing years to include, starting Jan 1 of (current year - RECENT_YEARS).
# The end of the window is capped at the earliest last-available date across
# the cities being compared (see shared_window_bounds).
RECENT_YEARS = 3


def since_year():
    """First calendar year to include in the shared recent-years window."""
    return datetime.date.today().year - RECENT_YEARS


def parse_dates(df, date_col, epoch_ms=True):
    """Parse a date column to UTC timestamps, or return an all-NaT series if absent."""
    if date_col not in df.columns:
        return pd.Series(pd.NaT, index=df.index, dtype="datetime64[ns, UTC]")
    if epoch_ms:
        return pd.to_datetime(pd.to_numeric(df[date_col], errors="coerce"), unit="ms", errors="coerce", utc=True)
    return pd.to_datetime(df[date_col], errors="coerce", utc=True)


def filter_recent_years(df, date_col, epoch_ms=True, since=None, until=None):
    """
    Keep only rows whose date_col falls within the shared recent-years
    window (see module docstring). Rows with an unparseable date are
    dropped rather than kept, since we can't tell if they're in-window.

    Args:
        df: DataFrame to filter
        date_col: name of the date column
        epoch_ms: True if date_col holds epoch-millisecond integers
            (ArcGIS's usual date encoding), False for string/datetime dates
        since: override the cutoff year (defaults to since_year())
        until: optional inclusive end timestamp/date
    """
    if date_col not in df.columns or df.empty:
        return df

    cutoff = since if since is not None else since_year()
    parsed = parse_dates(df, date_col, epoch_ms=epoch_ms)
    mask = parsed.dt.year >= cutoff
    if until is not None:
        end = pd.Timestamp(until)
        if end.tzinfo is None:
            end = end.tz_localize("UTC")
        mask &= parsed <= end
    return df[mask]


def shared_window_bounds(dfs_by_city, date_cols, epoch_ms=True, since=None):
    """
    Common date range for cross-city comparisons: from Jan 1 of `since`
    (default since_year()) through the earliest last-available timestamp in
    any city's cleaned data for this source.

    Args:
        dfs_by_city: {city: cleaned DataFrame}
        date_cols: {city: date column name}
        epoch_ms: whether the date columns are epoch-ms integers
        since: override cutoff year

    Returns:
        (start, end) as timezone-aware UTC Timestamps
    """
    start = pd.Timestamp(year=since if since is not None else since_year(), month=1, day=1, tz="UTC")
    last_dates = {}
    for city, df in dfs_by_city.items():
        col = date_cols[city]
        parsed = parse_dates(df, col, epoch_ms=epoch_ms).dropna()
        if parsed.empty:
            raise ValueError(f"{city}: no parseable dates in {col} for shared window")
        last_dates[city] = parsed.max()
    end = min(last_dates.values())
    if end < start:
        raise ValueError(f"Shared window for source ends before it starts: {start.date()}..{end.date()}")
    return start, end


def filter_between(df, date_col, start, end, epoch_ms=True):
    """Keep rows with start <= date_col <= end (inclusive)."""
    if date_col not in df.columns or df.empty:
        return df
    parsed = parse_dates(df, date_col, epoch_ms=epoch_ms)
    return df[(parsed >= start) & (parsed <= end)]
