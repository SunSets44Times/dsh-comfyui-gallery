#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "Starting ComfyUI Gallery v2 (Standalone Web App) on http://127.0.0.1:8789 ..."
exec node --no-warnings=ExperimentalWarning server/standalone.mjs
