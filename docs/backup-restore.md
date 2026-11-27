# Alex Antares — Disaster Recovery & Backup Guide

This document defines the automated daily backup process and step-by-step disaster recovery procedure for Alex Antares.

---

## 1. Verified Infrastructure Realities (MongoDB Atlas Free Tier M0)

- **Continuous Cloud Backups**: `VERIFY: Not available on MongoDB Atlas M0`. Automated downloadable point-in-time snapshots are exclusively a paid feature of Atlas M10+ tiers.
- **Application-Level Snapshotting**: Alex Antares implements an automated, pure-Node backup engine located at `src/database/backup.js`.
- **Durability**: Backups export all 10 core system collections into structured JSON documents paired with a cryptographic manifest.
- **Retention**: Retains the last 7 daily backup directories automatically, pruning older snapshots.

---

## 2. Core Collections Backed Up

1. `system_state` — Global kill switches, platform pauses, spend unlock flags.
2. `audit_log` — Immutable append-only audit trail.
3. `scheduled_jobs` — Persistent job queue, delayed cadence timers, timeouts.
4. `escalations` — Agent 2 operational escalation records and resolution states.
5. `contacts` — Lead pipeline records, stated needs, objections, global opt-out flags.
6. `conversation_history` — Turn-by-turn conversation contexts and rolling summaries.
7. `knowledge_base` — Hospitality business facts, FAQ answers, approved outcomes.
8. `proof_registry` — Verified real proof assets (preventing any fabrication).
9. `content_library` — Approved and pending social media content inventory.
10. `spend_requests` — Financial proposals, 6-digit approval codes, receipts.

---

## 3. Automated Daily Backup Schedule

The backup engine is registered as a background worker in `src/database/jobQueue.js`:
- **Job Name**: `DAILY_DATABASE_BACKUP`
- **Schedule**: Executes daily at 02:00 `Africa/Lagos`.
- **Destination**: `./backups/backup_YYYY-MM-DDTHH-mm-ss/`
- **Output**:
  - Individual JSON files for each collection (`contacts.json`, `audit_log.json`, etc.)
  - `manifest.json` detailing timestamp, document counts, and payload sizes.

---

## 4. On-Demand Manual Backup Execution

To trigger an immediate backup via Node:

```bash
node -e "const { databaseBackupEngine } = require('./src/database/backup'); databaseBackupEngine.createBackup('manual_operator').then(console.log);"
```

---

## 5. Step-by-Step Disaster Recovery / Restore Procedure

If the host server is completely destroyed, or if MongoDB Atlas state is corrupted:

### Step 1: Provision Clean Server & Restore Environment
1. Clone the repository to the new machine:
   ```bash
   git clone <repo-url> antares-ops
   cd antares-ops
   npm install
   ```
2. Restore `.env` from your offline password manager / secrets vault. Ensure `MONGODB_URI` points to your Atlas cluster.

### Step 2: Locate the Latest Backup Snapshot
Backups are archived in the `./backups/` directory. Identify the latest backup directory:
```bash
ls -la backups/
# Example: backups/backup_2026-11-17T02-00-00/
```

### Step 3: Run the Restore Script
Run the automated restore utility passing the path to the chosen backup directory:

```bash
node -e "const { databaseBackupEngine } = require('./src/database/backup'); databaseBackupEngine.restoreFromBackup('./backups/backup_2026-11-17T02-00-00').then(console.log);"
```

### Step 4: Verify Restored State
Check system health and document counts:
```bash
# Verify health endpoint
node -e "const { heartbeatMonitor } = require('./src/monitoring/heartbeat'); heartbeatMonitor.getComprehensiveHealth().then(console.log);"
```
Or start the server and run `/status` or `/caps` from Telegram.
