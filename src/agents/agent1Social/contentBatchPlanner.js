/**
 * Content Batch Planner (Agent 1: Presence Building)
 * Generates structured content proposals based on brand voice (Problem ➔ Solution ➔ Evidenced Proof).
 * Submits drafts to content_library and proposes the batch to Victor for approval.
 */

const { contentLibrary } = require('../../memory/contentLibrary');
const { contentScheduler } = require('./contentScheduler');
const { validateOutboundText } = require('../../security/validator');
const { logger } = require('../../utils/logger');

// Lazy load escalationEngine & llm to prevent circular dependency
function getEscalationEngine() {
  return require('../agent2Escalation/escalationEngine').escalationEngine;
}

function getExecuteLlmTask() {
  return require('../../llm').executeLlmTask;
}

const HOSPITALITY_CONTENT_TOPICS = [
  {
    topic: 'Off-Hours Missed Bookings',
    hook: 'What happens when an international traveler tries to book your boutique hotel at 2 AM?',
    bodyText: 'Most boutique hotels lose up to 30% of potential direct bookings simply because international inquiries arrive outside front-desk hours. When response time exceeds 15 minutes, prospective guests return to online travel agencies.\n\nOur automated system answers inquiry calls and WhatsApp messages 24/7, confirms availability from your knowledge base, and secures direct bookings instantly.',
    callToAction: 'DM Victor for an interactive WhatsApp sandbox walkthrough.',
    platform: 'facebook'
  },
  {
    topic: 'Front-Desk Staff Workload & FAQ Overload',
    hook: 'Your front-desk team spends 3+ hours daily answering the exact same 5 questions.',
    bodyText: '"What time is checkout? What is the WiFi password? Do you have airport transfer?"\n\nWhen front-desk staff are glued to ringing phones, on-property guests wait in line. Antares deploys automated guest communication that handles repetitive inquiries in under 60 seconds, freeing your team to focus on on-site hospitality.',
    callToAction: 'Send a message to see our automated guest communication flow in action.',
    platform: 'facebook'
  },
  {
    topic: 'Direct Booking Recovery vs OTA Commissions',
    hook: 'Why pay 18% to 25% OTA commissions on guests who already visited your website?',
    bodyText: 'Guests who land on your website and call or message with a quick question are your highest-margin direct reservations. If their message sits unread for hours, they book through an OTA instead.\n\nWith our intelligent system, inquiries receive immediate automated answers on SMS and WhatsApp, preserving your direct profit margins.',
    callToAction: 'Comment "DIRECT" or DM Victor for system specifications.',
    platform: 'facebook'
  }
];

