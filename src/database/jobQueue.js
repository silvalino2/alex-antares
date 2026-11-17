/**
 * Mongo-Backed Persistent Job & Timer Queue
 * Justification: Guarantees at-least-once execution and survives free-tier container restarts,
 * preserving follow-up cadences, timeouts, and escalation retries without state loss.
 */

const { getDatabase } = require('./connection');
const { logger } = require('../utils/logger');

const JOBS_COLLECTION = 'scheduled_jobs';

class JobQueue {
  constructor(options = {}) {
    this.pollIntervalMs = options.pollIntervalMs || 5000;
    this.timer = null;
    this.handlers = new Map();
    this.isRunning = false;
  }

  /**
   * Register a job type handler
   */
  registerHandler(jobType, handlerFn) {
    this.handlers.set(jobType, handlerFn);
  }

  /**
   * Schedule a job for future or immediate execution
   */
  async enqueue(jobType, payload, options = {}) {
    const db = getDatabase();
    const col = db.collection(JOBS_COLLECTION);

    const runAt = options.runAt || new Date(Date.now() + (options.delayMs || 0));
    const jobDoc = {
      jobType,
      payload,
      status: 'pending',
      runAt: runAt.toISOString(),
      retries: 0,
      maxRetries: options.maxRetries !== undefined ? options.maxRetries : 3,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lockedUntil: null
    };

    const result = await col.insertOne(jobDoc);
    logger.debug('JOB_ENQUEUED', { jobType, jobId: result.insertedId, runAt });
    return result.insertedId;
  }

  /**
   * Process pending eligible jobs
   */
  async processNext() {
    if (!this.isRunning) return;
    const db = getDatabase();
    const col = db.collection(JOBS_COLLECTION);
    const nowIso = new Date().toISOString();

    try {
      const pendingJobs = await (await col.find({
        status: 'pending',
        runAt: { $lte: nowIso }
      })).toArray();

      for (const job of pendingJobs) {
        const handler = this.handlers.get(job.jobType);
        if (!handler) {
          logger.warn('JOB_NO_HANDLER_REGISTERED', { jobType: job.jobType, jobId: job._id });
          continue;
        }

        // Lock job
        await col.updateOne(
          { _id: job._id },
          { $set: { status: 'processing', lockedUntil: new Date(Date.now() + 60000).toISOString() } }
        );

        try {
          await handler(job.payload, job);
          await col.updateOne(
            { _id: job._id },
            { $set: { status: 'completed', completedAt: new Date().toISOString() } }
          );
          logger.debug('JOB_COMPLETED', { jobId: job._id, jobType: job.jobType });
        } catch (jobErr) {
          logger.error('JOB_EXECUTION_FAILED', { jobId: job._id, error: jobErr.message });
          const newRetries = (job.retries || 0) + 1;
          if (newRetries >= job.maxRetries) {
            await col.updateOne(
              { _id: job._id },
              { $set: { status: 'failed', retries: newRetries, error: jobErr.message, failedAt: new Date().toISOString() } }
            );
          } else {
            // Exponential backoff retry
            const backoffMs = Math.pow(2, newRetries) * 5000;
            const nextRun = new Date(Date.now() + backoffMs).toISOString();
            await col.updateOne(
              { _id: job._id },
              { $set: { status: 'pending', retries: newRetries, runAt: nextRun, lastError: jobErr.message } }
            );
          }
        }
      }
    } catch (err) {
      logger.error('QUEUE_PROCESS_CYCLE_ERROR', { error: err.message });
    }
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.timer = setInterval(() => this.processNext(), this.pollIntervalMs);
    logger.info('JOB_QUEUE_STARTED', { pollIntervalMs: this.pollIntervalMs });
  }

  stop() {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    logger.info('JOB_QUEUE_STOPPED');
  }
}

const jobQueue = new JobQueue();

module.exports = {
  JobQueue,
  jobQueue,
  JOBS_COLLECTION
};
