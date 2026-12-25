/**
 * Agent 2: Personal Assistant & Escalation Engine
 * Victor's single point of contact for Alex Antares.
 * Handles urgency routing, multi-channel messaging, numbered options, and status tracking.
 */

const { getDatabase } = require('../../database/connection');
const { recordAuditEvent } = require('../../database/auditLog');
const { jobQueue } = require('../../database/jobQueue');
const { telegramChannel } = require('./channels/telegramChannel');
const { whatsappChannel } = require('./channels/whatsappChannel');
const { voiceEscalationManager } = require('./voiceDormant');
const { config } = require('../../config');
const { URGENCY_LEVELS, ESCALATION_STATUS } = require('../../config/constants');
const { logger } = require('../../utils/logger');

const { ObjectId } = require('mongodb');

// Escalation _id is stored as an ObjectId but handed out as a string; match both forms.
function idFilter(id) {
  const s = String(id);
  const ors = [{ _id: s }];
  if (ObjectId.isValid(s) && /^[a-f0-9]{24}$/i.test(s)) ors.push({ _id: new ObjectId(s) });
  return { $or: ors };
}


const ESCALATIONS_COLLECTION = 'escalations';

class EscalationEngine {
  constructor() {
    this._registerQueueHandlers();
  }

  _registerQueueHandlers() {
    // Background worker handler for unacknowledged escalation timeouts
    jobQueue.registerHandler('CHECK_UNACKNOWLEDGED_ESCALATION', async (payload) => {
      await this.handleUnacknowledgedTimeout(payload);
    });
  }

  /**
   * Formats an escalation into a clear, structured message with numbered action options
   */
  formatEscalationMessage({ id, title, summary, neededAction, options = [], urgency }) {
    const urgencyBadge = urgency === URGENCY_LEVELS.HIGH ? '🚨 [HIGH URGENCY]' :
                         urgency === URGENCY_LEVELS.MEDIUM ? '⚠️ [MEDIUM URGENCY]' : 'ℹ️ [LOW URGENCY]';

    let msg = `${urgencyBadge} *${title}*\n`;
    msg += `Ref ID: \`${id}\`\n\n`;
    msg += `*What happened:*\n${summary}\n\n`;
    msg += `*Action needed:*\n${neededAction}\n\n`;

    if (options.length > 0) {
      msg += `*Reply Options:*\n`;
      options.forEach((opt, idx) => {
        msg += `${idx + 1}. ${opt}\n`;
      });
      msg += `\n_Reply with "approve ${id}" or "reject ${id}" or the option number._`;
    }

    return msg;
  }

  /**
   * Creates a new escalation, notifies Victor, and schedules voice timeout timers
   *
   * @param {Object} params
   * @param {string} params.title - Short summary header
   * @param {string} params.summary - Description of event
   * @param {string} params.neededAction - Explicit requirement from Victor
   * @param {string[]} [params.options] - Numbered reply choices
   * @param {string} [params.urgency='medium'] - 'low' | 'medium' | 'high'
   * @param {string} [params.sourceAgent='system']
   * @param {string} [params.contactId]
   * @param {Object} [params.metadata]
   */
  async createEscalation(params) {
    const db = getDatabase();
    const col = db.collection(ESCALATIONS_COLLECTION);

    const urgency = params.urgency || URGENCY_LEVELS.MEDIUM;
    const defaultOptions = params.options || ['Approve', 'Reject', 'Modify / Inquire'];

    const escalationDoc = {
      title: params.title,
      summary: params.summary,
      neededAction: params.neededAction,
      options: defaultOptions,
      urgency,
      sourceAgent: params.sourceAgent || 'system',
      contactId: params.contactId || null,
      status: ESCALATION_STATUS.PENDING,
      callAttempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      metadata: params.metadata || {}
    };

    const insertResult = await col.insertOne(escalationDoc);
    const escalationId = insertResult.insertedId.toString();
    escalationDoc._id = escalationId;

    // 1. Audit Log the Escalation Trigger
    await recordAuditEvent({
      agent: 'agent_2_escalation',
      action: 'ESCALATION_CREATED',
      platform: 'console',
      contactId: params.contactId,
      input: { title: params.title, urgency },
      output: { escalationId, status: ESCALATION_STATUS.PENDING },
      metadata: { urgency, sourceAgent: params.sourceAgent }
    });

    // 2. Dispatch Immediate Free-Channel Messages (Telegram & WhatsApp)
    const formattedMessage = this.formatEscalationMessage({
      id: escalationId,
      title: params.title,
      summary: params.summary,
      neededAction: params.neededAction,
      options: defaultOptions,
      urgency
    });

    if (urgency !== URGENCY_LEVELS.LOW) {
      const channels = config.escalationChannels || ['telegram', 'whatsapp'];
      const dispatches = [];
      if (channels.includes('telegram')) {
        dispatches.push(telegramChannel.sendMessage({ text: formattedMessage }));
      }
      if (channels.includes('whatsapp')) {
        dispatches.push(whatsappChannel.sendMessage({ text: formattedMessage }));
      }
      await Promise.allSettled(dispatches);
    } else {
      logger.info('LOW_URGENCY_ESCALATION_QUEUED_FOR_DIGEST', { escalationId });
    }

    // 3. Schedule Unacknowledged Voice Escalation Timer
    if (urgency === URGENCY_LEVELS.MEDIUM) {
      // 60 minutes default timeout before voice escalation
      const delayMs = 60 * 60 * 1000;
      await jobQueue.enqueue('CHECK_UNACKNOWLEDGED_ESCALATION', {
        escalationId,
        attempt: 1
      }, { delayMs });
    } else if (urgency === URGENCY_LEVELS.HIGH) {
      // 15 minutes default timeout before high-urgency voice escalation
      const delayMs = 15 * 60 * 1000;
      await jobQueue.enqueue('CHECK_UNACKNOWLEDGED_ESCALATION', {
        escalationId,
        attempt: 1
      }, { delayMs });
    }

    return escalationDoc;
  }

