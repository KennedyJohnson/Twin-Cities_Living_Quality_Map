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
City of St. Paul and City of Minneapolis open data (crime, permits), [OpenStreetMap](https://www.openstreetmap.org/) (amenities, transit, trails, streets), U.S. Census ACS, Zillow Research (for-sale inventory), FEMA National Risk Index, MnDOT (traffic, crashes), and CDC PLACES (chronic disease).

## License and attribution
Code is [MIT](LICENSE). Data is not covered by that license; each source keeps its own terms:
- **OpenStreetMap**: © OpenStreetMap contributors, under the [ODbL](https://www.openstreetmap.org/copyright). Derived layers must keep this attribution, which the map shows.
- **City of St. Paul / Minneapolis**: used under each city's open data terms.
- **Census ACS, CDC PLACES, MnDOT, FEMA**: public government data. This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.
- **Zillow Research**: [public research data](https://www.zillow.com/research/data/), subject to Zillow's terms of use.

Scores are analytical estimates for exploration only, not official ratings.
