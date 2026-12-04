#!/usr/bin/env bash
# Calls the Alucard agent API. Usage: alucard.sh <format|pools|check|replay|research|verify|prepare|migrate|playbook|switch> [request.json]
#        alucard.sh vault <address>   (read a playbook vault)
# The request is read from the file, or from stdin. ALUCARD_URL defaults to http://localhost:3000.
set -euo pipefail
BASE="${ALUCARD_URL:-http://localhost:3000}/api/v1"
cmd="${1:-}"
case "$cmd" in
  format) curl -sS "$BASE" ;;
  pools) curl -sS "$BASE/pools" ;;
  vault) curl -sS "$BASE/playbooks/${2:?usage: alucard.sh vault <address>}" ;;
  check | replay | research | verify | prepare | migrate | playbook | switch)
    case "$cmd" in
      check) path=strategies/check ;; replay) path=strategies/replay ;; research) path=research ;;
      verify) path=research/verify ;; prepare) path=positions/prepare ;; migrate) path=positions/migrate ;;
      playbook) path=playbooks/prepare ;; switch) path=playbooks/switch ;;
    esac
    if [ -n "${2:-}" ]; then body="@$2"; else body="@-"; fi
    curl -sS -X POST "$BASE/$path" -H 'content-type: application/json' --data-binary "$body" ;;
  *) echo "usage: alucard.sh <format|pools|check|replay|research|verify|prepare|migrate|playbook|switch> [request.json]" >&2; exit 2 ;;
esac
echo
