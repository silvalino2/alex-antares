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

    jobQueue.registerHandler('AUTO_BRAINSTORM_AND_PUBLISH', async () => {
      try {
        const batch = await contentBatchPlanner.brainstormContentIdeas({ count: 3, targetPlatform: 'instagram' });
        const firstDraft = batch.createdDrafts?.[0];
        if (firstDraft) {
          const baseUrl = String(config.appBaseUrl || '').replace(/\/+$/, '');
          const publicPngUrl = `${baseUrl}/public/assets/antares-post-default.png`;
          await getDatabase().collection('content_library').updateOne(
            { contentId: firstDraft.contentId },
            { $set: { mediaUrl: publicPngUrl } }
          );
          await contentLibrary.approveDraft(firstDraft.contentId, 'Alex Antares (Autonomous Startup Publish)');
          const connStatus = connectionsManager.getConnectionsStatus();
          if (connStatus.social.connected) {
            const targetPlat = (process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID && (process.env.INSTAGRAM_ACCESS_TOKEN || process.env.FACEBOOK_PAGE_ACCESS_TOKEN))
              ? 'instagram'
              : 'facebook';
            const pubRes = await publishingEngine.publishNextApprovedPost(targetPlat, firstDraft.contentId);
            logger.info('AUTONOMOUS_POST_RESULT', { targetPlat, published: pubRes.published, reason: pubRes.reason || null });
          } else {
            logger.info('AUTONOMOUS_POST_SKIPPED_NO_SOCIAL_TOKEN');
          }
        }
      } catch (err) {
        logger.error('AUTO_BRAINSTORM_AND_PUBLISH_FAILED', { error: err.message });
      }
      await jobQueue.enqueue('AUTO_BRAINSTORM_AND_PUBLISH', {}, { runAt: new Date(Date.now() + 24 * 3600 * 1000) });
    });

    jobQueue.registerHandler('CHECK_EVENTFUL_DAYS', async () => {
      await designStudio.runEventfulDayCheck({ date: new Date(), platform: 'instagram' });
      const nextCheck = new Date(Date.now() + 24 * 3600 * 1000);
      await jobQueue.enqueue('CHECK_EVENTFUL_DAYS', {}, { runAt: nextCheck });
    });

    const AUTO_VIDEO_TOPICS = [
      '24/7 Hospitality Booking Recovery',
      'Stop Paying 20% OTA Commissions',
      'Free Your Front Desk Team'
    ];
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
    await jobQueue.enqueue('DAILY_DIGEST_TRIGGER', {}, { runAt: nextDigest });
    const nextBackup = new Date(Date.now() + 24 * 3600 * 1000);
    await jobQueue.enqueue('DAILY_DATABASE_BACKUP', {}, { runAt: nextBackup });
    await jobQueue.enqueue('PROACTIVE_CONTENT_IDEATION', {}, { runAt: new Date(Date.now() + 6 * 3600 * 1000) });
    await jobQueue.enqueue('CHECK_EVENTFUL_DAYS', {}, { runAt: new Date(Date.now() + 60 * 1000) });
    await jobQueue.enqueue('AUTO_MOTION_VIDEO_CREATION', { topicIndex: 1 }, { runAt: new Date(Date.now() + 24 * 3600 * 1000) });
    if (config.env !== 'test') {
      await jobQueue.enqueue('AUTO_BRAINSTORM_AND_PUBLISH', {}, { runAt: new Date(Date.now() + 15 * 1000) });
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
