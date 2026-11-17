/**
 * Circuit Breaker & Rate Limiter
 * Automatically trips, pauses outbound sending, and triggers operator escalation
 * when consecutive errors or error rates exceed configurable safety thresholds.
 */

const { config } = require('../config');
const { logger } = require('./logger');

class CircuitBreaker {
  constructor(options = {}) {
    this.threshold = options.threshold || config.security.circuitBreakerErrorThreshold;
    this.windowMs = options.windowMs || config.security.circuitBreakerWindowMs;
    this.errorTimestamps = [];
    this.isTripped = false;
    this.onTripCallback = null;
  }

  onTrip(callback) {
    this.onTripCallback = callback;
  }

  recordSuccess() {
    // Prune old errors
    this.prune();
  }

  recordError(errorContext = {}) {
    const now = Date.now();
    this.errorTimestamps.push(now);
    this.prune();

    logger.warn('CIRCUIT_BREAKER_ERROR_RECORDED', {
      recentErrorCount: this.errorTimestamps.length,
      threshold: this.threshold,
      errorContext
    });

    if (this.errorTimestamps.length >= this.threshold && !this.isTripped) {
      this.trip(errorContext);
    }
  }

  prune() {
    const cutoff = Date.now() - this.windowMs;
    this.errorTimestamps = this.errorTimestamps.filter(t => t > cutoff);
  }

  trip(context = {}) {
    this.isTripped = true;
    logger.error('CIRCUIT_BREAKER_TRIPPED_SYSTEM_PAUSED', {
      errorCount: this.errorTimestamps.length,
      windowMs: this.windowMs,
      context
    });

    if (this.onTripCallback) {
      try {
        this.onTripCallback({
          reason: 'CIRCUIT_BREAKER_THRESHOLD_EXCEEDED',
          errorCount: this.errorTimestamps.length,
          context
        });
      } catch (err) {
        logger.error('CIRCUIT_BREAKER_CALLBACK_ERROR', { error: err.message });
      }
    }
  }

  reset() {
    this.isTripped = false;
    this.errorTimestamps = [];
    logger.info('CIRCUIT_BREAKER_MANUALLY_RESET');
  }

  status() {
    this.prune();
    return {
      tripped: this.isTripped,
      recentErrors: this.errorTimestamps.length,
      threshold: this.threshold,
      windowMs: this.windowMs
    };
  }
}

const circuitBreaker = new CircuitBreaker();

module.exports = {
  CircuitBreaker,
  circuitBreaker
};
