#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
EVIDENCE_DIR="${1:?usage: run-supplement.sh <absolute evidence dir>}"
NODE_BIN="${NODE_BIN:-$(command -v node)}"
HOST_NETNS="$(readlink /proc/self/ns/net)"
EXECUTOR="${P2_EXECUTOR:-${USER:-admin}}"

cd "$ROOT"

exec env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp \
  unshare -Urn "$NODE_BIN" tests/p2-contract/run-supplement.mjs \
  --evidence-dir "$EVIDENCE_DIR" \
  --host-netns "$HOST_NETNS" \
  --isolation-command "unshare -Urn $NODE_BIN tests/p2-contract/run-supplement.mjs" \
  --env-clean-command "env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp" \
  --executor "$EXECUTOR"
