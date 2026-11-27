/**
 * Step 7 Test Suite: Audit Sentinel, Daily Digest, External Heartbeat & Backups
 * Verifies the final operational layer, automated reporting, compliance monitoring, and disaster recovery.
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { auditChecker } = require('../src/audit/auditChecker');
const { dailyDigest } = require('../src/audit/dailyDigest');
const { heartbeatMonitor } = require('../src/monitoring/heartbeat');
const { databaseBackupEngine } = require('../src/database/backup');
const { operatorConsole } = require('../src/console/operatorConsole');
const { createServer } = require('../src/server');

const { config } = require('../src/config');
const { resetInMemoryDatabase, getDatabase } = require('../src/database/connection');
const { initializeStateStore, setGlobalPause } = require('../src/database/stateStore');
const { recordAuditEvent } = require('../src/database/auditLog');
const { contactMemory, LEAD_STAGES } = require('../src/memory/contactMemory');
const { contentLibrary } = require('../src/memory/contentLibrary');
const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');

describe('Step 7: Audit Checker, Daily Digest, Heartbeat & Disaster Recovery', () => {
  const AUTHORIZED_SENDER = '99887766';
  const TEST_BACKUP_DIR = path.join(process.cwd(), 'backups_test_run');

  beforeEach(async () => {
    resetInMemoryDatabase();
    config.operator.telegramAllowedIds = [AUTHORIZED_SENDER];
    config.operator.apiKey = 'test_operator_key_step7';
    databaseBackupEngine.backupBaseDir = TEST_BACKUP_DIR;
    await initializeStateStore();
  });

  afterEach(() => {
    // Clean up test backup directory
    if (fs.existsSync(TEST_BACKUP_DIR)) {
      fs.rmSync(TEST_BACKUP_DIR, { recursive: true, force: true });
    }
  });

  describe('1. Audit Sentinel (Compliance, "AI"-Bans, Privacy & Autonomy)', () => {
    test('Flags customer-facing text containing banned "AI" word as CRITICAL violation', async () => {
      // Record an outbound comment reply that accidentally slipped an "AI" claim
      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'COMMENT_REPLY_SENT',
        platform: 'facebook',
        contactId: 'user_fb_01',
        output: { replyText: 'Our AI system helps hotels recover missed bookings.' }
      });

      const report = await auditChecker.runAuditCheck({ lookbackMinutes: 60, raiseEscalations: false });
      assert.equal(report.clean, false);
      assert.ok(report.criticalCount >= 1);

      const bannedWordIssue = report.issues.find(i => i.type === 'BANNED_WORD_VIOLATION');
      assert.ok(bannedWordIssue);
      assert.equal(bannedWordIssue.severity, 'CRITICAL');
      assert.match(bannedWordIssue.description, /prohibited word/);
    });

    test('Exempts operator console messages from "AI" word check', async () => {
      await recordAuditEvent({
        agent: 'operator_console',
        action: 'CONSOLE_COMMAND_PROCESSED',
        platform: 'console',
        output: { text: 'AI model parameters updated by operator.' }
      });

      const report = await auditChecker.runAuditCheck({ lookbackMinutes: 60, raiseEscalations: false });
      const bannedIssues = report.issues.filter(i => i.type === 'BANNED_WORD_VIOLATION');
      assert.equal(bannedIssues.length, 0);
    });

    test('Flags message sent to opted-out contact as CRITICAL privacy violation', async () => {
      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'DM_REPLY_SENT',
        platform: 'instagram',
        contactId: 'opted_out_prospect',
        output: { replyText: 'Here is our automated hospitality package details.' },
        metadata: { isOptedOut: true }
      });

      const report = await auditChecker.runAuditCheck({ lookbackMinutes: 60, raiseEscalations: false });
      const optOutIssue = report.issues.find(i => i.type === 'OPTED_OUT_CONTACT_MESSAGED');
      assert.ok(optOutIssue);
      assert.equal(optOutIssue.severity, 'CRITICAL');
    });

    test('Flags Autonomy Level 0 bypass (unapproved send) as CRITICAL violation', async () => {
      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'POST_PUBLISHED',
        platform: 'facebook',
        autonomyLevel: 0,
        approvalStatus: 'unapproved_bypass',
        output: { postText: 'Post sent directly without operator approval.' }
      });

      const report = await auditChecker.runAuditCheck({ lookbackMinutes: 60, raiseEscalations: false });
      const bypassIssue = report.issues.find(i => i.type === 'AUTONOMY_LEVEL_BYPASS');
      assert.ok(bypassIssue);
      assert.equal(bypassIssue.severity, 'CRITICAL');
    });

    test('Flags contact message frequency cap exceedance (> 5/day) as WARNING', async () => {
      config.security.maxMessagesPerContactPerDay = 3;

      for (let i = 0; i < 4; i++) {
        await recordAuditEvent({
          agent: 'agent_1_social',
          action: 'DM_REPLY_SENT',
          platform: 'facebook',
          contactId: 'chatty_hotel_gm',
          output: { replyText: `Follow up turn ${i + 1}` }
        });
      }

      const report = await auditChecker.runAuditCheck({ lookbackMinutes: 60, raiseEscalations: false });
      const capIssue = report.issues.find(i => i.type === 'CONTACT_MESSAGE_LIMIT_EXCEEDED');
      assert.ok(capIssue);
      assert.equal(capIssue.severity, 'WARNING');
    });

    test('Dispatches High-Urgency Escalation to Victor when critical violations are detected', async () => {
      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'COMMENT_REPLY_SENT',
        platform: 'facebook',
        contactId: 'user_fb_99',
        output: { replyText: 'Built with OpenAI and AI.' }
      });

      const report = await auditChecker.runAuditCheck({ lookbackMinutes: 60, raiseEscalations: true });
      assert.ok(report.criticalCount > 0);

      const pending = await escalationEngine.getPendingEscalations();
      const auditEscalation = pending.find(e => e.sourceAgent === 'audit_checker');
      assert.ok(auditEscalation);
      assert.equal(auditEscalation.urgency, 'high');
      assert.match(auditEscalation.title, /Audit Sentinel Flagged/);
    });
  });

  describe('2. Daily Operational Digest Engine (08:00 Africa/Lagos)', () => {
    test('calculateNext8AmLagos accurately computes 07:00 UTC (08:00 Lagos)', () => {
      // 05:00 UTC -> next is 07:00 UTC same day
      const morningDate = new Date(Date.UTC(2026, 10, 17, 5, 0, 0));
      const nextRunSameDay = dailyDigest.calculateNext8AmLagos(morningDate);
      assert.equal(nextRunSameDay.getUTCHours(), 7);
      assert.equal(nextRunSameDay.getUTCDate(), 17);

      // 10:00 UTC -> 07:00 UTC passed -> next is 07:00 UTC tomorrow
      const eveningDate = new Date(Date.UTC(2026, 10, 17, 10, 0, 0));
      const nextRunTomorrow = dailyDigest.calculateNext8AmLagos(eveningDate);
      assert.equal(nextRunTomorrow.getUTCHours(), 7);
      assert.equal(nextRunTomorrow.getUTCDate(), 18);
    });

    test('Compiles and formats complete daily digest report across all subsystems', async () => {
      // 1. Seed sample leads
      await contactMemory.upsertContact('lead_01', { leadStage: LEAD_STAGES.QUALIFIED, business: 'Grand Hotel' });
      await contactMemory.upsertContact('lead_02', { leadStage: LEAD_STAGES.PROPOSAL_SENT, business: 'Seaside Resort' });

      // 2. Seed published posts
      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'CONTENT_PUBLISHED',
        platform: 'facebook',
        output: { contentId: 'cnt_01' }
      });

      // 3. Compile report
      const report = await dailyDigest.compileDigestReport(24);
      assert.equal(report.postsPublishedCount, 1);
      assert.equal(report.leadsPipeline.total, 2);
      assert.equal(report.leadsPipeline.qualified, 1);
      assert.equal(report.leadsPipeline.proposal_sent, 1);

      // 4. Format Message
      const formatted = dailyDigest.formatDigestMessage(report);
      assert.match(formatted, /Alex Antares — Daily Operational Digest/);
      assert.match(formatted, /Posts Published \(24h\): \*1\*/);
      assert.match(formatted, /Total Pipeline Leads: \*2\*/);
      assert.match(formatted, /Phase 0/);
    });

    test('Dispatches daily digest to operator Telegram and schedules next 08:00 run', async () => {
      const result = await dailyDigest.dispatchDailyDigest({ chatId: AUTHORIZED_SENDER });
      assert.equal(result.success, true);
      assert.ok(result.nextRunAt);
      assert.match(result.formattedMessage, /Daily Operational Digest/);
    });
  });

  describe('3. External Heartbeat & Health Monitoring', () => {
    test('getComprehensiveHealth returns healthy report when all subsystems nominal', async () => {
      const health = await heartbeatMonitor.getComprehensiveHealth();
      assert.equal(health.status, 'healthy');
      assert.equal(health.service, 'antares-ops');
      assert.equal(health.database.status, 'connected');
      assert.ok(health.memory.heapUsedMb > 0);
      assert.equal(health.systemPaused, false);
    });

    test('getComprehensiveHealth returns degraded status when global pause engaged', async () => {
      await setGlobalPause(true, 'Test pause');
      const health = await heartbeatMonitor.getComprehensiveHealth();
      assert.equal(health.status, 'degraded');
      assert.equal(health.systemPaused, true);
    });

    test('sendExternalHeartbeatPing handles missing or invalid URLs gracefully', async () => {
      const resMissing = await heartbeatMonitor.sendExternalHeartbeatPing('');
      assert.equal(resMissing.success, false);
      assert.equal(resMissing.error, 'NO_PING_URL_CONFIGURED');
    });
  });

  describe('4. Automated Database Backup & Disaster Recovery', () => {
    test('createBackup snapshots all 10 core collections with manifest.json', async () => {
      // Seed data into collections
      await contactMemory.upsertContact('backup_test_contact', { name: 'Hotel Owner', country: 'US' });
      await recordAuditEvent({ agent: 'system', action: 'TEST_AUDIT_LOG_ENTRY' });

      const backupResult = await databaseBackupEngine.createBackup('unit_test');
      assert.equal(backupResult.success, true);
      assert.ok(fs.existsSync(backupResult.backupDir));

      const manifestPath = path.join(backupResult.backupDir, 'manifest.json');
      assert.ok(fs.existsSync(manifestPath));

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      assert.ok(manifest.totalDocuments >= 2);
      assert.ok(manifest.collections.contacts);
      assert.ok(manifest.collections.audit_log);

      // Verify individual collection JSON files exist
      assert.ok(fs.existsSync(path.join(backupResult.backupDir, 'contacts.json')));
      assert.ok(fs.existsSync(path.join(backupResult.backupDir, 'audit_log.json')));
    });

    test('restoreFromBackup successfully restores state from snapshot archive', async () => {
      // 1. Seed initial contact
      await contactMemory.upsertContact('contact_to_restore', { name: 'Victor Original Lead' });

      // 2. Backup state
      const backupResult = await databaseBackupEngine.createBackup('pre_disaster');

      // 3. Simulate disaster (erase collection)
      const db = getDatabase();
      await db.collection('contacts').deleteOne({ contactId: 'contact_to_restore' });
      const contactAfterDisaster = await contactMemory.getContact('contact_to_restore');
      assert.equal(contactAfterDisaster, null);

      // 4. Restore from backup
      const restoreResult = await databaseBackupEngine.restoreFromBackup(backupResult.backupDir);
      assert.equal(restoreResult.success, true);
      assert.ok(restoreResult.restoredCollections.contacts >= 1);

      // 5. Verify restored document
      const restored = await contactMemory.getContact('contact_to_restore');
      assert.ok(restored);
      assert.equal(restored.name, 'Victor Original Lead');
    });

    test('pruneOldBackups removes backup directories older than retention threshold', async () => {
      const oldBackupDir = path.join(TEST_BACKUP_DIR, 'backup_old_test');
      fs.mkdirSync(oldBackupDir, { recursive: true });

      // Age the directory by 10 days
      const tenDaysAgo = Date.now() - 10 * 24 * 3600 * 1000;
      fs.utimesSync(oldBackupDir, new Date(tenDaysAgo), new Date(tenDaysAgo));

      const pruned = await databaseBackupEngine.pruneOldBackups(7);
      assert.equal(pruned, 1);
      assert.equal(fs.existsSync(oldBackupDir), false);
    });
  });

  describe('5. Operator Console Commands (/digest, /audit, /backup)', () => {
    test('/digest command returns full operational summary to operator', async () => {
      const res = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: '/digest',
        channel: 'telegram'
      });
      assert.equal(res.success, true);
      assert.match(res.reply, /Daily Operational Digest/);
      assert.match(res.reply, /Social & Content/);
    });

    test('/audit command returns audit sentinel scan results', async () => {
      const res = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: '/audit 24',
        channel: 'telegram'
      });
      assert.equal(res.success, true);
      assert.match(res.reply, /Audit Sentinel Report/);
    });

    test('/backup command triggers snapshot and reports backup ID', async () => {
      const res = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: '/backup',
        channel: 'telegram'
      });
      assert.equal(res.success, true);
      assert.match(res.reply, /Database Backup Completed/);
      assert.match(res.reply, /Documents Backed Up/);
    });
  });

  describe('6. Express Server Monitoring & Diagnostic Endpoints', () => {
    test('GET /health returns 200 and comprehensive diagnostic payload', async () => {
      const app = createServer();
      const server = app.listen(0);
      const port = server.address().port;

      try {
        const response = await fetch(`http://localhost:${port}/health`);
        assert.equal(response.status, 200);
        const data = await response.json();
        assert.equal(data.service, 'antares-ops');
        assert.equal(data.database.status, 'connected');
      } finally {
        server.close();
      }
    });

    test('POST /api/digest/trigger requires valid Bearer authentication', async () => {
      const app = createServer();
      const server = app.listen(0);
      const port = server.address().port;

      try {
        // Without auth -> 401
        const unauthRes = await fetch(`http://localhost:${port}/api/digest/trigger`, {
          method: 'POST'
        });
        assert.equal(unauthRes.status, 401);

        // With valid auth -> 200
        const authRes = await fetch(`http://localhost:${port}/api/digest/trigger`, {
          method: 'POST',
          headers: { authorization: 'Bearer test_operator_key_step7' }
        });
        assert.equal(authRes.status, 200);
        const data = await authRes.json();
        assert.equal(data.success, true);
      } finally {
        server.close();
      }
    });
  });
});
