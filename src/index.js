/**
 * Antares Ops — Main Application Entry Point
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

    // 3. Start Persistent Mongo-Backed Job Queue
    jobQueue.start();

    // 4. Seed Standing Background Jobs (Daily Digest & Daily Backup)
    const { dailyDigest } = require('./audit/dailyDigest');
    const nextDigest = dailyDigest.calculateNext8AmLagos();
    await jobQueue.enqueue('DAILY_DIGEST_TRIGGER', {}, { runAt: nextDigest });
    const nextBackup = new Date(Date.now() + 24 * 3600 * 1000);
    await jobQueue.enqueue('DAILY_DATABASE_BACKUP', {}, { runAt: nextBackup });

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
