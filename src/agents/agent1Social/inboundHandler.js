/**
 * Agent 1: Inbound Comment & DM Processor
 * Enforces untrusted data isolation, classification, autonomy routing,
 * outbound "AI" validation, and lead cadence enrollment.
 */

const { messageClassifier, MESSAGE_CATEGORIES } = require('./classifier');
const { autonomyRouter } = require('./autonomyRouter');
const { conversationMemory } = require('../../memory/conversationMemory');
const { contactMemory, LEAD_STAGES } = require('../../memory/contactMemory');
const { knowledgeBase } = require('../../memory/knowledgeBase');
const { operatorMemory } = require('../../memory/operatorMemory');
const { validateOutboundText } = require('../../security/validator');
const { wrapUntrustedInput } = require('../../security/promptDefense');
const { AUTONOMY_LEVELS, URGENCY_LEVELS } = require('../../config/constants');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');

// Lazy load escalationEngine and cadenceEngine to prevent circular dependency
function getEscalationEngine() {
  return require('../agent2Escalation/escalationEngine').escalationEngine;
}
function getCadenceEngine() {
  return require('./cadenceEngine').cadenceEngine;
}

class InboundHandler {
  /**
   * Processes an incoming interaction (Comment or Direct Message)
   *
   * @param {Object} params
   * @param {string} params.platform - 'facebook' | 'instagram' | 'youtube' | 'tiktok'
   * @param {'comment'|'dm'} params.interactionType
   * @param {string} params.contactId - User handle or platform ID
   * @param {string} params.text - Raw text received from external user
   * @param {string} [params.commentId]
   * @param {string} [params.threadId]
   * @returns {Promise<{ handled: boolean, action: string, replyText?: string, escalationId?: string, draftId?: string }>}
   */
  async processInboundMessage({ platform, interactionType, contactId, text, commentId, threadId }) {
    if (!text || !contactId) {
      throw new Error('contactId and text are required for inbound processing');
    }

    const normPlatform = (platform || 'facebook').toLowerCase();
    logger.info('INBOUND_INTERACTION_RECEIVED', {
      platform: normPlatform,
      interactionType,
      contactId,
      preview: text.substring(0, 50)
    });

    // 1. Isolate untrusted external input (Strict Prompt Defense)
    const isolatedInput = wrapUntrustedInput(text, `${normPlatform.toUpperCase()}_${interactionType.toUpperCase()}`);

    // 2. Append to Conversation History
    await conversationMemory.appendMessage({
      contactId,
      platform: normPlatform,
      role: 'contact',
      text
    });

    // 3. Upsert Contact Profile
    const contact = await contactMemory.upsertContact(contactId);

    // 4. Opt-Out Check: If contact previously opted out, suppress automated engagement
    if (contact.optOut) {
      logger.warn('INBOUND_IGNORED_CONTACT_OPTED_OUT', { contactId });
      return { handled: true, action: 'SUPPRESSED_CONTACT_OPTED_OUT' };
    }

    // 5. Classify Inbound Message
    const classification = messageClassifier.classify(text, { platform: normPlatform, contactId });

    // 6. Determine Effective Autonomy Level (Level 0, Level 1, or Level 2)
    const autonomyCheck = autonomyRouter.getEffectiveAutonomyLevel({
      platform: normPlatform,
      category: classification.category,
      confidence: classification.confidence
    });

    logger.info('INBOUND_CLASSIFIED_AND_ROUTED', {
      category: classification.category,
      confidence: classification.confidence,
      autonomyLevel: autonomyCheck.effectiveLevel,
      ruleReason: autonomyCheck.ruleReason
    });

    // 7. Route based on Autonomy Level

    // --- LEVEL 2: ESCALATE (Complaints, Abuse, Low Confidence, Security Threats) ---
    if (autonomyCheck.effectiveLevel === AUTONOMY_LEVELS.LEVEL_2_ESCALATE) {
      const escalationEngine = getEscalationEngine();
      const isUrgent = classification.category === MESSAGE_CATEGORIES.COMPLAINT ||
                       classification.category === MESSAGE_CATEGORIES.ABUSE ||
                       classification.isSecurityThreat;

      const escalationDoc = await escalationEngine.createEscalation({
        title: `[${classification.category.toUpperCase()}] from @${contactId} on ${normPlatform}`,
        summary: `Inbound ${interactionType} received: "${text}"\nClassification: ${classification.category} (Confidence: ${classification.confidence.toFixed(2)})`,
        neededAction: 'Review and decide direct response or action',
        options: [
          'Reply directly via Operator Console',
          'Dismiss / Ignore interaction',
          'Block contact and mark opted out'
        ],
        urgency: isUrgent ? URGENCY_LEVELS.HIGH : URGENCY_LEVELS.MEDIUM,
        sourceAgent: 'agent_1_social',
        contactId,
        metadata: { platform: normPlatform, interactionType, classification }
      });

      return {
        handled: true,
        action: 'ESCALATED_TO_AGENT_2',
        escalationId: escalationDoc._id,
        category: classification.category
      };
    }

    // --- LEVEL 0 & LEVEL 1: GENERATE BRAND-COMPLIANT REPLY ---
    const proposedReply = await this.synthesizeReply({
      category: classification.category,
      contactId,
      platform: normPlatform,
      interactionType,
      userText: text
    });

    // Validate outbound copy (Rewrites "AI", blocks human impersonation claims)
    const validatedOutbound = validateOutboundText(proposedReply, { isOperatorMessage: false });
    const finalReplyText = validatedOutbound.sanitizedText;

    // --- ENROLL IN LEAD CADENCE IF BUYING INTENT ---
    if (classification.category === MESSAGE_CATEGORIES.BUYING_INTENT) {
      await contactMemory.upsertContact(contactId, {
        leadStage: LEAD_STAGES.NEW_INQUIRY,
        statedNeeds: [text]
      });

      const cadenceEngine = getCadenceEngine();
      if (cadenceEngine) {
        await cadenceEngine.enrollContactInCadence({
          contactId,
          platform: normPlatform,
          initialInquiry: text
        });
      }
    }

    // --- LEVEL 0: DRAFT ONLY (Operator must approve before sending) ---
    if (autonomyCheck.effectiveLevel === AUTONOMY_LEVELS.LEVEL_0_DRAFT) {
      const escalationEngine = getEscalationEngine();
      const draftEscalation = await escalationEngine.createEscalation({
        title: `Draft Reply for @${contactId} (${classification.category.toUpperCase()})`,
        summary: `Inbound: "${text}"\nProposed Reply: "${finalReplyText}"`,
        neededAction: 'Approve or edit reply before sending',
        options: [
          `Approve and send draft`,
          `Edit reply text`,
          `Reject and do not reply`
        ],
        urgency: URGENCY_LEVELS.LOW,
        sourceAgent: 'agent_1_social',
        contactId,
        metadata: {
          platform: normPlatform,
          interactionType,
          draftReply: finalReplyText,
          commentId,
          threadId
        }
      });

      return {
        handled: true,
        action: 'DRAFT_PROPOSED_AWAITING_APPROVAL',
        draftId: draftEscalation._id,
        proposedReply: finalReplyText,
        category: classification.category
      };
    }

    // --- LEVEL 1: AUTO-SEND WITH AUDIT (When explicitly promoted by Victor) ---
    // In Level 1, reply is recorded and prepared for dispatch
    await conversationMemory.appendMessage({
      contactId,
      platform: normPlatform,
      role: 'assistant',
      text: finalReplyText
    });

    await recordAuditEvent({
      agent: 'agent_1_social',
      action: 'AUTO_REPLY_SENT_LEVEL_1',
      platform: normPlatform,
      contactId,
      input: { text },
      output: { reply: finalReplyText },
      autonomyLevel: AUTONOMY_LEVELS.LEVEL_1_AUTO_SEND
    });

    return {
      handled: true,
      action: 'AUTO_REPLIED_LEVEL_1',
      replyText: finalReplyText,
      category: classification.category
    };
  }