class ContentBatchPlanner {
  /**
   * Plans and generates a new batch of content drafts, adding them to content_library
   *
   * @param {Object} options
   * @param {number} [options.batchSize=3]
   * @param {string} [options.targetPlatform='facebook']
   * @param {string} [options.targetTimezone='America/New_York']
   * @returns {Promise<{ batchId: string, createdDrafts: Array, escalationId: string }>}
   */
  async planAndProposeContentBatch(options = {}) {
    const {
      batchSize = 3,
      targetPlatform = 'facebook',
      targetTimezone = 'America/New_York'
    } = options;

    const batchId = `batch_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const createdDrafts = [];

    const availableTopics = HOSPITALITY_CONTENT_TOPICS.slice(0, batchSize);

    for (let i = 0; i < availableTopics.length; i++) {
      const item = availableTopics[i];
      const optimalSchedule = contentScheduler.calculateOptimalPostTime(targetTimezone, i % 2 === 0 ? 'morning' : 'afternoon');

      const draft = await contentLibrary.addDraft({
        platform: targetPlatform,
        topic: item.topic,
        hook: item.hook,
        bodyText: `${item.hook}\n\n${item.bodyText}\n\n${item.callToAction}`,
        callToAction: item.callToAction,
        scheduledFor: optimalSchedule.targetUtcDate.toISOString()
      });

      createdDrafts.push(draft);
    }

    logger.info('CONTENT_BATCH_DRAFTED', { batchId, count: createdDrafts.length });

    // Escalate to Victor via Agent 2 for review and approval
    const escalationEngine = getEscalationEngine();
    let escalationDoc = null;

    if (escalationEngine) {
      escalationDoc = await escalationEngine.createEscalation({
        title: `Content Batch Ready for Approval (${createdDrafts.length} Posts)`,
        summary: `Agent 1 generated ${createdDrafts.length} posts for ${targetPlatform.toUpperCase()} targeting ${targetTimezone} audience.`,
        neededAction: 'Review and approve post batch in /pending',
        options: [
          `Approve all ${createdDrafts.length} drafts`,
          'Review individual drafts in /pending',
          'Reject batch and generate alternate topics'
        ],
        urgency: 'low',
        sourceAgent: 'agent_1_social',
        metadata: { batchId, draftIds: createdDrafts.map(d => d.contentId) }
      });
    }

    return {
      batchId,
      createdDrafts,
      escalationId: escalationDoc?._id || null
    };
  }

  /**
   * Proactively brainstorms fresh hospitality content ideas (using Gemini LLM when live,
   * or curated hospitality angles when offline), saves them as drafts, and sends them
   * to Victor on Telegram & WhatsApp for review.
   */
  async brainstormContentIdeas(options = {}) {
    const {
      count = 3,
      targetPlatform = 'facebook',
      targetTimezone = 'America/New_York'
    } = options;

    let ideas = [];

    try {
      const executeLlmTask = getExecuteLlmTask();
      const prompt = (
        `Generate ${count} practical social media content ideas for Antares, an agency building ` +
        `24/7 automated WhatsApp, SMS, and voice guest communication systems for boutique hotels and resorts. ` +
        `Return ONLY a JSON array of objects with keys: "topic", "hook", "bodyText", "callToAction". ` +
        `Never use the word "AI". Never invent fake client results.`
      );
      const llmRes = await executeLlmTask({ prompt, maxTokens: 700 });
      if (llmRes?.text && !llmRes.text.startsWith('[SIMULATED RESPONSE')) {
        const jsonMatch = llmRes.text.match(/\[[\s\S]*\]/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (Array.isArray(parsed) && parsed.length > 0) {
            ideas = parsed.slice(0, count);
          }
        }
      }
    } catch (err) {
      logger.warn('PROACTIVE_IDEATION_LLM_FALLBACK', { error: err.message });
    }

    if (ideas.length === 0) {
      const fallbackPool = [
        ...HOSPITALITY_CONTENT_TOPICS,
        {
          topic: 'Multilingual International Guest Inquiries',
          hook: 'A guest in Tokyo or Berlin messages your boutique hotel at 11 PM your time. Who answers?',
          bodyText: 'International travelers rarely wait until morning. Our automated system handles multi-timezone guest questions in under 60 seconds and routes urgent booking requests straight to your team.',
          callToAction: 'DM Victor to test our interactive hospitality demo.'
        },
        {
          topic: 'Airport Transfer & Concierge Upsells',
          hook: 'How many pre-arrival concierge upsells slip away before check-in?',
          bodyText: 'Automated pre-arrival WhatsApp messages confirm check-in times and offer airport transfers or late checkouts automatically—without adding calls to your front desk.',
          callToAction: 'Reply "DEMO" to see the automated guest flow.'
        }
      ];
      ideas = fallbackPool.slice(0, count);
    }

    const createdDrafts = [];
    for (let i = 0; i < ideas.length; i++) {
      const item = ideas[i];
      const safeBody = validateOutboundText(
        `${item.hook}\n\n${item.bodyText}\n\n${item.callToAction || 'DM Victor for details.'}`,
        { isOperatorMessage: false }
      ).sanitizedText;

      const schedule = contentScheduler.calculateOptimalPostTime(targetTimezone, i % 2 === 0 ? 'morning' : 'afternoon');
      const draft = await contentLibrary.addDraft({
        platform: targetPlatform,
        topic: item.topic || 'Hospitality Automation Idea',
        hook: item.hook || '',
        bodyText: safeBody,
        callToAction: item.callToAction || 'DM Victor for details.',
        scheduledFor: schedule.targetUtcDate.toISOString()
      });
      createdDrafts.push(draft);
    }

    const ideaSummary = createdDrafts
      .map((d, idx) => `${idx + 1}. *${d.topic}*\n   Hook: "${d.hook}"`)
      .join('\n');

    const escalationEngine = getEscalationEngine();
    let escalationDoc = null;
    if (escalationEngine) {
      escalationDoc = await escalationEngine.createEscalation({
        title: `Fresh Content Ideas (${createdDrafts.length} Drafts Ready)`,
        summary: `Alex brainstormed ${createdDrafts.length} new content ideas for ${targetPlatform.toUpperCase()}:\n\n${ideaSummary}`,
        neededAction: 'Approve to queue for publishing, or reply with edits.',
        options: ['Approve all ideas', 'Review in /pending', 'Brainstorm new angles'],
        urgency: 'medium',
        sourceAgent: 'agent_1_social',
        metadata: { draftIds: createdDrafts.map(d => d.contentId) }
      });
    }

    logger.info('PROACTIVE_CONTENT_IDEAS_SENT', { count: createdDrafts.length, escalationId: escalationDoc?._id });

    return {
      createdDrafts,
      escalationId: escalationDoc?._id || null
    };
  }
}

const contentBatchPlanner = new ContentBatchPlanner();

module.exports = {
  ContentBatchPlanner,
  contentBatchPlanner,
  HOSPITALITY_CONTENT_TOPICS
};
