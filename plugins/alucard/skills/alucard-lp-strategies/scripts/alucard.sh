#!/usr/bin/env bash
# Calls the Alucard agent API. Usage: alucard.sh <format|pools|check|replay|research|verify|prepare|migrate> [request.json]
# The request is read from the file, or from stdin. ALUCARD_URL defaults to http://localhost:3000.
set -euo pipefail
BASE="${ALUCARD_URL:-http://localhost:3000}/api/v1"
cmd="${1:-}"
case "$cmd" in
  format) curl -sS "$BASE" ;;
  pools) curl -sS "$BASE/pools" ;;
  check | replay | research | verify | prepare | migrate)
    case "$cmd" in
      check) path=strategies/check ;; replay) path=strategies/replay ;; research) path=research ;;
      verify) path=research/verify ;; prepare) path=positions/prepare ;; migrate) path=positions/migrate ;;
    esac
    if [ -n "${2:-}" ]; then body="@$2"; else body="@-"; fi
    curl -sS -X POST "$BASE/$path" -H 'content-type: application/json' --data-binary "$body" ;;
  *) echo "usage: alucard.sh <format|pools|check|replay|research|verify|prepare|migrate> [request.json]" >&2; exit 2 ;;
esac
echo
