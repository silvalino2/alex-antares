/**
 * Content Library & Low-Stock Escalation Trigger
 * Maintains approved content items for publishing across Facebook, Instagram, YouTube, and TikTok.
 * Automatically escalates to Victor when approved unused inventory drops below threshold.
 */

const { getDatabase } = require('../database/connection');
const { recordAuditEvent } = require('../database/auditLog');
const { validateOutboundText } = require('../security/validator');
const { proofRegistry } = require('./proofRegistry');
const { logger } = require('../utils/logger');

// Lazy load escalationEngine to prevent circular dependency issues
function getEscalationEngine() {
  return require('../agents/agent2Escalation/escalationEngine').escalationEngine;
}

const CONTENT_COLLECTION = 'content_library';
const DEFAULT_LOW_STOCK_THRESHOLD = 3;

class ContentLibrary {
  /**
   * Adds a drafted post to the content library
   */
  async addDraft({ platform, topic, hook, bodyText, callToAction, proofRef, scheduledFor, mediaAssetPath, mediaUrl, designId }) {
    if (!platform || !bodyText) {
      throw new Error('platform and bodyText are required to create a content library item');
    }

    // 1. Enforce Outbound Banned-Word ("AI") Filter
    const validation = validateOutboundText(bodyText, { isOperatorMessage: false, autoRewrite: true });
    if (!validation.valid) {
      throw new Error(`CONTENT_REJECTED_BANNED_WORDS: ${validation.violations.join(', ')}`);
    }

    // 2. Enforce Anti-Fabrication Proof Registry
    const proofCheck = await proofRegistry.validateCopyAgainstProof(validation.sanitizedText);
    if (!proofCheck.valid) {
      throw new Error(`CONTENT_REJECTED_FABRICATION: ${proofCheck.violations.join(', ')}`);
    }

    const db = getDatabase();
    const col = db.collection(CONTENT_COLLECTION);

    const doc = {
      contentId: `cnt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      platform: platform.toLowerCase(),
      topic: topic || 'Hospitality automation outcome',
      hook: hook || '',
      bodyText: validation.sanitizedText,
      callToAction: callToAction || 'DM Victor or comment for details.',
      proofRef: proofRef || null,
      mediaAssetPath: mediaAssetPath || null,
      mediaUrl: mediaUrl || null,
      designId: designId || null,
      status: 'draft', // 'draft' | 'approved' | 'published' | 'archived'
      scheduledFor: scheduledFor || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    await col.insertOne(doc);
    logger.info('CONTENT_DRAFT_CREATED', { contentId: doc.contentId, platform: doc.platform });

    await recordAuditEvent({
      agent: 'agent_1_social',
      action: 'CONTENT_DRAFT_SAVED',
      platform: doc.platform,
      output: { contentId: doc.contentId, topic: doc.topic }
    });

    return doc;
  }

  /**
   * Victor approves a draft for publishing
   */
  async approveDraft(contentId) {
    const db = getDatabase();
    const col = db.collection(CONTENT_COLLECTION);

    const result = await col.updateOne(
      { contentId },
      {
        $set: {
          status: 'approved',
          approvedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }
      }
    );

    if (result.matchedCount > 0) {
      await recordAuditEvent({
        agent: 'operator_console',
        action: 'CONTENT_DRAFT_APPROVED',
        output: { contentId }
      });
      logger.info('CONTENT_ITEM_APPROVED', { contentId });
      return true;
    }
    return false;
  }

  /**
   * Marks an approved item as published
   */
  async markPublished(contentId, publicationData = {}) {
    const db = getDatabase();
    const col = db.collection(CONTENT_COLLECTION);

    const result = await col.updateOne(
      { contentId },
      {
        $set: {
          status: 'published',
          publishedAt: new Date().toISOString(),
          publicationData,
          updatedAt: new Date().toISOString()
        }
      }
    );

    if (result.matchedCount > 0) {
      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'CONTENT_PUBLISHED',
        output: { contentId, publicationData }
      });
      logger.info('CONTENT_ITEM_PUBLISHED', { contentId });

      // After publishing, automatically evaluate remaining inventory
      await this.checkLowStockAndAlert();
      return true;
    }
    return false;
  }

  /**
   * Retrieves the next available approved item ready to publish
   */
  async getNextApprovedItem(platform) {
    const db = getDatabase();
    const col = db.collection(CONTENT_COLLECTION);

    const query = { status: 'approved' };
    if (platform) {
      query.platform = platform.toLowerCase();
    }

    const cursor = await col.find(query);
    const approvedItems = await cursor.toArray();

    if (approvedItems.length === 0) return null;

    // Pick oldest approved item
    approvedItems.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    return approvedItems[0];
  }

  /**
   * Counts approved unused items and triggers Agent 2 escalation if low or empty
   *
   * @param {number} [threshold=DEFAULT_LOW_STOCK_THRESHOLD]
   * @returns {Promise<{ approvedCount: number, lowStock: boolean, alertTriggered: boolean }>}
   */
  async checkLowStockAndAlert(threshold = DEFAULT_LOW_STOCK_THRESHOLD) {
    const db = getDatabase();
    const col = db.collection(CONTENT_COLLECTION);

    const cursor = await col.find({ status: 'approved' });
    const approvedList = await cursor.toArray();
    const approvedCount = approvedList.length;

    const lowStock = approvedCount < threshold;
    let alertTriggered = false;

    if (lowStock) {
      logger.warn('CONTENT_LIBRARY_LOW_STOCK_DETECTED', { approvedCount, threshold });

      const escalationEngine = getEscalationEngine();
      if (escalationEngine) {
        const urgency = approvedCount === 0 ? 'medium' : 'low';
        await escalationEngine.createEscalation({
          title: `Content Library Stock Alert: ${approvedCount} Approved Posts Remaining`,
          summary: `Approved content pool has fallen below the safety threshold of ${threshold}. New post batches need to be generated and approved to prevent publishing stalls.`,
          neededAction: 'Approve new batch of content proposals',
          options: [
            'Generate 5 new draft proposals for approval',
            'Review existing pending drafts in /pending',
            'Dismiss stock alert for 24 hours'
          ],
          urgency,
          sourceAgent: 'agent_1_social'
        });
        alertTriggered = true;
      }
    }

    return { approvedCount, lowStock, alertTriggered };
  }
}

const contentLibrary = new ContentLibrary();

module.exports = {
  ContentLibrary,
  contentLibrary,
  CONTENT_COLLECTION,
  DEFAULT_LOW_STOCK_THRESHOLD
};
