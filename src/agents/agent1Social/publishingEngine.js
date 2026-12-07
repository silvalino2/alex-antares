/**
 * Agent 1: Publishing Engine
 * Pulls the next approved post from content_library, enforces autonomy checks,
 * adapts formatting, publishes to official platform API, and records audit history.
 */

const { contentLibrary } = require('../../memory/contentLibrary');
const { facebookPublisher } = require('./facebookPublisher');
const { instagramAdapter } = require('./platforms/instagramAdapter');
const { youtubeAdapter } = require('./platforms/youtubeAdapter');
const { tiktokAdapter } = require('./platforms/tiktokAdapter');
const { isSystemPaused, isPlatformPaused } = require('../../database/stateStore');
const { validateOutboundText } = require('../../security/validator');
const { proofRegistry } = require('../../memory/proofRegistry');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');
const { AUTONOMY_LEVELS } = require('../../config/constants');
const { config } = require('../../config');

class PublishingEngine {
  constructor() {
    this.publishers = {
      facebook: facebookPublisher,
      instagram: instagramAdapter,
      youtube: youtubeAdapter,
      tiktok: tiktokAdapter
    };

    // Default Autonomy Level: Level 0 (Draft only / requires operator approval)
    this.platformAutonomy = {
      facebook: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
      instagram: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
      youtube: AUTONOMY_LEVELS.LEVEL_0_DRAFT,
      tiktok: AUTONOMY_LEVELS.LEVEL_0_DRAFT
    };
  }

  /**
   * Evaluates and publishes the next approved item for a specific platform
   *
   * @param {string} [platform='facebook']
   * @returns {Promise<{ published: boolean, reason?: string, post?: Object }>}
   */
  async publishNextApprovedPost(platform = 'facebook', targetContentId = null) {
    const normPlatform = platform.toLowerCase();

    // 1. Check Global and Platform Kill Switches
    if (isSystemPaused()) {
      logger.warn('PUBLISHING_SKIPPED_GLOBAL_PAUSE_ACTIVE', { platform: normPlatform });
      return { published: false, reason: 'SYSTEM_PAUSED' };
    }

    if (isPlatformPaused(normPlatform)) {
      logger.warn('PUBLISHING_SKIPPED_PLATFORM_PAUSED', { platform: normPlatform });
      return { published: false, reason: 'PLATFORM_PAUSED' };
    }

    // 2. Select Platform Publisher
    const publisher = this.publishers[normPlatform];
    if (!publisher) {
      logger.error('NO_PUBLISHER_REGISTERED_FOR_PLATFORM', { platform: normPlatform });
      return { published: false, reason: 'UNSUPPORTED_PLATFORM' };
    }

    // 3. Pull Next Approved Item (or specific targetContentId) from content_library
    let item = null;
    if (targetContentId) {
      const { getDatabase } = require('../../database/connection');
      item = await getDatabase().collection('content_library').findOne({ contentId: targetContentId });
    } else {
      item = await contentLibrary.getNextApprovedItem(normPlatform);
    }
    if (!item) {
      logger.info('NO_APPROVED_CONTENT_READY_TO_PUBLISH', { platform: normPlatform });
      return { published: false, reason: 'NO_APPROVED_CONTENT' };
    }

    // 3b. Instagram cannot publish text-only: fall back to the default public brand image
    if (normPlatform === 'instagram' && !item.mediaUrl) {
      const base = String(config.appBaseUrl || '').replace(/\/+$/, '');
      // Warn if APP_BASE_URL not set to a public domain
      if (!base || /^https?:\/\/(localhost|127\.0\.0\.1)/.test(base)) {
        logger.warn('INSTAGRAM_MEDIA_URL_LOCALHOST', {
          contentId: item.contentId,
          appBaseUrl: config.appBaseUrl,
          message: 'Set APP_BASE_URL to a public domain (e.g., https://your-app.com) for Instagram posts to work. Localhost cannot serve public media.'
        });
      }
      item.mediaUrl = `${base}/public/assets/antares-post-default.png`;
    }

    // 4. Autonomy Check: In Level 0, post must be explicitly marked 'approved' by Victor
    if (item.status !== 'approved') {
      logger.warn('PUBLISH_ABORTED_ITEM_NOT_APPROVED', { contentId: item.contentId, status: item.status });
      return { published: false, reason: 'ITEM_NOT_APPROVED' };
    }

    // 5. Final Outbound Security & Banned-Word Pass
    const textValidation = validateOutboundText(item.bodyText, { isOperatorMessage: false });
    if (!textValidation.valid) {
      logger.error('PUBLISH_ABORTED_BANNED_WORDS', { contentId: item.contentId, violations: textValidation.violations });
      return { published: false, reason: 'VALIDATOR_VIOLATION', violations: textValidation.violations };
    }

    // 6. Final Proof Registry Pass
    const proofValidation = await proofRegistry.validateCopyAgainstProof(textValidation.sanitizedText);
    if (!proofValidation.valid) {
      logger.error('PUBLISH_ABORTED_UNVERIFIED_CLAIM', { contentId: item.contentId, violations: proofValidation.violations });
      return { published: false, reason: 'PROOF_VIOLATION', violations: proofValidation.violations };
    }

    // 7. Dispatch to Official Platform API
    try {
      const publishResult = await publisher.publishPost({
        contentId: item.contentId,
        text: textValidation.sanitizedText,
        mediaUrl: item.mediaUrl || undefined
      });

      // 7b. A simulated send is NOT a post. Never mark it published outside tests.
      if (publishResult.simulated && !(config.allowSimulatedPublish || process.env.NODE_ENV === 'test' || process.env.ALLOW_SIMULATED_PUBLISH === 'true')) {
        logger.error('PUBLISH_SIMULATED_NO_LIVE_TOKEN', { contentId: item.contentId, platform: normPlatform });
        return {
          published: false,
          reason: `NO_LIVE_CREDENTIALS_FOR_${normPlatform.toUpperCase()}: token/ID missing, nothing was posted`
        };
      }

      // 8. Mark Content as Published in content_library
      await contentLibrary.markPublished(item.contentId, {
        postId: publishResult.postId,
        postUrl: publishResult.postUrl,
        publishedAt: publishResult.publishedAt,
        simulated: publishResult.simulated
      });

      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'POST_PUBLISHED_SUCCESSFULLY',
        platform: normPlatform,
        output: {
          contentId: item.contentId,
          postId: publishResult.postId,
          postUrl: publishResult.postUrl
        },
        autonomyLevel: this.platformAutonomy[normPlatform]
      });

