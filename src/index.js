/**
 * Alex Antares — Main Application Entry Point
 * Persistent multi-agent system running online operations for Antares.
 */

const { config } = require('./config');
const { connectToDatabase, closeDatabase } = require('./database/connection');
const { initializeStateStore } = require('./database/stateStore');
const { jobQueue } = require('./database/jobQueue');
const { createServer } = require('./server');
const { logger } = require('./utils/logger');

async function bootstrap() {
  logger.info('STARTING_ANTARES_OPS', {
    env: config.env,
    port: config.port,
    operator: config.operator.name,
    timezone: config.operator.timezone,
    phase: config.spendUnlocks.phase
  });

  try {
    // 1. Connect to MongoDB Atlas (or in-memory mock if URI is absent/test)
    await connectToDatabase();

    // 2. Initialize Persistent State Store & Kill Switches
    await initializeStateStore();

    // 2b. Load any connections saved via the Web Dashboard
    const { connectionsManager } = require('./console/connectionsManager');
    await connectionsManager.loadPersistedConnections();

    // 3. Start Persistent Mongo-Backed Job Queue
    jobQueue.start();

    // 4. Seed Standing Background Jobs (Daily Digest, Daily Backup, Proactive Ideation, Eventful Day Designer, Autonomous Video Studio)
    const { dailyDigest } = require('./audit/dailyDigest');
    const { contentBatchPlanner } = require('./agents/agent1Social/contentBatchPlanner');
    const { designStudio } = require('./agents/agent1Social/designStudio');
    const { videoStudio } = require('./agents/agent1Social/videoStudio');
    const { contentLibrary } = require('./memory/contentLibrary');
    const { publishingEngine } = require('./agents/agent1Social/publishingEngine');
    const { getDatabase } = require('./database/connection');

    jobQueue.registerHandler('PROACTIVE_CONTENT_IDEATION', async () => {
      await contentBatchPlanner.brainstormContentIdeas({ count: 3, targetPlatform: 'instagram' });
      const nextIdeation = new Date(Date.now() + 48 * 3600 * 1000);
      await jobQueue.enqueue('PROACTIVE_CONTENT_IDEATION', {}, { runAt: nextIdeation });
    });

    const AUTO_VIDEO_TOPICS = [
      '24/7 Hospitality Booking Recovery',
      'Stop Paying 20% OTA Commissions',
      'Free Your Front Desk Team'
    ];

    // Autonomous posting cycle. Runs every 6h; posts at most once per AUTO_POST_INTERVAL_HOURS (default 24).
    // Priority: (1) anything already approved -> sweep posts it, (2) a draft that already has a real image
    // (operator-supplied design, event design) -> approve it, (3) otherwise generate: alternate motion-video
    // poster post and brainstormed post with a generated design.
    jobQueue.registerHandler('AUTO_BRAINSTORM_AND_PUBLISH', async () => {
      try {
        const col = getDatabase().collection('content_library');
        const intervalH = Number(process.env.AUTO_POST_INTERVAL_HOURS || 24);
        const all = await (await col.find({})).toArray();

        const lastPub = all.filter(i => i.status === 'published' && i.publishedAt)
          .sort((x, y) => new Date(y.publishedAt) - new Date(x.publishedAt))[0];
        const recentlyPosted = lastPub && (Date.now() - new Date(lastPub.publishedAt).getTime()) < intervalH * 0.9 * 3600e3;
        const hasApproved = all.some(i => i.status === 'approved');

        const igReady = Boolean(process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID && (process.env.INSTAGRAM_ACCESS_TOKEN || process.env.FACEBOOK_PAGE_ACCESS_TOKEN));
        const fbReady = Boolean(process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_ACCESS_TOKEN);
        const targetPlat = igReady ? 'instagram' : (fbReady ? 'facebook' : null);
        if (!targetPlat) {
          logger.error('AUTONOMOUS_POST_SKIPPED_NO_PLATFORM_CREDENTIALS');
        } else if (recentlyPosted) {
          logger.info('AUTONOMOUS_POST_SKIPPED_RECENTLY_POSTED', { lastPublishedAt: lastPub.publishedAt });
        } else if (!hasApproved) {
          const hasRealImage = i => i.designId && /\/public\/media\//.test(i.mediaUrl || '');
          let chosen = all.filter(i => i.status === 'draft' && hasRealImage(i))
            .sort((x, y) => new Date(x.createdAt) - new Date(y.createdAt))[0];

          if (!chosen) {
            const publishedCount = all.filter(i => i.status === 'published').length;
            if (publishedCount % 2 === 0) {
              const v = await videoStudio.createMotionVideo({
                topic: AUTO_VIDEO_TOPICS[(publishedCount / 2) % AUTO_VIDEO_TOPICS.length],
                aspect: '1:1',
                platform: targetPlat
              });
              chosen = { contentId: v.contentId };
            } else {
              const batch = await contentBatchPlanner.brainstormContentIdeas({ count: 1, targetPlatform: targetPlat });
              const d = batch.createdDrafts?.[0];
              if (d) {
                await designStudio.attachPosterToDraft({
                  contentId: d.contentId,
                  badge: 'ANTARES',
                  headline: String(d.hook || d.topic || 'Automated guest care').slice(0, 70),
                  subheadline: String(d.bodyText || '').split(/(?<=[.!?])\s/)[0].slice(0, 120)
                });
                chosen = { contentId: d.contentId };
              }
            }
          }

          if (chosen) {
            await col.updateOne({ contentId: chosen.contentId }, { $set: { platform: targetPlat } });
            await contentLibrary.approveDraft(chosen.contentId);
          }
        }
        if (targetPlat) await publishingEngine.publishDueApprovedPosts({ maxPerRun: 1 });
      } catch (err) {
        logger.error('AUTO_BRAINSTORM_AND_PUBLISH_FAILED', { error: err.message });
      }
      await jobQueue.enqueue('AUTO_BRAINSTORM_AND_PUBLISH', {}, { runAt: new Date(Date.now() + 6 * 3600 * 1000) });
    });

    jobQueue.registerHandler('PUBLISH_APPROVED_POSTS', async () => {
      try {
        await publishingEngine.publishDueApprovedPosts({ maxPerRun: 2 });
      } catch (err) {
        logger.error('PUBLISH_SWEEP_FAILED', { error: err.message });
      }
      await jobQueue.enqueue('PUBLISH_APPROVED_POSTS', {}, { runAt: new Date(Date.now() + 5 * 60 * 1000) });
    });

    jobQueue.registerHandler('CHECK_EVENTFUL_DAYS', async () => {
      await designStudio.runEventfulDayCheck({ date: new Date(), platform: 'instagram' });
      const nextCheck = new Date(Date.now() + 24 * 3600 * 1000);
      await jobQueue.enqueue('CHECK_EVENTFUL_DAYS', {}, { runAt: nextCheck });
    });

    jobQueue.registerHandler('AUTO_MOTION_VIDEO_CREATION', async (payload = {}) => {
      const idx = (payload.topicIndex || 0) % AUTO_VIDEO_TOPICS.length;
      await videoStudio.createMotionVideo({
        topic: AUTO_VIDEO_TOPICS[idx],
        aspect: '9:16',
        platform: 'instagram'
      });
      const nextVideo = new Date(Date.now() + 48 * 3600 * 1000);
      await jobQueue.enqueue('AUTO_MOTION_VIDEO_CREATION', { topicIndex: idx + 1 }, { runAt: nextVideo });
    });

    // Ensure at least 1 autonomous video exists on the dashboard right after startup
    const existingVideos = await videoStudio.listVideos(1);
    if (existingVideos.length === 0) {
      await videoStudio.createMotionVideo({
        topic: AUTO_VIDEO_TOPICS[0],
        aspect: '9:16',
        platform: 'instagram'
      });
    }

    const nextDigest = dailyDigest.calculateNext8AmLagos();
    await jobQueue.enqueueUnique('DAILY_DIGEST_TRIGGER', {}, { runAt: nextDigest });
    const nextBackup = new Date(Date.now() + 24 * 3600 * 1000);
    await jobQueue.enqueueUnique('DAILY_DATABASE_BACKUP', {}, { runAt: nextBackup });
    await jobQueue.enqueueUnique('PROACTIVE_CONTENT_IDEATION', {}, { runAt: new Date(Date.now() + 6 * 3600 * 1000) });
    await jobQueue.enqueueUnique('CHECK_EVENTFUL_DAYS', {}, { runAt: new Date(Date.now() + 60 * 1000) });
    await jobQueue.enqueueUnique('AUTO_MOTION_VIDEO_CREATION', { topicIndex: 1 }, { runAt: new Date(Date.now() + 24 * 3600 * 1000) });
    await jobQueue.enqueueUnique('PUBLISH_APPROVED_POSTS', {}, { runAt: new Date(Date.now() + 30 * 1000) });
    if (config.env !== 'test') {
      await jobQueue.enqueueUnique('AUTO_BRAINSTORM_AND_PUBLISH', {}, { runAt: new Date(Date.now() + 15 * 1000) });
    }

    // 5. Start HTTP Server
    const app = createServer();
    const server = app.listen(config.port, () => {
      logger.info(`ANTARES_OPS_ONLINE: Listening on http://localhost:${config.port}`);
      logger.info(`HEALTH_CHECK: http://localhost:${config.port}/health`);
    });

    // Graceful Shutdown Handler
    async function gracefulShutdown(signal) {
      logger.info(`RECEIVED_${signal}_SHUTTING_DOWN`);
      jobQueue.stop();
      server.close(async () => {
        await closeDatabase();
        logger.info('ANTARES_OPS_TERMINATED_CLEANLY');
        process.exit(0);
      });

      // Force exit after 10s if hung
      setTimeout(() => {
        logger.error('FORCED_SHUTDOWN_TIMEOUT');
        process.exit(1);
      }, 10000).unref();
    }

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  } catch (err) {
    logger.error('CRITICAL_BOOTSTRAP_FAILURE', { error: err.message, stack: err.stack });
    process.exit(1);
  }
}

if (require.main === module) {
  bootstrap();
}

module.exports = {
  bootstrap
};
