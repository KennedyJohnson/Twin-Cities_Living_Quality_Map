# Twin Cities Living Quality Map

Scores St. Paul's 17 districts + Minneapolis's 11 communities (and any 1-mile radius) 0-100. Python pipeline (`pipeline/`) → JSON in `web/public/data/` → Next.js + TypeScript (`web/`) on Cloudflare Workers via OpenNext. Not GitHub Pages.

## Commands
- Checks (also CI): `cd ~/Documents/Github/Twin-Cities_Living_Quality_Map && bash scripts/check.sh` — pipeline pytest, web lint and build; CI then runs Playwright e2e.
- Pipeline tests (no network/key): `cd ~/Documents/Github/Twin-Cities_Living_Quality_Map/pipeline && .venv/bin/python -m pytest tests/ -q` (venv missing? `python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt`)
- Post-build data gate: `cd ~/Documents/Github/Twin-Cities_Living_Quality_Map/pipeline && python validate_outputs.py` (runs in `refresh-data.yml` before commit)
- Web checks: `cd ~/Documents/Github/Twin-Cities_Living_Quality_Map/web && npm ci && npm run lint && npm run build && npx playwright test` (`npx playwright install chromium` if missing). Lint baseline: 0 errors, 36 warnings.
- Dev server: `cd ~/Documents/Github/Twin-Cities_Living_Quality_Map/web && npm run dev` → http://localhost:3000
- Visual check: `mobile-check http://localhost:3000`
- Deploy: push to main (`deploy-web.yml`, only when `web/**` changes).
- Full data rebuild (`build.py` + `exports/export_all.py`): needs `CENSUS_API_KEY`, network, a large OSM download, long run. Leave it to CI (`refresh-data.yml`, monthly); never run it for UI work. Local re-runs: `export PIPELINE_LOCAL_CACHE=1`.
- Search with `--exclude-dir={node_modules,.next,.open-next,.venv,.cache}` (minified bundles flood context).

## Committed by bots
- `web/public/data/**` and tracked CSVs in `pipeline/data/` (monthly refresh). `git pull --rebase` first. Regenerate, never hand-edit.

## Edit together
- New/changed metric: its cleaner in `pipeline/cleaners/`, `pipeline/config/weights.json`, `sources.json` AND `sources_mpls.json` (city parity), the export, and `web/lib/colorMetric.ts` + `web/lib/radiusScore.ts`.
- Any score/method change: update the About page (`web/app/about`) if users would notice.
- Analysis scripts in `pipeline/analysis/` (home_value_prediction, score_drivers, score_validation) are standalone, not in `build.py`; they write `results.json` and copy it into `web/public/data/`.

## Scoring rules (easy to break)
- Normalization is pooled across all 28 areas of both cities (`core/health_score.py` `compute_health_scores_combined`). Never add a metric only one city has: zero-filling or per-city normalization breaks comparability.
- Crime/permits use the shared trailing window in `core/date_window.py`; `aggregate_all_combined` filters both cities to the same start/end dates, ending at the earlier city's latest available record (St. Paul permits lag Minneapolis). Crash data is a frozen 2016-2021 MnDOT snapshot and is deliberately not windowed.
- Source load failures or missing/zero city metrics fail the build loudly; never zero-fill or silently exclude one city's source. `validate_outputs.py` checks completeness, index keys, radius baselines, trends, and analysis outputs before CI commits.
- Weights key `affordability` = the "Economic Profile" component (label renamed, key kept).
- `district_id` 1-17 = St. Paul, 101-111 = Minneapolis.
- Housing Production and Service Requests cleaners/exports are intentionally unused (not comparable across cities). Don't wire them back into the score.
- Cross-city cleaner filters are deliberate (St. Paul crime drops Proactive Police Visit/Community Event; MPLS crime drops duplicate NIBRS subsets/Shots Fired; permits limited to shared categories; MPLS permits deduped by `permitNumber`). Don't remove them.
- No ZIP geography anywhere; Zillow is fetched by ZIP and apportioned to districts.
- Home-value prediction is not part of the score (it barely beats a no-feature baseline).

## Supabase / secrets
- Secrets: `pipeline/.env` (`CENSUS_API_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`), `web/.env.local` (`NEXT_PUBLIC_*`). Never open, print or commit. Supabase and analytics no-op when unset; if a key is missing, skip that step and say so.
- GitHub secrets: those plus `REFRESH_PUSH_TOKEN`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `NEXT_PUBLIC_CF_BEACON_TOKEN`.
- Supabase project `wnzawjzruzvxwdmhjxcb`. Migrations in `supabase/migrations/` are applied by hand in the SQL Editor (tell Ken; don't assume they ran).
- `workers/supabase-keepalive/` is a separate Cloudflare cron Worker (deployed with `wrangler`, not by CI).

## Done when
- `bash scripts/check.sh` passes, and the map works at desktop and 375px with no horizontal scroll.
