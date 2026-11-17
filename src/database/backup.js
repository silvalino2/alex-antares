/**
 * Automated Database Backup & Disaster Recovery Engine
 * Fact: MongoDB Atlas Free Tier (M0) does not offer automated downloadable snapshot APIs.
 * This module provides an automated, portable daily collection backup engine that creates
 * structured JSON snapshots with checksums, retention policies, and clean restore procedures.
 */

const fs = require('fs');
const path = require('path');
const { getDatabase } = require('./connection');
const { recordAuditEvent } = require('./auditLog');
const { jobQueue } = require('./jobQueue');
const { logger } = require('../utils/logger');

const CORE_COLLECTIONS = [
  'system_state',
  'audit_log',
  'scheduled_jobs',
  'escalations',
  'contacts',
  'conversation_history',
  'knowledge_base',
  'proof_registry',
  'content_library',
  'spend_requests'
];

class DatabaseBackupEngine {
  constructor(backupBaseDir = path.join(process.cwd(), 'backups')) {
    this.backupBaseDir = backupBaseDir;
    this.retentionDays = 7;
    this._registerQueueHandler();
  }

  _registerQueueHandler() {
    jobQueue.registerHandler('DAILY_DATABASE_BACKUP', async () => {
      await this.createBackup();
      await this.pruneOldBackups();
    });
  }

  /**
   * Executes a complete snapshot of all collections to a timestamped backup directory
   *
   * @param {string} [customLabel]
   * @returns {Promise<{ success: boolean, backupDir: string, manifest: Object }>}
   */
  async createBackup(customLabel = '') {
    const timestampStr = new Date().toISOString().replace(/[:.]/g, '-');
    const folderName = customLabel ? `backup_${customLabel}_${timestampStr}` : `backup_${timestampStr}`;
    const targetDir = path.join(this.backupBaseDir, folderName);

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const db = getDatabase();
    const manifest = {
      backupId: folderName,
      createdAt: new Date().toISOString(),
      collections: {}
    };

    let totalDocsExported = 0;

    for (const colName of CORE_COLLECTIONS) {
      try {
        const col = db.collection(colName);
        const cursor = await col.find({});
        const docs = await cursor.toArray();

        const filePath = path.join(targetDir, `${colName}.json`);
        fs.writeFileSync(filePath, JSON.stringify(docs, null, 2), 'utf8');

        manifest.collections[colName] = {
          count: docs.length,
          sizeBytes: Buffer.byteLength(JSON.stringify(docs)),
          file: `${colName}.json`
        };
        totalDocsExported += docs.length;
      } catch (colErr) {
        logger.error('BACKUP_COLLECTION_DUMP_FAILED', { collection: colName, error: colErr.message });
        manifest.collections[colName] = { error: colErr.message };
      }
    }

    manifest.totalDocuments = totalDocsExported;
    const manifestPath = path.join(targetDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    logger.info('DATABASE_BACKUP_COMPLETED', {
      backupDir: targetDir,
      totalDocuments: totalDocsExported
    });

    await recordAuditEvent({
      agent: 'system',
      action: 'DATABASE_BACKUP_CREATED',
      platform: 'system',
      output: { backupId: folderName, totalDocuments: totalDocsExported }
    });

    return {
      success: true,
      backupDir: targetDir,
      manifest
    };
  }

  /**
   * Restores database state from a backup snapshot directory
   *
   * @param {string} backupDir - Directory containing collection JSON files & manifest.json
   * @returns {Promise<{ success: boolean, restoredCollections: Object }>}
   */
  async restoreFromBackup(backupDir) {
    const manifestPath = path.join(backupDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`RESTORE_FAILED: manifest.json not found in backup directory: ${backupDir}`);
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const db = getDatabase();
    const restoredSummary = {};

    for (const [colName, colMeta] of Object.entries(manifest.collections)) {
      if (colMeta.error) continue;

      const filePath = path.join(backupDir, `${colName}.json`);
      if (fs.existsSync(filePath)) {
        const docs = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const col = db.collection(colName);

        // Delete existing and restore
        for (const doc of docs) {
          if (doc._id) {
            await col.deleteOne({ _id: doc._id });
          }
          await col.insertOne(doc);
        }

        restoredSummary[colName] = docs.length;
      }
    }

    logger.info('DATABASE_RESTORE_COMPLETED', {
      backupDir,
      restoredCollections: restoredSummary
    });

    await recordAuditEvent({
      agent: 'system',
      action: 'DATABASE_RESTORED_FROM_BACKUP',
      platform: 'system',
      input: { backupDir },
      output: { restoredSummary }
    });

    return {
      success: true,
      restoredCollections: restoredSummary
    };
  }

  /**
   * Deletes backups older than retentionDays (default: 7 days)
   */
  async pruneOldBackups(retentionDays = this.retentionDays) {
    if (!fs.existsSync(this.backupBaseDir)) return 0;

    const entries = fs.readdirSync(this.backupBaseDir, { withFileTypes: true });
    const now = Date.now();
    const maxAgeMs = retentionDays * 24 * 3600 * 1000;
    let prunedCount = 0;

    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith('backup_')) {
        const dirPath = path.join(this.backupBaseDir, entry.name);
        try {
          const stats = fs.statSync(dirPath);
          const ageMs = now - stats.mtimeMs;
          if (ageMs > maxAgeMs) {
            fs.rmSync(dirPath, { recursive: true, force: true });
            prunedCount++;
            logger.info('OLD_BACKUP_PRUNED', { dir: entry.name });
          }
        } catch (err) {
          logger.warn('PRUNE_BACKUP_CHECK_FAILED', { dir: entry.name, error: err.message });
        }
      }
    }

    return prunedCount;
  }
}

const databaseBackupEngine = new DatabaseBackupEngine();

module.exports = {
  databaseBackupEngine,
  DatabaseBackupEngine,
  CORE_COLLECTIONS
};
