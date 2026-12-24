#!/usr/bin/env bash
# Fast checks; CI runs this on every PR, then adds Playwright e2e.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
py="$(command -v python3)"
if [ -x "$root/pipeline/.venv/bin/python" ]; then py="$root/pipeline/.venv/bin/python"; fi
if ! "$py" -c "import pytest" >/dev/null 2>&1; then
  echo "pipeline deps missing: cd pipeline && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt" >&2
  exit 1
fi
(cd "$root/pipeline" && "$py" -m pytest tests/ -q)
# The same gate the data refresh runs before committing (catches zero-filled or missing city metrics).
(cd "$root/pipeline" && "$py" validate_outputs.py)
(cd "$root/web" && npm run lint && npm run build)
