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
    this.isProcessing = false;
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
   * Enqueue only if no pending/processing job of this type exists (prevents duplicate
   * standing jobs piling up on every restart).
   */
  async enqueueUnique(jobType, payload, options = {}) {
    const col = getDatabase().collection(JOBS_COLLECTION);
    const pending = await (await col.find({ jobType, status: 'pending' })).toArray();
    if (pending.length > 0) return null;
    const processing = await (await col.find({ jobType, status: 'processing' })).toArray();
    const live = processing.filter(j => !j.lockedUntil || new Date(j.lockedUntil) > new Date());
    if (live.length > 0) return null;
    return this.enqueue(jobType, payload, options);
  }

  /**
   * Jobs stuck in 'processing' after a crash/restart never ran to completion: release them.
   */
  async recoverStaleJobs() {
    const col = getDatabase().collection(JOBS_COLLECTION);
    const stuck = await (await col.find({ status: 'processing' })).toArray();
    const now = Date.now();
    let recovered = 0;
    for (const job of stuck) {
      if (!job.lockedUntil || new Date(job.lockedUntil).getTime() < now) {
        await col.updateOne({ _id: job._id }, { $set: { status: 'pending', lockedUntil: null } });
        recovered++;
      }
    }
    if (recovered > 0) logger.warn('JOB_QUEUE_STALE_JOBS_RECOVERED', { recovered });
    return recovered;
  }

  /**
   * Process pending eligible jobs
   */
  async processNext() {
    if (!this.isRunning || this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this._processNextInner();
    } finally {
      this.isProcessing = false;
    }
  }

  async _processNextInner() {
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

        // Lock job (claim only if still pending)
        const claim = await col.updateOne(
          { _id: job._id, status: 'pending' },
          { $set: { status: 'processing', lockedUntil: new Date(Date.now() + 5 * 60000).toISOString() } }
        );
        if (!claim.matchedCount) continue;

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
    this.recoverStaleJobs().catch(err => logger.error('JOB_RECOVERY_FAILED', { error: err.message }));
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
