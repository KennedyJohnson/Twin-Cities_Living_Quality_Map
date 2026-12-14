# Twin Cities Living Quality Map

An interactive map that scores every St. Paul district (17) and Minneapolis community (11) from 0 to 100 on how livable it is, built from public data that refreshes automatically.

**Live site:** https://twin-cities-living-quality-map.ken-j.workers.dev/

[![Twin Cities Living Quality Map: coloring districts by different measures, opening a district and ranking districts with Find Your Match](media/demo.gif)](https://twin-cities-living-quality-map.ken-j.workers.dev/)

Full-quality video: [media/demo.mp4](media/demo.mp4)

## What it does
- Scores each area on five equally weighted parts: **Safety, Opportunity, Amenities & Services, Transportation, Economic Profile**.
- Scores are pooled across all 28 areas of both cities, so St. Paul and Minneapolis are directly comparable.
- Click a district for its rank and breakdown, or search an address / click a spot to score its 1-mile radius.
- **Find Your Match** lets you set your own weights; the URL saves the view so you can share it.
- A Python pipeline pulls fresh data every month (GitHub Actions) into JSON that a Next.js app on Cloudflare Workers reads.

## Run it locally
```bash
# Map (uses the data already in web/public/data)
cd web && npm install && npm run dev        # http://localhost:3000

# Pipeline tests
cd pipeline && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/python -m pytest tests/

# Rebuild all data (needs a free Census API key in pipeline/.env, see .env.example; takes a while)
cd pipeline && .venv/bin/python build.py && .venv/bin/python exports/export_all.py
```

## Data sources

- [City of St. Paul Open Data](https://information.stpaul.gov/) and [City of Minneapolis Open Data](https://opendata.minneapolismn.gov/) — crime, permits.
- [OpenStreetMap](https://www.openstreetmap.org/) via a monthly [Geofabrik](https://download.geofabrik.de/) Minnesota extract — amenities, transit, trails, the street network, and the named-place search index.
- [U.S. Census ACS 5-year estimates](https://www.census.gov/programs-surveys/acs) — income, rent, home value, poverty, homeownership, broadband, education, Gini inequality, vacancy, and commute fields.
- [MnDOT traffic data](https://www.dot.state.mn.us/traffic/data/) — traffic volumes and crashes.
- [CDC PLACES](https://www.cdc.gov/places/) — obesity, diabetes, asthma, and smoking prevalence.
- [FEMA National Risk Index](https://hazards.fema.gov/nri/) — natural hazard risk by tract.
- [Zillow Research](https://www.zillow.com/research/data/) — for-sale inventory. (Data provided by Zillow Group.)
- [Nominatim](https://nominatim.org/) — address search and reverse geocoding. Address searches are sent to Nominatim.
- Basemap tiles: [OpenFreeMap](https://openfreemap.org/) (© OpenFreeMap, © OpenMapTiles, © OpenStreetMap contributors), vector tiles drawn by [MapLibre GL](https://maplibre.org/) with [leaflet-maplibre-gl](https://github.com/maplibre/maplibre-gl-leaflet).

## License and attribution
Code is [MIT](LICENSE). Data is not covered by that license; each source keeps its own terms:
- **OpenStreetMap**: © OpenStreetMap contributors, under the [ODbL](https://www.openstreetmap.org/copyright). Files under `web/public/data/` and the houses table are derived from OpenStreetMap, © OpenStreetMap contributors, licensed ODbL 1.0. Derived layers must keep this attribution, which the map shows.
- **City of St. Paul / Minneapolis**: used under each city's open data terms.
- **Census ACS, CDC PLACES, MnDOT, FEMA**: public government data. This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.
- **Zillow Research**: [public research data](https://www.zillow.com/research/data/), subject to Zillow's terms of use. (Data provided by Zillow Group.)
- **OpenFreeMap basemap**: free and keyless, from [OpenFreeMap](https://openfreemap.org/) ([terms](https://openfreemap.org/)), credited in the map corner.

Not affiliated with or endorsed by the City of Minneapolis, City of St. Paul, the Metropolitan Council or Hennepin County.

Scores are analytical estimates for exploration only, not official ratings.

Similar tools: [Minnesota Compass](https://www.mncompass.org/) (regional indicators by neighborhood) and the [National Equity Atlas](https://nationalequityatlas.org/) (equity indicators by place).
