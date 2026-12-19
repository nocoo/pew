#!/bin/bash
# Parallel TypeScript type checking for all packages
# Properly captures exit codes from all background processes

set -e

PIDS=()
RESULTS=()

# Start all bun check processes in background
bun check --no-script -p packages/core/tsconfig.json &
PIDS+=($!)

bun check --no-script -p packages/cli/tsconfig.json &
PIDS+=($!)

bun run --cwd packages/web typecheck &
PIDS+=($!)

bun check --no-script -p packages/worker/tsconfig.json &
PIDS+=($!)

bun check --no-script -p packages/worker-read/tsconfig.json &
PIDS+=($!)

# Wait for each process and collect exit codes
EXIT_CODE=0
for PID in "${PIDS[@]}"; do
  wait $PID || EXIT_CODE=1
done

bun check --no-script -p tsconfig.e2e.json || EXIT_CODE=1

exit $EXIT_CODE
