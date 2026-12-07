/**
 * Facebook Page Publisher (Meta Graph API v21.0)
 * Platform with the best verified official API support for automated publishing.
 * Ground Rule: Official API only. Idempotency on every outbound send.
 */

const { SocialPublisher } = require('./publisherInterface');
const { config } = require('../../config');
const { logger } = require('../../utils/logger');
const { recordAuditEvent } = require('../../database/auditLog');

class FacebookPublisher extends SocialPublisher {
  constructor(options = {}) {
    super();
    this.pageId = options.pageId || process.env.FACEBOOK_PAGE_ID || '';
    this.pageAccessToken = options.pageAccessToken || process.env.FACEBOOK_PAGE_ACCESS_TOKEN || '';
    this.apiVersion = options.apiVersion || 'v21.0';

    // Published content idempotency cache
    this.publishedHistory = new Map();
  }

  getCapabilities() {
    return {
      platform: 'facebook',
      apiVersion: this.apiVersion,
      officialSupport: {
        publishing: 'OFFICIALLY_SUPPORTED', // POST /{page-id}/feed or /photos
        readingComments: 'OFFICIALLY_SUPPORTED', // Webhooks / GET /{post-id}/comments
        replyingToComments: 'OFFICIALLY_SUPPORTED', // POST /{comment-id}/comments
        readingDMs: 'OFFICIALLY_SUPPORTED', // Messenger Webhooks (messages)
        sendingDMs: 'RESTRICTED_24H_WINDOW' // POST /v21.0/me/messages (inbound user message required)
      },
      permissionsRequired: [
        'pages_manage_posts',
        'pages_read_engagement',
        'pages_messaging'
      ],
      appReviewRequired: true,
      businessVerificationRequired: true,
      rateLimits: '200 calls/hour per page',
      fees: '$0 (Free API access)'
    };
  }

  /**
   * Publishes a post to Facebook Page with idempotency protection
   */
  async publishPost({ contentId, text, linkUrl, mediaUrl }) {
    if (!text) {
      throw new Error('Post text cannot be empty');
    }

    // Idempotency check: prevent duplicate sends for the same contentId
    if (contentId && this.publishedHistory.has(contentId)) {
      const existing = this.publishedHistory.get(contentId);
      logger.warn('FACEBOOK_PUBLISH_DUPLICATE_PREVENTED', { contentId, existingPostId: existing.postId });
      return {
        ...existing,
        duplicatePrevented: true
      };
    }

    // In test environment or when Page Access Token is not configured
    if (!this.pageAccessToken || !this.pageId || config.env === 'test') {
      const simulatedPostId = `fb_post_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const simulatedPostUrl = `https://www.facebook.com/${this.pageId}/posts/${simulatedPostId}`;
      const publishedAt = new Date().toISOString();

      const result = {
        success: true,
        postId: simulatedPostId,
        postUrl: simulatedPostUrl,
        publishedAt,
        simulated: true,
        platform: 'facebook'
      };

      if (contentId) {
        this.publishedHistory.set(contentId, result);
      }

      logger.info('FACEBOOK_MOCK_POST_PUBLISHED', {
        contentId,
        postId: simulatedPostId,
        textPreview: text.substring(0, 60)
      });

      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'FACEBOOK_POST_PUBLISHED',
        platform: 'facebook',
        output: { postId: simulatedPostId, simulated: true, contentId }
      });

      return result;
    }

    // Live Meta Graph API Call
    if (/^IG/i.test(String(this.pageAccessToken || '').trim())) {
      throw new Error('WRONG_PLATFORM_TOKEN: You entered an Instagram Login token (IG...), which cannot post to a Facebook Page. Switch platform to Instagram.');
    }
    const hasPhoto = Boolean(mediaUrl) && /^https:\/\//i.test(mediaUrl) && !/localhost|127\.0\.0\.1/i.test(mediaUrl);
    const endpoint = `https://graph.facebook.com/${this.apiVersion}/${this.pageId}/${hasPhoto ? 'photos' : 'feed'}`;
    const payload = hasPhoto
      ? { caption: text, url: mediaUrl, access_token: this.pageAccessToken }
      : { message: text, access_token: this.pageAccessToken };

    if (linkUrl && !hasPhoto) {
      payload.link = linkUrl;
    }

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000)
      });

      const data = await response.json();

      if (!response.ok || data.error) {
        const errorMsg = data.error?.message || `HTTP ${response.status}`;
        logger.error('FACEBOOK_GRAPH_API_PUBLISH_FAILED', { error: errorMsg, code: data.error?.code });
        throw new Error(`FACEBOOK_API_ERROR: ${errorMsg}`);
      }

      const postId = data.post_id || data.id;
      const postUrl = `https://www.facebook.com/${postId}`;
      const publishedAt = new Date().toISOString();

      const result = {
        success: true,
        postId,
        postUrl,
        publishedAt,
        simulated: false,
        platform: 'facebook'
      };

      if (contentId) {
        this.publishedHistory.set(contentId, result);
      }

      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'FACEBOOK_POST_PUBLISHED',
        platform: 'facebook',
        output: { postId, postUrl, contentId }
      });

      logger.info('FACEBOOK_LIVE_POST_PUBLISHED', { postId, contentId });
      return result;
    } catch (err) {
      logger.error('FACEBOOK_PUBLISH_EXCEPTION', { error: err.message, contentId });
      throw err;
    }
  }
}

const facebookPublisher = new FacebookPublisher();

module.exports = {
  FacebookPublisher,
  facebookPublisher
};
