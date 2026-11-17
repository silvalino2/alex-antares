/**
 * Lead Follow-Up Cadence Engine (Agent 1)
 * Manages automated or draft-first follow-up sequences on buying intent.
 * Cadence: Day 1 (24h), Day 3 (72h), Day 7 (168h).
 * Strict Stop Conditions: Opt-out, negative reply, or conversion.
 */

const { contactMemory, LEAD_STAGES } = require('../../memory/contactMemory');
const { jobQueue } = require('../../database/jobQueue');
const { validateOutboundText } = require('../../security/validator');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');
const { AUTONOMY_LEVELS, URGENCY_LEVELS } = require('../../config/constants');

// Lazy load escalationEngine to prevent circular dependency
function getEscalationEngine() {
  return require('../agent2Escalation/escalationEngine').escalationEngine;
}

const DEFAULT_CADENCE_STEPS = [
  {
    step: 1,
    delayHours: 24, // Day 1
    template: 'Hi! Victor here from Antares. Following up on your inquiry about automated guest messaging. Would you like to review our 2-minute hospitality system walkthrough?'
  },
  {
    step: 2,
    delayHours: 72, // Day 3
    template: 'Hello! Checking in—many boutique hotels we speak with lose 3+ hours daily to repetitive guest check-in calls. We can share a customized estimate of hours saved for your room count.'
  },
  {
    step: 3,
    delayHours: 168, // Day 7
    template: 'Hi there, final note regarding automated guest communication for your property. If you would like Victor to walk through a live demo when you are ready, feel free to reply anytime.'
  }
];

// Patterns indicating negative reply or intent to stop
const NEGATIVE_REPLY_PATTERNS = [
  /not\s+interested/i,
  /no\s+thanks/i,
  /stop\s+(messaging|emailing|contacting)/i,
  /don't\s+contact/i,
  /leave\s+me\s+alone/i,
  /unsubscribe/i
];

// Patterns indicating conversion / qualification
const CONVERSION_PATTERNS = [
  /let's\s+(schedule|talk|meet|book)/i,
  /send\s+(contract|proposal|agreement|pricing\s+doc)/i,
  /ready\s+to\s+(start|deploy|sign)/i,
  /call\s+me\s+at/i
];

class CadenceEngine {
  constructor(options = {}) {
    this.steps = options.steps || DEFAULT_CADENCE_STEPS;
    this._registerQueueHandler();
  }

  _registerQueueHandler() {
    jobQueue.registerHandler('EXECUTE_LEAD_CADENCE_STEP', async (payload) => {
      await this.executeCadenceStep(payload);
    });
  }

  /**
   * Enrolls a new buying-intent lead into the multi-touch cadence
   */
  async enrollContactInCadence({ contactId, platform, initialInquiry }) {
    if (!contactId) return null;

    logger.info('ENROLLING_LEAD_IN_CADENCE', { contactId, platform });

    // Schedule Step 1 (Day 1)
    const firstStep = this.steps[0];
    const delayMs = firstStep.delayHours * 60 * 60 * 1000;

    const jobId = await jobQueue.enqueue('EXECUTE_LEAD_CADENCE_STEP', {
      contactId,
      platform,
      stepIndex: 0
    }, { delayMs });

    await recordAuditEvent({
      agent: 'agent_1_social',
      action: 'LEAD_ENROLLED_IN_CADENCE',
      contactId,
      platform,
      output: { initialStep: 1, scheduledInHours: firstStep.delayHours, jobId }
    });

    return { enrolled: true, contactId, nextStep: 1, delayHours: firstStep.delayHours };
  }

