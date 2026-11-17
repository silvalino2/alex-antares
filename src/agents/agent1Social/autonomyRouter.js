/**
 * Autonomy Level Router & Promotion Controller
 * Ground Rule: All autonomy levels start at 0 (Draft only).
 * Promotion to Level 1 requires explicit operator authorization based on unedited approval rate.
 * Confidence below threshold forces Level 2 escalation.
 */

const { AUTONOMY_LEVELS } = require('../../config/constants');
const { MESSAGE_CATEGORIES } = require('./classifier');
const { getDatabase } = require('../../database/connection');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');

const AUTONOMY_CONFIG_COLLECTION = 'autonomy_settings';

class AutonomyRouter {
  constructor() {
    // In-memory runtime autonomy table: maps [platform][category] -> autonomyLevel (0, 1, 2)
    // ALL start at Level 0 (Draft Only) by default
    this.autonomyTable = {
      facebook: {
        [MESSAGE_CATEGORIES.PRAISE]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.QUESTION]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.BUYING_INTENT]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.COMPLAINT]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.ABUSE]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.SPAM]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.UNKNOWN]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE
      },
      instagram: {
        [MESSAGE_CATEGORIES.PRAISE]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.QUESTION]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.BUYING_INTENT]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.COMPLAINT]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.ABUSE]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.SPAM]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.UNKNOWN]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE
      },
      youtube: {
        [MESSAGE_CATEGORIES.PRAISE]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.QUESTION]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.BUYING_INTENT]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.COMPLAINT]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.ABUSE]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.SPAM]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.UNKNOWN]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE
      },
      tiktok: {
        [MESSAGE_CATEGORIES.PRAISE]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.QUESTION]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.BUYING_INTENT]: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
        [MESSAGE_CATEGORIES.COMPLAINT]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.ABUSE]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.SPAM]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        [MESSAGE_CATEGORIES.UNKNOWN]: AUTONOMY_LEVELS.LEVEL_2_ESCALATE
      }
    };

    // Approval history tracker for metric-based promotion: { [platform_category]: [ { approvedWithoutEdit: boolean } ] }
    this.approvalHistory = new Map();
  }

  /**
   * Evaluates the appropriate autonomy level for a given classification result
   *
   * @param {Object} params
   * @param {string} params.platform - 'facebook' | 'instagram' | 'youtube' | 'tiktok'
   * @param {string} params.category - 'question' | 'praise' | 'buying_intent' | 'complaint' | 'abuse' | 'spam'
   * @param {number} params.confidence - 0.0 to 1.0
   * @param {boolean} [params.isPayingClient=false]
   * @returns {{ effectiveLevel: number, ruleReason: string }}
   */
  getEffectiveAutonomyLevel({ platform, category, confidence, isPayingClient = false }) {
    const normPlatform = (platform || 'facebook').toLowerCase();

    // 1. Critical Safeguard: Paying clients, complaints, abuse, or legal always escalate (Level 2)
    if (isPayingClient) {
      return {
        effectiveLevel: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        ruleReason: 'PAYING_CLIENT_COMMUNICATION_REQUIRES_DIRECT_OPERATOR_ATTENTION'
      };
    }

    if (category === MESSAGE_CATEGORIES.COMPLAINT || category === MESSAGE_CATEGORIES.ABUSE) {
      return {
        effectiveLevel: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        ruleReason: 'COMPLAINT_OR_ABUSE_IMMEDIATE_ESCALATION'
      };
    }

    // 2. Low Confidence Fallback: Below 0.70 threshold forces Level 2 escalation
    if (confidence < 0.70) {
      return {
        effectiveLevel: AUTONOMY_LEVELS.LEVEL_2_ESCALATE,
        ruleReason: `CONFIDENCE_BELOW_THRESHOLD (${confidence.toFixed(2)} < 0.70)`
      };
    }

    // 3. Category Table Lookup
    const platformConfig = this.autonomyTable[normPlatform] || this.autonomyTable.facebook;
    const configuredLevel = platformConfig[category] !== undefined
      ? platformConfig[category]
      : AUTONOMY_LEVELS.LEVEL_0_DRAFT;

    return {
      effectiveLevel: configuredLevel,
      ruleReason: `CONFIGURED_AUTONOMY_LEVEL_${configuredLevel}_FOR_${category.toUpperCase()}`
    };
  }

  /**
   * Records an operator review outcome to track promotion eligibility
   */
  recordReviewMetric(platform, category, approvedWithoutEdit = true) {
    const key = `${platform}_${category}`;
    if (!this.approvalHistory.has(key)) {
      this.approvalHistory.set(key, []);
    }
    const history = this.approvalHistory.get(key);
    history.push({ timestamp: new Date().toISOString(), approvedWithoutEdit });

    // Keep last 20 evaluations
    if (history.length > 20) {
      history.shift();
    }
  }

  /**
   * Calculates approval metric for promotion review
   */
  getPromotionMetrics(platform, category) {
    const key = `${platform}_${category}`;
    const history = this.approvalHistory.get(key) || [];
    if (history.length === 0) return { count: 0, approvalRate: 0, eligible: false };

    const uneditedCount = history.filter(h => h.approvedWithoutEdit).length;
    const approvalRate = uneditedCount / history.length;
    const eligible = history.length >= 10 && approvalRate >= 0.90;

    return {
      count: history.length,
      uneditedCount,
      approvalRate,
      eligible
    };
  }

  /**
   * Promotes a category to Level 1 (Auto-send). MUST be explicitly initiated by Victor.
   */
  async promoteCategory(platform, category, operatorId = 'Victor') {
    const normPlatform = (platform || 'facebook').toLowerCase();

    // Prevent unsafe promotion of complaints or abuse
    if (category === MESSAGE_CATEGORIES.COMPLAINT || category === MESSAGE_CATEGORIES.ABUSE) {
      throw new Error(`CANNOT_PROMOTE_UNSAFE_CATEGORY: ${category} must remain Level 2 Escalate.`);
    }

    if (this.autonomyTable[normPlatform]) {
      this.autonomyTable[normPlatform][category] = AUTONOMY_LEVELS.LEVEL_1_AUTO_SEND;

      await recordAuditEvent({
        agent: 'operator_console',
        action: 'AUTONOMY_LEVEL_PROMOTED',
        platform: normPlatform,
        output: { category, newLevel: AUTONOMY_LEVELS.LEVEL_1_AUTO_SEND, promotedBy: operatorId }
      });

      logger.info('AUTONOMY_CATEGORY_PROMOTED', { platform: normPlatform, category, promotedBy: operatorId });
      return true;
    }
    return false;
  }
}

const autonomyRouter = new AutonomyRouter();

module.exports = {
  AutonomyRouter,
  autonomyRouter
};
