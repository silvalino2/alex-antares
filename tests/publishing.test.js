const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { facebookPublisher } = require('../src/agents/agent1Social/facebookPublisher');
const { contentScheduler } = require('../src/agents/agent1Social/contentScheduler');
const { contentBatchPlanner } = require('../src/agents/agent1Social/contentBatchPlanner');
const { publishingEngine } = require('../src/agents/agent1Social/publishingEngine');
const { contentLibrary } = require('../src/memory/contentLibrary');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { setGlobalPause, setPlatformPause, resetStateStore, initializeStateStore } = require('../src/database/stateStore');
const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');
const { mockChannel } = require('../src/agents/agent2Escalation/channels/mockChannel');

describe('Step 4: Agent 1 Publishing Engine (First Platform: Facebook / Meta Graph API)', () => {
  beforeEach(async () => {
    resetInMemoryDatabase();
    resetStateStore();
    mockChannel.clear();
    facebookPublisher.publishedHistory.clear();
    await initializeStateStore();
  });

  describe('Facebook Publisher (Meta Graph API Capabilities & Idempotency)', () => {
    test('Reports verified official API capabilities and permissions', () => {
      const caps = facebookPublisher.getCapabilities();

      assert.equal(caps.platform, 'facebook');
      assert.equal(caps.officialSupport.publishing, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.readingComments, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.replyingToComments, 'OFFICIALLY_SUPPORTED');
      assert.equal(caps.officialSupport.sendingDMs, 'RESTRICTED_24H_WINDOW');
      assert.equal(caps.appReviewRequired, true);
      assert.ok(caps.permissionsRequired.includes('pages_manage_posts'));
    });

    test('Publishes post and returns structured metadata with post URL', async () => {
      const result = await facebookPublisher.publishPost({
        contentId: 'cnt_hotel_01',
        text: 'What happens when a prospective guest calls your hotel at 11 PM?'
      });

      assert.equal(result.success, true);
      assert.ok(result.postId);
      assert.ok(result.postUrl.includes('facebook.com'));
      assert.equal(result.platform, 'facebook');
    });

    test('Enforces strict idempotency: duplicate send for same contentId is prevented', async () => {
      const contentId = 'cnt_idempotent_test';

      const firstSend = await facebookPublisher.publishPost({
        contentId,
        text: 'First dispatch of hospitality post.'
      });
      assert.equal(firstSend.success, true);

      // Attempt second send with identical contentId
      const secondSend = await facebookPublisher.publishPost({
        contentId,
        text: 'Second dispatch attempt.'
      });

      assert.equal(secondSend.duplicatePrevented, true);
      assert.equal(secondSend.postId, firstSend.postId);
    });
  });

  describe('Audience Timezone Adaptive Scheduler', () => {
    test('Calculates optimal posting time adjusted for target audience timezone', () => {
      const schedule = contentScheduler.calculateOptimalPostTime('America/New_York', 'morning');

      assert.ok(schedule.targetUtcDate instanceof Date);
      assert.equal(schedule.audienceLocalHour, 10);
      assert.equal(schedule.audienceTimezone, 'America/New_York');
      assert.ok(schedule.operatorLagosTime);
    });

    test('Validates waking hours in contact timezone to prevent midnight pings', () => {
      // 14:00 (2 PM) is within waking hours (08:00 - 20:00)
      const afternoonDate = new Date('2026-11-15T19:00:00Z'); // 2 PM in New York (EST)
      assert.equal(contentScheduler.isWithinAudienceWakingHours('America/New_York', afternoonDate), true);

      // 03:00 (3 AM) is outside waking hours
      const nightDate = new Date('2026-11-15T08:00:00Z'); // 3 AM in New York (EST)
      assert.equal(contentScheduler.isWithinAudienceWakingHours('America/New_York', nightDate), false);
    });
  });

  describe('Content Batch Planner (Presence Building)', () => {
    test('Plans and adds batch of 3 approved-format drafts and escalates proposal to Victor', async () => {
      const planResult = await contentBatchPlanner.planAndProposeContentBatch({
        batchSize: 3,
        targetPlatform: 'facebook',
        targetTimezone: 'America/New_York'
      });

      assert.ok(planResult.batchId);
      assert.equal(planResult.createdDrafts.length, 3);
      assert.ok(planResult.escalationId);

      // Verify drafts were saved in content_library with status 'draft'
      for (const draft of planResult.createdDrafts) {
        assert.equal(draft.status, 'draft');
        assert.doesNotMatch(draft.bodyText, /\bAI\b/);
      }

      // Verify escalation record was registered in database for Victor's pending review
      const pendingList = await escalationEngine.getPendingEscalations();
      assert.ok(pendingList.some(e => e._id === planResult.escalationId));
    });
  });

  describe('Publishing Engine (Autonomy & Safety Gates)', () => {
    test('Blocks publishing if global kill switch is engaged', async () => {
      await setGlobalPause(true, 'Emergency testing pause');

      const result = await publishingEngine.publishNextApprovedPost('facebook');
      assert.equal(result.published, false);
      assert.equal(result.reason, 'SYSTEM_PAUSED');
    });

    test('Blocks publishing if platform is paused', async () => {
      await setPlatformPause('facebook', true, 'Facebook maintenance');

      const result = await publishingEngine.publishNextApprovedPost('facebook');
      assert.equal(result.published, false);
      assert.equal(result.reason, 'PLATFORM_PAUSED');
    });

    test('Skips unapproved drafts and only publishes items explicitly approved by Victor', async () => {
      // 1. Add draft (status: draft)
      const draft = await contentLibrary.addDraft({
        platform: 'facebook',
        topic: 'Direct Bookings',
        bodyText: 'Recover direct reservations without high travel agency commissions.'
      });

      // Attempt publish while still in draft status -> returns no approved content
      const unapprovedAttempt = await publishingEngine.publishNextApprovedPost('facebook');
      assert.equal(unapprovedAttempt.published, false);
      assert.equal(unapprovedAttempt.reason, 'NO_APPROVED_CONTENT');

      // 2. Operator Victor approves draft
      await contentLibrary.approveDraft(draft.contentId);

      // 3. Now publishing succeeds
      const approvedAttempt = await publishingEngine.publishNextApprovedPost('facebook');
      assert.equal(approvedAttempt.published, true);
      assert.equal(approvedAttempt.post.contentId, draft.contentId);
      assert.ok(approvedAttempt.post.postId);

      // 4. Verify draft is now marked 'published' in database
      const nextItem = await contentLibrary.getNextApprovedItem('facebook');
      assert.equal(nextItem, null, 'No more approved items should remain');
    });
  });
});

// --- Regression: approved drafts must actually get published by the sweep ---
const { test: sweepTest } = require('node:test');
const assertSweep = require('node:assert/strict');
sweepTest('publishDueApprovedPosts publishes approved, due items and skips future ones', async () => {
  const { resetInMemoryDatabase } = require('../src/database/connection');
  const { contentLibrary } = require('../src/memory/contentLibrary');
  const { publishingEngine } = require('../src/agents/agent1Social/publishingEngine');
  resetInMemoryDatabase();
  const due = await contentLibrary.addDraft({ platform: 'facebook', bodyText: 'Due post body', scheduledFor: new Date(Date.now() - 1000).toISOString() });
  const future = await contentLibrary.addDraft({ platform: 'facebook', bodyText: 'Future post body', scheduledFor: new Date(Date.now() + 3600e3).toISOString() });
  await contentLibrary.approveDraft(due.contentId);
  await contentLibrary.approveDraft(future.contentId);
  const results = await publishingEngine.publishDueApprovedPosts({ maxPerRun: 5 });
  assertSweep.equal(results.length, 1);
  assertSweep.equal(results[0].contentId, due.contentId);
  assertSweep.equal(results[0].published, true);
});
