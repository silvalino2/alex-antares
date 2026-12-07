/**
 * Instagram Graph API Platform Adapter
 * Covers container-based publishing, comment replies, and 24-hour DM window messaging.
 * Ground Rule: Official API only.
 */

const { SocialPublisher } = require('../publisherInterface');
const { config } = require('../../../config');
const { logger } = require('../../../utils/logger');
const { recordAuditEvent } = require('../../../database/auditLog');

class InstagramAdapter extends SocialPublisher {
  constructor(options = {}) {
    super();
    this.igUserId = options.igUserId || process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || 'antares_ig_business';
    this.instagramToken = options.instagramToken || process.env.INSTAGRAM_ACCESS_TOKEN || '';
    this.accessToken = options.accessToken || this.instagramToken || process.env.FACEBOOK_PAGE_ACCESS_TOKEN || '';
    this.apiVersion = options.apiVersion || 'v21.0';
    this.publishedHistory = new Map();
  }

  _getGraphBaseUrl() {
    // Use graph.instagram.com when authenticating via Instagram Login (IG... token or INSTAGRAM_ACCESS_TOKEN)
    const token = String(this.accessToken || '').trim();
    if (/^IG/i.test(token) || (this.instagramToken && token === this.instagramToken)) {
      return 'https://graph.instagram.com';
    }
    return 'https://graph.facebook.com';
  }

  getCapabilities() {
    return {
      platform: 'instagram',
      officialSupport: {
        publishing: 'OFFICIALLY_SUPPORTED', // 2-step container workflow
        readingComments: 'OFFICIALLY_SUPPORTED', // Webhooks / GET /{ig-media-id}/comments
        replyingToComments: 'OFFICIALLY_SUPPORTED', // POST /{ig-comment-id}/replies
        readingDMs: 'OFFICIALLY_SUPPORTED', // Messenger API for Instagram webhooks
        sendingDMs: 'RESTRICTED_24H_WINDOW' // POST /v21.0/me/messages (inbound user message required)
      },
      permissionsRequired: [
        'instagram_content_publish',
        'instagram_manage_comments',
        'instagram_manage_messages'
      ],
      appReviewRequired: true,
      businessVerificationRequired: true,
      rateLimits: '200 calls/hour per Instagram Business Account'
    };
  }

  /**
   * Publishes media post to Instagram via Meta Graph API Container Workflow
   */
  async publishPost({ contentId, text, mediaUrl }) {
    if (!text) throw new Error('Post caption cannot be empty');

    // Idempotency check
    if (contentId && this.publishedHistory.has(contentId)) {
      return { ...this.publishedHistory.get(contentId), duplicatePrevented: true };
    }

    if (!this.accessToken || config.env === 'test') {
      const simulatedMediaId = `ig_media_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const result = {
        success: true,
        postId: simulatedMediaId,
        postUrl: `https://www.instagram.com/p/${simulatedMediaId}`,
        publishedAt: new Date().toISOString(),
        simulated: true,
        platform: 'instagram'
      };

      if (contentId) this.publishedHistory.set(contentId, result);

      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'INSTAGRAM_POST_PUBLISHED',
        platform: 'instagram',
        output: { postId: simulatedMediaId, simulated: true, contentId }
      });

      return result;
    }

    // Live 2-step Container Workflow (graph.instagram.com for Instagram Login OR graph.facebook.com):
    // Step 1: POST /{ig-user-id}/media (create media container)
    // Step 2: POST /{ig-user-id}/media_publish (publish container)
    if (!mediaUrl) {
      throw new Error('INSTAGRAM_MEDIA_REQUIRED: Instagram requires a public image URL (JPEG/PNG) to publish a post.');
    }

    const graphBase = this._getGraphBaseUrl();
    try {
      const createContainerEndpoint = `${graphBase}/${this.apiVersion}/${this.igUserId}/media`;
      const containerRes = await fetch(createContainerEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caption: text,
          image_url: mediaUrl,
          access_token: this.accessToken
        }),
        signal: AbortSignal.timeout(15000)
      });

      const containerData = await containerRes.json();
      if (!containerRes.ok || containerData.error) {
        throw new Error(containerData.error?.message || 'Container creation failed');
      }

      const creationId = containerData.id;

      // Publish the container
      const publishEndpoint = `${graphBase}/${this.apiVersion}/${this.igUserId}/media_publish`;
      const publishRes = await fetch(publishEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          creation_id: creationId,
          access_token: this.accessToken
        }),
        signal: AbortSignal.timeout(15000)
      });

      const publishData = await publishRes.json();
      if (!publishRes.ok || publishData.error) {
        throw new Error(publishData.error?.message || 'Publishing failed');
      }

      const result = {
        success: true,
        postId: publishData.id,
        postUrl: `https://www.instagram.com/p/${publishData.id}`,
        publishedAt: new Date().toISOString(),
        simulated: false,
        platform: 'instagram'
      };

      if (contentId) this.publishedHistory.set(contentId, result);
      return result;
    } catch (err) {
      logger.error('INSTAGRAM_PUBLISH_FAILED', { error: err.message, contentId });
      throw err;
    }
  }

  /**
   * Replies to an Instagram comment
   */
  async replyToComment({ commentId, replyText }) {
    if (!commentId || !replyText) throw new Error('commentId and replyText are required');

    if (!this.accessToken || config.env === 'test') {
      return {
        success: true,
        replyId: `ig_reply_${Date.now()}`,
        simulated: true
      };
    }

    const endpoint = `${this._getGraphBaseUrl()}/${this.apiVersion}/${commentId}/replies`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: replyText,
        access_token: this.accessToken
      }),
      signal: AbortSignal.timeout(10000)
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error?.message || 'Comment reply failed');
    }

    return { success: true, replyId: data.id, simulated: false };
  }
}

const instagramAdapter = new InstagramAdapter();

module.exports = {
  InstagramAdapter,
  instagramAdapter
};
