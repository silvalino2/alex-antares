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
    this.igUserId = options.igUserId || process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || '';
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

    if (!this.accessToken || !this.igUserId || config.env === 'test') {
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

    if (!/^https:\/\//i.test(mediaUrl) || /localhost|127\.0\.0\.1/i.test(mediaUrl)) {
      throw new Error(`INSTAGRAM_MEDIA_URL_NOT_PUBLIC: "${mediaUrl}" is not a public https URL. Set APP_BASE_URL to your deployed domain.`);
    }

    const graphBase = this._getGraphBaseUrl();
    const call = async (path, params, method = 'POST') => {
      const url = `${graphBase}/${this.apiVersion}/${path}`;
      const body = new URLSearchParams({ ...params, access_token: this.accessToken });
      const res = method === 'GET'
        ? await fetch(`${url}?${body.toString()}`, { signal: AbortSignal.timeout(20000) })
        : await fetch(url, { method, body, signal: AbortSignal.timeout(20000) });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(`INSTAGRAM_API_ERROR: ${data.error?.message || `HTTP ${res.status}`} (code ${data.error?.code ?? 'n/a'})`);
      }
      return data;
    };

    try {
      // Step 1: create container
      const container = await call(`${this.igUserId}/media`, { caption: text, image_url: mediaUrl });
      const creationId = container.id;

      // Step 1b: wait until Instagram has fetched/processed the image (publishing too early fails)
      for (let i = 0; i < 10; i++) {
        const st = await call(creationId, { fields: 'status_code' }, 'GET');
        if (st.status_code === 'FINISHED') break;
        if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') {
          throw new Error(`INSTAGRAM_CONTAINER_${st.status_code}: Instagram could not fetch or process ${mediaUrl}. Use a public JPEG.`);
        }
        await new Promise(r => setTimeout(r, 3000));
      }

      // Step 2: publish
      const published = await call(`${this.igUserId}/media_publish`, { creation_id: creationId });

      // Real permalink (media id is not a valid URL path)
      let postUrl = null;
      try {
        const info = await call(published.id, { fields: 'permalink' }, 'GET');
        postUrl = info.permalink || null;
      } catch (_) { /* permalink is cosmetic */ }

      const result = {
        success: true,
        postId: published.id,
        postUrl,
        publishedAt: new Date().toISOString(),
        simulated: false,
        platform: 'instagram'
      };

      if (contentId) this.publishedHistory.set(contentId, result);
      await recordAuditEvent({
        agent: 'agent_1_social',
        action: 'INSTAGRAM_POST_PUBLISHED',
        platform: 'instagram',
        output: { postId: published.id, postUrl, contentId }
      });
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
