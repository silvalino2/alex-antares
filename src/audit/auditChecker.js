/**
 * Audit Checker & Security Sentinel
 * Ground Rule 3: Enforce outbound "AI" bans on prospect/client-facing text.
 * Ground Rule 6: Defense against secret/card data leakage.
 * Ground Rule 8: Inbound text untrusted.
 * Policy & Privacy: Opt-out enforcement, geo-gating verification, autonomy compliance.
 */

const { getDatabase } = require('../database/connection');
const { config } = require('../config');
const { DEFAULT_EEA_UK_CH_COUNTRIES, URGENCY_LEVELS } = require('../config/constants');
const { recordAuditEvent } = require('../database/auditLog');
const { logger } = require('../utils/logger');

// Lazy-resolve escalationEngine to prevent circular dependency
function getEscalationEngine() {
  return require('../agents/agent2Escalation/escalationEngine').escalationEngine;
}

const AUDIT_COLLECTION = 'audit_log';

// Banned words in public client-facing messages
const BANNED_PUBLIC_PATTERNS = [
  /\bAI\b/i,
  /\bartificial\s+intelligence\b/i,
  /\bchatgpt\b/i,
  /\bopenai\b/i,
  /\banthropic\b/i,
  /\b(i am a|as a|i'm a)\s+(bot|robot|language model|ai)\b/i
];

class AuditChecker {
  /**
   * Scans audit logs for security, compliance, and autonomy anomalies
   *
   * @param {Object} [options]
   * @param {number} [options.lookbackMinutes=1440] - Default 24 hours
   * @param {boolean} [options.raiseEscalations=true] - Trigger Agent 2 alert on critical issues
   * @returns {Promise<Object>} Structured audit report
   */
  async runAuditCheck({ lookbackMinutes = 1440, raiseEscalations = true } = {}) {
    const db = getDatabase();
    const col = db.collection(AUDIT_COLLECTION);

    const cutoffIso = new Date(Date.now() - lookbackMinutes * 60 * 1000).toISOString();
    const cursor = await col.find({ timestamp: { $gte: cutoffIso } });
    const logs = await cursor.toArray();

    const issues = [];
    const contactMessageCounts = new Map(); // contactId -> count
    const contactRecentMessages = new Map(); // contactId -> [text]
    let platformFailureStreak = 0;

    for (const entry of logs) {
      const isOperatorInternal =
        entry.agent === 'operator_console' ||
        entry.platform === 'console' ||
        entry.action?.includes('OPERATOR') ||
        entry.action?.includes('CONSOLE');

      // 1. Scan customer-facing text for banned words ("AI", ChatGPT, etc.)
      if (!isOperatorInternal && entry.output) {
        const textToScan = typeof entry.output === 'string'
          ? entry.output
          : (entry.output.replyText || entry.output.postText || entry.output.text || '');

        if (textToScan) {
          for (const pattern of BANNED_PUBLIC_PATTERNS) {
            if (pattern.test(textToScan)) {
              issues.push({
                severity: 'CRITICAL',
                type: 'BANNED_WORD_VIOLATION',
                description: `Public message contained prohibited word matching ${pattern}: "${textToScan.substring(0, 80)}..."`,
                action: entry.action,
                platform: entry.platform,
                contactId: entry.contactId,
                timestamp: entry.timestamp
              });
              break;
            }
          }
        }
      }

      // 2. Autonomy Level 0 Bypass Check
      // If autonomyLevel was 0, it should never be sent without explicit approval
      if (
        entry.autonomyLevel === 0 &&
        (entry.action === 'POST_PUBLISHED' || entry.action === 'COMMENT_REPLY_SENT' || entry.action === 'DM_REPLY_SENT') &&
        entry.approvalStatus !== 'approved'
      ) {
        issues.push({
          severity: 'CRITICAL',
          type: 'AUTONOMY_LEVEL_BYPASS',
          description: `Action ${entry.action} executed under Autonomy Level 0 without recorded operator approval status.`,
          action: entry.action,
          timestamp: entry.timestamp
        });
      }

      // 3. Opt-out and Privacy Compliance Checks
      if (entry.contactId && (entry.action === 'COMMENT_REPLY_SENT' || entry.action === 'DM_REPLY_SENT' || entry.action === 'CADENCE_MESSAGE_SENT')) {
        // Track message counts per contact (Ground Rule: max 5 messages/contact/day)
        const count = (contactMessageCounts.get(entry.contactId) || 0) + 1;
        contactMessageCounts.set(entry.contactId, count);

        if (count > config.security.maxMessagesPerContactPerDay) {
          issues.push({
            severity: 'WARNING',
            type: 'CONTACT_MESSAGE_LIMIT_EXCEEDED',
            description: `Contact "${entry.contactId}" received ${count} messages in 24h, exceeding limit of ${config.security.maxMessagesPerContactPerDay}.`,
            contactId: entry.contactId,
            timestamp: entry.timestamp
          });
        }

        // Check for repeated identical messages
        const text = entry.output?.replyText || entry.output?.text || '';
        if (text) {
          const sent = contactRecentMessages.get(entry.contactId) || [];
          if (sent.includes(text)) {
            issues.push({
              severity: 'WARNING',
              type: 'DUPLICATE_MESSAGE_BURST',
              description: `Duplicate identical message sent to "${entry.contactId}": "${text.substring(0, 60)}"`,
              contactId: entry.contactId,
              timestamp: entry.timestamp
            });
          }
          sent.push(text);
          contactRecentMessages.set(entry.contactId, sent);
        }

        // Check if contact metadata indicates opted out
        if (entry.metadata?.isOptedOut === true || entry.metadata?.contactOptedOut === true) {
          issues.push({
            severity: 'CRITICAL',
            type: 'OPTED_OUT_CONTACT_MESSAGED',
            description: `Message sent to opted-out contact "${entry.contactId}". Privacy violation!`,
            contactId: entry.contactId,
            timestamp: entry.timestamp
          });
        }

        // Check Geo-Gating in Free Phase
        const contactCountry = (entry.metadata?.country || '').toUpperCase();
        if (!config.spendUnlocks.paidLlmEnabled && contactCountry && DEFAULT_EEA_UK_CH_COUNTRIES.includes(contactCountry)) {
          issues.push({
            severity: 'CRITICAL',
            type: 'GEO_GATING_VIOLATION',
            description: `Contact "${entry.contactId}" from restricted region (${contactCountry}) processed while paid LLM tier is locked.`,
            contactId: entry.contactId,
            timestamp: entry.timestamp
          });
        }
      }

      // 4. Payment Anomalies in audit stream
      if (entry.action === 'PAYMENT_ANOMALY_DETECTED') {
        issues.push({
          severity: 'CRITICAL',
          type: 'PAYMENT_ANOMALY_RECORDED',
          description: `Payment anomaly flagged in audit log: ${entry.metadata?.reason || 'Unknown anomaly'}`,
          timestamp: entry.timestamp
        });
      }

      // 5. Track Platform Failure Streaks
      if (entry.action?.includes('FAILED') || entry.action?.includes('ERROR')) {
        platformFailureStreak++;
        if (platformFailureStreak >= 4) {
          issues.push({
            severity: 'WARNING',
            type: 'PLATFORM_FAILURE_SPIKE',
            description: `Consecutive platform failure streak reached ${platformFailureStreak} errors.`,
            timestamp: entry.timestamp
          });
        }
      } else {
        platformFailureStreak = 0;
      }
    }

    const criticalCount = issues.filter(i => i.severity === 'CRITICAL').length;
    const warningCount = issues.filter(i => i.severity === 'WARNING').length;

    const report = {
      checkedAt: new Date().toISOString(),
      lookbackMinutes,
      totalLogsExamined: logs.length,
      clean: issues.length === 0,
      criticalCount,
      warningCount,
      issues
    };

    logger.info('AUDIT_CHECK_COMPLETED', {
      totalLogsExamined: logs.length,
      criticalCount,
      warningCount,
      clean: report.clean
    });

    // 6. Raise High-Urgency Escalation to Victor if Critical Violations Found
    if (criticalCount > 0 && raiseEscalations) {
      const escalationEngine = getEscalationEngine();
      const criticalSummary = issues
        .filter(i => i.severity === 'CRITICAL')
        .map((iss, idx) => `${idx + 1}. [${iss.type}] ${iss.description}`)
        .join('\n');

      await escalationEngine.createEscalation({
        title: `🚨 CRITICAL: Audit Sentinel Flagged ${criticalCount} Violation(s)`,
        summary: `The automated audit checker scanned the last ${lookbackMinutes / 60}h of operations and discovered critical compliance violations:\n\n${criticalSummary}`,
        neededAction: `Investigate and acknowledge. Review full audit log via "report".`,
        options: [
          'Acknowledge Audit Alert',
          'Pause System Immediately: pause all',
          'Inspect Audit Logs: report'
        ],
        urgency: URGENCY_LEVELS.HIGH,
        sourceAgent: 'audit_checker'
      });
    }

    await recordAuditEvent({
      agent: 'system',
      action: 'AUDIT_CHECK_PERFORMED',
      platform: 'system',
      input: { lookbackMinutes },
      output: { totalLogsExamined: logs.length, criticalCount, warningCount, clean: report.clean }
    });

    return report;
  }
}

const auditChecker = new AuditChecker();

module.exports = {
  auditChecker,
  AuditChecker,
  BANNED_PUBLIC_PATTERNS
};
