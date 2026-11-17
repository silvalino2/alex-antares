/**
 * Unified LLM Gateway & Dispatcher
 * Controls model routing, budget caps, per-contact geo-gating, and safety validation.
 */

const { GeminiFreeAdapter } = require('./geminiFreeAdapter');
const { PaidLlmAdapter } = require('./paidAdapter');
const { config } = require('../config');
const { checkGeoGating } = require('../security/geoGating');
const { circuitBreaker } = require('../utils/circuitBreaker');
const { logger } = require('../utils/logger');
const { isSystemPaused } = require('../database/stateStore');

const freeAdapter = new GeminiFreeAdapter();
const paidAdapter = new PaidLlmAdapter();

/**
 * Executes an LLM generation with all guardrails applied.
 *
 * @param {Object} params
 * @param {string} params.prompt - Formatted prompt (with untrusted data wrapped)
 * @param {string} [params.systemInstruction]
 * @param {string} [params.contactCountry] - Contact ISO country code for geo-gating
 * @param {string} [params.tierPreference] - 'fast' | 'quality'
 * @param {number} [params.temperature]
 * @param {number} [params.maxTokens]
 * @param {Object} [params.contextMetadata]
 */
async function executeLlmTask(params) {
  // 1. Check Global Pause
  if (isSystemPaused()) {
    throw new Error('SYSTEM_PAUSED: LLM execution blocked by global kill switch.');
  }

  // 2. Check Circuit Breaker
  if (circuitBreaker.isTripped) {
    throw new Error('CIRCUIT_BREAKER_TRIPPED: Outbound LLM generation paused due to error spike.');
  }

  // 3. Geo-Gating Pre-Flight Check (Enforces Free-Tier Terms & Privacy)
  if (params.contactCountry) {
    const geoCheck = checkGeoGating(params.contactCountry);
    if (!geoCheck.allowed) {
      logger.warn('LLM_EXECUTION_BLOCKED_BY_GEO_GATING', {
        country: params.contactCountry,
        reason: geoCheck.reason
      });
      return {
        blocked: true,
        reason: geoCheck.reason,
        geoGated: true,
        message: geoCheck.message
      };
    }
  }

  // 4. Select Adapter based on operator spend unlock flag
  const isPaidUnlocked = config.spendUnlocks.paidLlmEnabled;
  const activeAdapter = isPaidUnlocked ? paidAdapter : freeAdapter;

  const startTime = Date.now();
  try {
    const result = await activeAdapter.generateText(params);
    const latencyMs = Date.now() - startTime;

    logger.debug('LLM_CALL_SUCCESSFUL', {
      model: result.model,
      tokens: result.usage?.totalTokens,
      latencyMs
    });

    return {
      blocked: false,
      text: result.text,
      model: result.model,
      usage: result.usage,
      latencyMs,
      tier: activeAdapter.getProviderMetadata().tier
    };
  } catch (err) {
    logger.error('LLM_GATEWAY_EXECUTION_ERROR', { error: err.message });
    throw err;
  }
}

function getLlmStatus() {
  const isPaid = config.spendUnlocks.paidLlmEnabled;
  const active = isPaid ? paidAdapter : freeAdapter;
  return {
    activeTier: isPaid ? 'PAID' : 'FREE',
    metadata: active.getProviderMetadata(),
    usage: active.getUsageStats(),
    circuitBreaker: circuitBreaker.status()
  };
}

module.exports = {
  executeLlmTask,
  getLlmStatus,
  freeAdapter,
  paidAdapter
};
