/**
 * Append-Only Audit Log Module
 * Ground Rule: Every action is written to an append-only audit_log.
 * Ground Rule 6: Never place secrets, card data, or payment credentials into LLM context,
 * memory, or the audit log.
 */

const { getDatabase } = require('./connection');
const { scrubSensitiveData, logger } = require('../utils/logger');

const AUDIT_COLLECTION = 'audit_log';

/**
 * Appends an immutable audit entry to MongoDB
 *
 * @param {Object} entry
 * @param {string} entry.agent - 'agent_1_social' | 'agent_2_escalation' | 'operator_console' | 'system'
 * @param {string} entry.action - Action identifier e.g. 'POST_DRAFTED', 'ESCALATION_TRIGGERED', 'UNLOCK_FLAG_CHANGED'
 * @param {string} [entry.platform] - 'facebook' | 'instagram' | 'youtube' | 'tiktok' | 'console' | 'system'
 * @param {string} [entry.contactId] - Identifier of the contact (if applicable)
 * @param {any} [entry.input] - Input payload or trigger summary (scrubbed)
 * @param {any} [entry.output] - Output response or execution result (scrubbed)
 * @param {string} [entry.model] - LLM model name used (if any)
 * @param {number} [entry.confidence] - Confidence score 0.0 - 1.0 (if any)
 * @param {number} [entry.autonomyLevel] - 0, 1, or 2
 * @param {string} [entry.approvalStatus] - 'pending' | 'approved' | 'rejected' | 'auto_approved' | 'not_required'
 * @param {Object} [entry.metadata] - Additional contextual data
 */
async function recordAuditEvent(entry) {
  try {
    const db = getDatabase();
    const col = db.collection(AUDIT_COLLECTION);

    // Deep scrub all fields to strictly prevent secrets or card data from persisting
    const scrubbedInput = scrubSensitiveData(entry.input);
    const scrubbedOutput = scrubSensitiveData(entry.output);
    const scrubbedMetadata = scrubSensitiveData(entry.metadata || {});

    const auditDoc = {
      timestamp: new Date().toISOString(),
      agent: entry.agent || 'system',
      action: entry.action,
      platform: entry.platform || 'system',
      contactId: entry.contactId || null,
      input: scrubbedInput,
      output: scrubbedOutput,
      model: entry.model || null,
      confidence: entry.confidence !== undefined ? entry.confidence : null,
      autonomyLevel: entry.autonomyLevel !== undefined ? entry.autonomyLevel : null,
      approvalStatus: entry.approvalStatus || 'not_required',
      metadata: scrubbedMetadata
    };

    await col.insertOne(auditDoc);
    logger.audit(`AUDIT_RECORDED: ${entry.action}`, {
      agent: entry.agent,
      action: entry.action,
      platform: entry.platform,
      contactId: entry.contactId
    });

    return auditDoc;
  } catch (err) {
    // Audit failure must never fail silently
    logger.error('CRITICAL_AUDIT_LOG_WRITE_FAILURE', {
      error: err.message,
      intendedAction: entry.action
    });
    throw err;
  }
}

/**
 * Retrieve recent audit records for inspection / console reports
 */
async function getRecentAuditLogs(limit = 50, filter = {}) {
  const db = getDatabase();
  const col = db.collection(AUDIT_COLLECTION);
  const cursor = await col.find(filter);
  const results = await cursor.sort({ timestamp: -1 }).limit(limit).toArray();
  return results;
}

module.exports = {
  recordAuditEvent,
  getRecentAuditLogs,
  AUDIT_COLLECTION
};