      logger.info('PUBLISH_WORKFLOW_COMPLETE', {
        contentId: item.contentId,
        postId: publishResult.postId,
        platform: normPlatform
      });

      return {
        published: true,
        post: {
          contentId: item.contentId,
          postId: publishResult.postId,
          postUrl: publishResult.postUrl,
          simulated: publishResult.simulated
        }
      };
    } catch (err) {
      logger.error('PUBLISHING_DISPATCH_FAILED', { error: err.message, contentId: item.contentId });
      return {
        published: false,
        reason: `DISPATCH_ERROR: ${err.message}`
      };
    }
  }
}

/**
 * Publishes every approved item that is due (scheduledFor empty or in the past).
 * Skips items that have failed multiple times in the past hour to prevent stalling.
 */
PublishingEngine.prototype.publishDueApprovedPosts = async function publishDueApprovedPosts({ maxPerRun = 2 } = {}) {
  const { getDatabase } = require('../../database/connection');
  const approved = await (await getDatabase().collection('content_library').find({ status: 'approved' })).toArray();
  const now = Date.now();
  const oneHourAgo = new Date(now - 60 * 60 * 1000).toISOString();

  const due = approved
    .filter(i => {
      // Skip if due time not reached
      if (i.scheduledFor && new Date(i.scheduledFor).getTime() > now) return false;
      // Skip if failed 3+ times in the past hour (allow retry later)
      const recentAttempts = (i.publishAttempts || [])
        .filter(att => att.timestamp >= oneHourAgo && !att.success).length;
      return recentAttempts < 3;
    })
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .slice(0, maxPerRun);

  const results = [];
  for (const item of due) {
    const res = await this.publishNextApprovedPost(item.platform, item.contentId);
    results.push({ contentId: item.contentId, platform: item.platform, published: res.published, reason: res.reason || null });

    // Record attempt for retry logic
    const attempt = {
      timestamp: new Date().toISOString(),
      success: res.published,
      reason: res.reason || null
    };
    await getDatabase().collection('content_library').updateOne(
      { contentId: item.contentId },
      {
        $push: {
          publishAttempts: { $each: [attempt], $slice: -10 } // Keep last 10 attempts
        },
        $set: {
          lastPublishError: res.published ? null : (res.reason || 'UNKNOWN'),
          lastPublishAttemptAt: new Date().toISOString()
        }
      }
    );
  }
  if (results.length) logger.info('PUBLISH_SWEEP_DONE', { results });
  return results;
};

const publishingEngine = new PublishingEngine();

module.exports = {
  PublishingEngine,
  publishingEngine
};
