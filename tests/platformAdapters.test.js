const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { instagramAdapter } = require('../src/agents/agent1Social/platforms/instagramAdapter');
const { youtubeAdapter } = require('../src/agents/agent1Social/platforms/youtubeAdapter');
const { tiktokAdapter } = require('../src/agents/agent1Social/platforms/tiktokAdapter');
const { publishingEngine } = require('../src/agents/agent1Social/publishingEngine');
const { contentLibrary } = require('../src/memory/contentLibrary');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { resetStateStore, initializeStateStore } = require('../src/database/stateStore');

describe('Step 5: Platform Adapters (Instagram, YouTube, TikTok) & Manual Fallbacks', () => {
  beforeEach(async () => {
    resetInMemoryDatabase();
    resetStateStore();
    instagramAdapter.publishedHistory.clear();
    youtubeAdapter.publishedHistory.clear();
    tiktokAdapter.publishedHistory.clear();
    await initializeStateStore();
  });

  describe('Instagram Adapter', () => {
    test('Reports verified capabilities (2-step container publishing & 24h DM window)', () => {
      const caps = instagramAdapter.getCapabilities();

      assert.equal(caps.platform, 'instagram');
      assert.equal(caps.officialSupport.publishing, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.readingComments, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.replyingToComments, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.sendingDMs, 'RESTRICTED_24H_WINDOW');
      assert.ok(caps.permissionsRequired.includes('instagram_content_publish'));
    });

    test('Simulates container publishing workflow with post URL', async () => {
      const result = await instagramAdapter.publishPost({
        contentId: 'cnt_ig_01',
        text: 'How boutique hotels recover direct reservations on WhatsApp.',
        mediaUrl: 'https://images.unsplash.com/photo-hotel.jpg'
      });

      assert.equal(result.success, true);
      assert.ok(result.postId);
      assert.ok(result.postUrl.includes('instagram.com'));
      assert.equal(result.platform, 'instagram');
    });

    test('Executes comment reply via official endpoint', async () => {
      const result = await instagramAdapter.replyToComment({
        commentId: 'ig_comm_123',
        replyText: 'Thanks for reaching out! DM us for demo details.'
      });

      assert.equal(result.success, true);
      assert.ok(result.replyId);
    });
  });

  describe('YouTube Adapter & Quota Management', () => {
    test('Reports verified capabilities and explicitly marks DMs as MANUAL FALLBACK (No DM API)', () => {
      const caps = youtubeAdapter.getCapabilities();

      assert.equal(caps.platform, 'youtube');
      assert.equal(caps.officialSupport.publishing, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.readingComments, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.replyingToComments, 'OFFICIALLY_SUPPORTED');
      // YouTube has NO private messaging API (deprecated by Google)
      assert.equal(caps.officialSupport.readingDMs, 'NOT_SUPPORTED_MANUAL_FALLBACK');
      assert.equal(caps.officialSupport.sendingDMs, 'NOT_SUPPORTED_MANUAL_FALLBACK');
      assert.ok(caps.quotas.includes('10,000 units/day'));
    });

    test('Tracks quota unit consumption on video publish (1,600 units) and comment reply (50 units)', async () => {
      const videoPublish = await youtubeAdapter.publishPost({
        contentId: 'cnt_yt_01',
        text: 'Walkthrough: Automated Hotel Reservation System Demo'
      });
      assert.equal(videoPublish.success, true);
      assert.equal(videoPublish.quotaUnitsCost, 1600);

      const commentReply = await youtubeAdapter.replyToComment({
        parentId: 'yt_comment_456',
        replyText: 'Great question! Check our channel description for system specifications.'
      });
      assert.equal(commentReply.success, true);
      assert.equal(commentReply.quotaCost, 50);
    });
  });

  describe('TikTok Adapter & Partner Restrictions', () => {
    test('Reports verified capabilities and isolates restricted public comments as MANUAL FALLBACK', () => {
      const caps = tiktokAdapter.getCapabilities();

      assert.equal(caps.platform, 'tiktok');
      assert.equal(caps.officialSupport.publishing, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.readingComments, 'RESTRICTED_PARTNER_API_MANUAL_FALLBACK');
      assert.equal(caps.officialSupport.replyingToComments, 'RESTRICTED_PARTNER_API_MANUAL_FALLBACK');
      assert.equal(caps.officialSupport.sendingDMs, 'RESTRICTED_48H_WINDOW');
    });

    test('Simulates Content Posting API video publication', async () => {
      const publish = await tiktokAdapter.publishPost({
        contentId: 'cnt_tt_01',
        text: 'Hotel night audits automated in 60 seconds.'
      });

      assert.equal(publish.success, true);
      assert.ok(publish.postId);
      assert.equal(publish.platform, 'tiktok');
    });

    test('Unsupported public comment reply safely produces manual fallback task for Victor', async () => {
      const fallback = await tiktokAdapter.replyToCommentManualFallback({
        commentId: 'tt_comm_789',
        replyText: 'Check our link for the hotel automation guide.'
      });

      assert.equal(fallback.supported, false);
      assert.equal(fallback.requiresManualFallback, true);
      assert.ok(fallback.actionNeeded.includes('Victor must post comment manually on TikTok'));
    });
  });

  describe('Multi-Platform Publishing Engine Integration', () => {
    test('Publishes approved items across Instagram, YouTube, and TikTok', async () => {
      const platforms = ['instagram', 'youtube', 'tiktok'];

      for (const platform of platforms) {
        const draft = await contentLibrary.addDraft({
          platform,
          topic: `Multi-platform test for ${platform}`,
          bodyText: `Automated hospitality communication demonstration for ${platform}.`
        });

        // Approve draft
        await contentLibrary.approveDraft(draft.contentId);

        // Execute publish
        const result = await publishingEngine.publishNextApprovedPost(platform);
        assert.equal(result.published, true, `Should have published on ${platform}`);
        assert.equal(result.post.contentId, draft.contentId);
        assert.ok(result.post.postId);
      }
    });
  });
});
