#!/usr/bin/env bash
set -euo pipefail

DATA_DIR=${PULSIGHT_DATA_DIR:-/Users/adam/system-dashboard/data}
OUT_DIR=${PULSIGHT_BACKUP_DIR:-/Users/adam/system-dashboard/backups}
DB=${DATA_DIR}/pulsight.db

mkdir -p "$OUT_DIR"

# Checkpoint WAL so backups can use .db only if desired
sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);" || true

TS=$(date +"%Y%m%d-%H%M%S")
cp "$DB" "$OUT_DIR/pulsight-$TS.db"

# If WAL/SHM exist, copy them too
[ -f "$DB-wal" ] && cp "$DB-wal" "$OUT_DIR/pulsight-$TS.db-wal"
[ -f "$DB-shm" ] && cp "$DB-shm" "$OUT_DIR/pulsight-$TS.db-shm"

echo "Backup created at $OUT_DIR/pulsight-$TS.db"