  /**
   * Synthesizes a factual, brand-voice reply based on approved knowledge base
   */
  async synthesizeReply({ category, contactId, platform, interactionType, userText }) {
    if (category === MESSAGE_CATEGORIES.PRAISE) {
      return 'Thank you! We appreciate your support. If you manage a hospitality property, let us know if you would like to see a demo.';
    }

    if (category === MESSAGE_CATEGORIES.BUYING_INTENT) {
      return (
        'Hello! Antares deploys automated guest communication systems (voice, WhatsApp, SMS) to recover missed bookings and answer guest FAQs 24/7. ' +
        'Every deployment is custom-scoped for your property size. Would you like Victor to share our interactive WhatsApp sandbox demo?'
      );
    }

    if (category === MESSAGE_CATEGORIES.QUESTION) {
      const lower = userText.toLowerCase();
      if (lower.includes('human') || lower.includes('bot') || lower.includes('person')) {
        return 'I\'m Alex, Antares\' automated assistant. I handle initial inquiries and schedule operational reviews. If you would prefer to speak directly with Victor, I can hand you over to Victor immediately.';
      }
      return (
        'Antares builds automated systems that handle phone calls, WhatsApp messages, and SMS for boutique hotels and resorts in under 60 seconds. ' +
        'Feel free to DM us with your property details for full system specifications.'
      );
    }

    // Fallback safe acknowledgment
    return 'Thank you for reaching out to Antares. We have recorded your note and Alex will follow up shortly.';
  }
}

const inboundHandler = new InboundHandler();

module.exports = {
  InboundHandler,
  inboundHandler
};