  /**
   * Called when an unacknowledged timeout expires
   */
  async handleUnacknowledgedTimeout(payload) {
    const { escalationId, attempt = 1 } = payload;
    const db = getDatabase();
    const col = db.collection(ESCALATIONS_COLLECTION);
    const escalation = await col.findOne(idFilter(escalationId));

    if (!escalation) return;

    // If already acknowledged or resolved, do not call!
    if (escalation.status !== ESCALATION_STATUS.PENDING) {
      logger.info('TIMEOUT_IGNORED_ESCALATION_NOT_PENDING', {
        escalationId,
        status: escalation.status
      });
      return;
    }

    logger.warn('ESCALATION_UNACKNOWLEDGED_TRIGGERING_VOICE', {
      escalationId,
      urgency: escalation.urgency,
      attempt
    });

    const spokenText = `Alex Antares Alert. ${escalation.title}. Action needed: ${escalation.neededAction}. Please check Telegram console.`;

    const voiceResult = await voiceEscalationManager.triggerVoiceEscalation({
      escalationId,
      urgency: escalation.urgency,
      spokenSummary: spokenText,
      currentCallAttempt: attempt
    });

    await col.updateOne(
      idFilter(escalationId),
      {
        $set: {
          callAttempts: attempt,
          lastCallAt: new Date().toISOString(),
          status: voiceResult.unreached ? ESCALATION_STATUS.UNREACHED : ESCALATION_STATUS.PENDING
        }
      }
    );

    // If High Urgency and attempt 1, schedule one retry after 10 minutes if unreached
    if (escalation.urgency === URGENCY_LEVELS.HIGH && attempt === 1 && !voiceResult.unreached) {
      await jobQueue.enqueue('CHECK_UNACKNOWLEDGED_ESCALATION', {
        escalationId,
        attempt: 2
      }, { delayMs: 10 * 60 * 1000 });
    }
  }

  /**
   * Operator acknowledges the escalation
   */
  async acknowledge(escalationId, operatorNotes = 'Acknowledged by operator') {
    const db = getDatabase();
    const col = db.collection(ESCALATIONS_COLLECTION);

    const result = await col.updateOne(
      idFilter(escalationId),
      {
        $set: {
          status: ESCALATION_STATUS.ACKNOWLEDGED,
          acknowledgedAt: new Date().toISOString(),
          operatorNotes
        }
      }
    );

    if (result.matchedCount > 0) {
      await recordAuditEvent({
        agent: 'agent_2_escalation',
        action: 'ESCALATION_ACKNOWLEDGED',
        output: { escalationId, status: ESCALATION_STATUS.ACKNOWLEDGED }
      });
      return true;
    }
    return false;
  }

  /**
   * Operator resolves the escalation (and propagates approval/rejection to linked drafts)
   */
  async resolve(escalationId, resolutionOutcome = 'Resolved by operator') {
    const db = getDatabase();
    const col = db.collection(ESCALATIONS_COLLECTION);
    const existing = await col.findOne(idFilter(escalationId));
    if (!existing) return false;

    const result = await col.updateOne(
      idFilter(escalationId),
      {
        $set: {
          status: ESCALATION_STATUS.RESOLVED,
          resolvedAt: new Date().toISOString(),
          resolutionOutcome
        }
      }
    );

    if (result.matchedCount > 0) {
      // Propagate approval/rejection to linked content_library drafts if present
      const isApproved = /^approved/i.test(String(resolutionOutcome || ''));
      const isRejected = /^rejected/i.test(String(resolutionOutcome || ''));
      const draftIds = [
        ...(existing.metadata?.contentId ? [existing.metadata.contentId] : []),
        ...(Array.isArray(existing.metadata?.draftIds) ? existing.metadata.draftIds : [])
      ];

      if (draftIds.length > 0 && (isApproved || isRejected)) {
        try {
          const { contentLibrary } = require('../../memory/contentLibrary');
          for (const cid of draftIds) {
            if (isApproved) {
              await contentLibrary.approveDraft(cid, 'Victor (Escalation Approval)');
            } else if (isRejected) {
              await db.collection('content_library').updateOne(
                { contentId: cid },
                { $set: { status: 'archived', updatedAt: new Date().toISOString() } }
              );
            }
          }
        } catch (err) {
          logger.warn('ESCALATION_DRAFT_PROPAGATION_FAILED', { escalationId, error: err.message });
        }
      }

      await recordAuditEvent({
        agent: 'agent_2_escalation',
        action: 'ESCALATION_RESOLVED',
        output: { escalationId, resolutionOutcome, propagatedDrafts: draftIds.length }
      });
      return true;
    }
    return false;
  }

  async getPendingEscalations() {
    const db = getDatabase();
    const col = db.collection(ESCALATIONS_COLLECTION);
    return await (await col.find({ status: ESCALATION_STATUS.PENDING })).toArray();
  }

  async getEscalation(escalationId) {
    const db = getDatabase();
    const col = db.collection(ESCALATIONS_COLLECTION);
    return await col.findOne(idFilter(escalationId));
  }
}

const escalationEngine = new EscalationEngine();

module.exports = {
  EscalationEngine,
  escalationEngine,
  ESCALATIONS_COLLECTION
};