  /**
   * Evaluates inbound reply against stop conditions
   *
   * @param {string} contactId
   * @param {string} replyText
   * @returns {Promise<{ stopCadence: boolean, reason?: string, newStage?: string }>}
   */
  async checkInboundStopConditions(contactId, replyText) {
    if (!replyText) return { stopCadence: false };

    // 1. Opt-out check
    if (/stop|unsubscribe|opt\s*out/i.test(replyText)) {
      await contactMemory.setOptOut(contactId, 'Contact opted out via inbound message');
      return { stopCadence: true, reason: 'OPT_OUT_HONORED', newStage: LEAD_STAGES.OPTED_OUT };
    }

    // 2. Negative reply check
    for (const pat of NEGATIVE_REPLY_PATTERNS) {
      if (pat.test(replyText)) {
        await contactMemory.upsertContact(contactId, {
          leadStage: LEAD_STAGES.CLOSED_LOST,
          notes: `Cadence stopped: Contact replied "${replyText}"`
        });
        logger.info('CADENCE_STOPPED_NEGATIVE_REPLY', { contactId, replyText });
        return { stopCadence: true, reason: 'NEGATIVE_REPLY_RECEIVED', newStage: LEAD_STAGES.CLOSED_LOST };
      }
    }

    // 3. Conversion check
    for (const pat of CONVERSION_PATTERNS) {
      if (pat.test(replyText)) {
        await contactMemory.upsertContact(contactId, {
          leadStage: LEAD_STAGES.PROPOSAL_SENT,
          notes: `Cadence converted: Contact requested call/proposal: "${replyText}"`
        });
        logger.info('CADENCE_STOPPED_CONVERSION', { contactId, replyText });
        return { stopCadence: true, reason: 'LEAD_CONVERTED', newStage: LEAD_STAGES.PROPOSAL_SENT };
      }
    }

    return { stopCadence: false };
  }

  /**
   * Executes or proposes a cadence step
   */
  async executeCadenceStep(payload) {
    const { contactId, platform, stepIndex = 0 } = payload;
    const stepConfig = this.steps[stepIndex];
    if (!stepConfig) return;

    // 1. Verify Stop Conditions
    const contact = await contactMemory.getContact(contactId);
    if (!contact) {
      logger.warn('CADENCE_ABORTED_CONTACT_NOT_FOUND', { contactId });
      return;
    }

    if (contact.optOut) {
      logger.info('CADENCE_STEP_SUPPRESSED_OPTED_OUT', { contactId });
      return;
    }

    if (contact.leadStage === LEAD_STAGES.CLOSED_WON ||
        contact.leadStage === LEAD_STAGES.CLOSED_LOST ||
        contact.leadStage === LEAD_STAGES.OPTED_OUT) {
      logger.info('CADENCE_STEP_SUPPRESSED_TERMINAL_STAGE', { contactId, stage: contact.leadStage });
      return;
    }

    // 2. Validate Outbound Copy
    const validated = validateOutboundText(stepConfig.template, { isOperatorMessage: false });
    const messageToSend = validated.sanitizedText;

    // 3. Autonomy Level 0 (Draft-First): Propose follow-up to Victor
    const escalationEngine = getEscalationEngine();
    if (escalationEngine) {
      await escalationEngine.createEscalation({
        title: `Follow-Up Cadence (Step ${stepConfig.step}/3) for @${contactId}`,
        summary: `Target: @${contactId} (${contact.business || 'Hospitality Lead'})\nFollow-Up Message:\n"${messageToSend}"`,
        neededAction: 'Approve sending this follow-up message',
        options: [
          'Approve and send follow-up',
          'Edit follow-up text',
          'Cancel further cadence for this lead'
        ],
        urgency: URGENCY_LEVELS.LOW,
        sourceAgent: 'agent_1_social',
        contactId,
        metadata: {
          step: stepConfig.step,
          platform,
          proposedMessage: messageToSend
        }
      });
    }

    // 4. Schedule Next Step in Cadence if available
    const nextIndex = stepIndex + 1;
    if (nextIndex < this.steps.length) {
      const nextStepConfig = this.steps[nextIndex];
      const delayMs = (nextStepConfig.delayHours - stepConfig.delayHours) * 60 * 60 * 1000;

      await jobQueue.enqueue('EXECUTE_LEAD_CADENCE_STEP', {
        contactId,
        platform,
        stepIndex: nextIndex
      }, { delayMs: Math.max(delayMs, 5000) });
    }
  }
}

const cadenceEngine = new CadenceEngine();

module.exports = {
  CadenceEngine,
  cadenceEngine,
  DEFAULT_CADENCE_STEPS,
  NEGATIVE_REPLY_PATTERNS,
  CONVERSION_PATTERNS
};
