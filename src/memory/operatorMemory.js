/**
 * Layer 4: Operator Memory
 * Ground Rule: Victor's decisions, edits, and rejections (original draft, correction, reason).
 * Used as few-shot in-context learning examples for future drafts in the same category.
 * NEVER silently modify the knowledge base from these; propose changes and wait for approval.
 */

const { getDatabase } = require('../database/connection');
const { recordAuditEvent } = require('../database/auditLog');
const { logger } = require('../utils/logger');

const OPERATOR_FEEDBACK_COLLECTION = 'operator_feedback';

class OperatorMemory {
  /**
   * Records an operator edit or rejection to learn brand style
   *
   * @param {Object} params
   * @param {string} params.originalDraft - Agent's initial text
   * @param {string} params.correctedText - Victor's edited version (or null if rejected)
   * @param {string} params.reason - Reason for modification or rejection
   * @param {string} params.category - 'social_post' | 'dm_reply' | 'faq_answer' | 'lead_followup'
   * @param {string} [params.refId] - Reference draft or escalation ID
   */
  async recordFeedback({ originalDraft, correctedText, reason, category, refId }) {
    const db = getDatabase();
    const col = db.collection(OPERATOR_FEEDBACK_COLLECTION);

    const feedbackDoc = {
      originalDraft,
      correctedText: correctedText || null,
      reason: reason || 'Style and alignment edit',
      category: category || 'general',
      refId: refId || null,
      timestamp: new Date().toISOString()
    };

    await col.insertOne(feedbackDoc);
    logger.info('OPERATOR_FEEDBACK_RECORDED', { category, hasCorrection: Boolean(correctedText) });

    await recordAuditEvent({
      agent: 'operator_console',
      action: 'OPERATOR_LEARNING_FEEDBACK_SAVED',
      output: { category, reason }
    });

    return feedbackDoc;
  }

  /**
   * Retrieves relevant few-shot examples for LLM prompt context
   *
   * @param {string} category
   * @param {number} [limit=3]
   * @returns {Promise<Array<{ originalDraft: string, correctedText: string, reason: string }>>}
   */
  async getFewShotExamples(category, limit = 3) {
    const db = getDatabase();
    const col = db.collection(OPERATOR_FEEDBACK_COLLECTION);

    const query = {
      correctedText: { $ne: null }
    };
    if (category) {
      query.category = category;
    }

    const cursor = await col.find(query);
    const records = await cursor.toArray();

    // Sort descending by recency and take latest limit
    records.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    return records.slice(0, limit);
  }

  /**
   * Formats few-shot examples into prompt guidance text
   */
  async getFormattedFewShotPrompt(category, limit = 3) {
    const examples = await this.getFewShotExamples(category, limit);
    if (examples.length === 0) return '';

    let text = '=== OPERATOR STYLE EXAMPLES (HOW VICTOR WANTS YOU TO WRITE) ===\n';
    examples.forEach((ex, idx) => {
      text += `Example ${idx + 1}:\n`;
      text += `[Agent Initial Draft]: "${ex.originalDraft}"\n`;
      text += `[Victor's Approved Version]: "${ex.correctedText}"\n`;
      text += `[Operator Rule/Reason]: ${ex.reason}\n\n`;
    });
    text += '=== END OPERATOR STYLE GUIDANCE ===\n';
    return text;
  }
}

const operatorMemory = new OperatorMemory();

module.exports = {
  OperatorMemory,
  operatorMemory,
  OPERATOR_FEEDBACK_COLLECTION
};
