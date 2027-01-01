#!/bin/sh
# Stops the NEXORA that runs on this folder's data. It finishes its current jobs and saves first.
cd "$(dirname "$0")" || exit 1
exec node scripts/stop.mjs
