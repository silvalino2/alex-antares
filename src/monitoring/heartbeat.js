/**
 * External Heartbeat & Health Monitoring Module
 * Ground Rule: Independent external heartbeat design that alerts the operator through
 * a channel not hosted on the same machine.
 * Provides comprehensive health inspection, database check, queue diagnostics, and external monitor pings.
 */

const http = require('http');
const https = require('https');
const { getDatabase } = require('../database/connection');
const { getSystemState } = require('../database/stateStore');
const { jobQueue, JOBS_COLLECTION } = require('../database/jobQueue');
const { config } = require('../config');
const { logger } = require('../utils/logger');

class HeartbeatMonitor {
  /**
   * Performs deep multi-subsystem diagnostic health inspection
   *
   * @returns {Promise<Object>} Comprehensive health report
   */
  async getComprehensiveHealth() {
    const startTime = Date.now();
    const systemState = getSystemState();

    // 1. Database Ping & Latency Check
    let dbStatus = 'disconnected';
    let dbLatencyMs = null;
    try {
      const db = getDatabase();
      const pingStart = Date.now();
      // Simple probe query
      await db.collection('system_state').findOne({});
      dbLatencyMs = Date.now() - pingStart;
      dbStatus = 'connected';
    } catch (err) {
      dbStatus = 'error';
      logger.error('HEALTH_CHECK_DB_PROBE_FAILED', { error: err.message });
    }

    // 2. Job Queue Health
    let queueStatus = { isRunning: jobQueue.isRunning, pendingJobs: 0, failedJobs: 0 };
    try {
      const db = getDatabase();
      const col = db.collection(JOBS_COLLECTION);
      const pending = await (await col.find({ status: 'pending' })).toArray();
      const failed = await (await col.find({ status: 'failed' })).toArray();
      queueStatus = {
        isRunning: jobQueue.isRunning,
        pendingJobs: pending.length,
        failedJobs: failed.length
      };
    } catch (err) {
      logger.error('HEALTH_CHECK_QUEUE_PROBE_FAILED', { error: err.message });
    }

    // 3. Memory & Process Metrics
    const mem = process.memoryUsage();
    const memoryMetrics = {
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10
    };

    // Determine overall health state
    const isDegraded = dbStatus !== 'connected' || queueStatus.failedJobs > 5 || systemState.systemPaused;
    const overallStatus = isDegraded ? 'degraded' : 'healthy';

    return {
      status: overallStatus,
      service: 'antares-ops',
      phase: systemState.spendUnlocks.phase,
      systemPaused: systemState.systemPaused,
      paymentsPaused: systemState.paymentsPaused,
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs
      },
      jobQueue: queueStatus,
      memory: memoryMetrics,
      spendUnlocks: systemState.spendUnlocks,
      uptimeSeconds: Math.floor(process.uptime()),
      checkDurationMs: Date.now() - startTime,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Pings an external independent monitor (Better Stack / Healthchecks.io / UptimeRobot)
   * If Antares goes down, the external service triggers independent SMS/Telegram alerts to Victor.
   *
   * @param {string} pingUrl - Outbound ping webhook URL
   * @returns {Promise<{ success: boolean, statusCode?: number, error?: string }>}
   */
  async sendExternalHeartbeatPing(pingUrl) {
    if (!pingUrl) {
      return { success: false, error: 'NO_PING_URL_CONFIGURED' };
    }

    return new Promise((resolve) => {
      try {
        const client = pingUrl.startsWith('https') ? https : http;
        const req = client.get(pingUrl, { timeout: 8000 }, (res) => {
          logger.debug('EXTERNAL_HEARTBEAT_PING_DISPATCHED', {
            url: pingUrl,
            statusCode: res.statusCode
          });
          resolve({ success: res.statusCode >= 200 && res.statusCode < 300, statusCode: res.statusCode });
        });

        req.on('error', (err) => {
          logger.warn('EXTERNAL_HEARTBEAT_PING_FAILED', { url: pingUrl, error: err.message });
          resolve({ success: false, error: err.message });
        });

        req.on('timeout', () => {
          req.destroy();
          logger.warn('EXTERNAL_HEARTBEAT_PING_TIMEOUT', { url: pingUrl });
          resolve({ success: false, error: 'TIMEOUT' });
        });
      } catch (err) {
        resolve({ success: false, error: err.message });
      }
    });
  }
}

const heartbeatMonitor = new HeartbeatMonitor();

module.exports = {
  heartbeatMonitor,
  HeartbeatMonitor
};
