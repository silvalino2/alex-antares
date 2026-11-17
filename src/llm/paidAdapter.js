/**
 * Paid LLM Adapter (Phase 1+ Unlocked Tier)
 * Ground Rule: No paid component may be enabled in code until its unlock flag is set
 * by the operator through the operator console.
 */

const { LlmProvider } = require('./providerInterface');
const { config } = require('../config');
const { logger } = require('../utils/logger');

class PaidLlmAdapter extends LlmProvider {
  constructor(options = {}) {
    super();
    this.providerName = options.provider || 'gemini_paid';
    this.modelName = options.model || 'gemini-2.0-flash-paid';
  }

  getProviderMetadata() {
    return {
      provider: this.providerName,
      model: this.modelName,
      tier: 'PAID_ENTERPRISE_TIER_PHASE_1',
      dataTrainingStatus: 'ZERO_DATA_TRAINING_ENTERPRISE_PRIVACY',
      commercialUsePermitted: true,
      piiRedactionActive: false, // Privacy guaranteed by contract
      geoGatingRequired: false
    };
  }

  getUsageStats() {
    return {
      tier: 'paid',
      active: config.spendUnlocks.paidLlmEnabled
    };
  }

  async generateText(params) {
    if (!config.spendUnlocks.paidLlmEnabled) {
      throw new Error('PAID_LLM_NOT_UNLOCKED: Operator must flip spend_unlocks.paid_llm_enabled to true before using paid adapter.');
    }

    logger.info('PAID_LLM_REQUEST_DISPATCHED', { model: this.modelName });
    // In Phase 0/mock: returns enterprise simulation
    return {
      text: `[PAID TIER RESPONSE: High fidelity completion from ${this.modelName}]`,
      model: this.modelName,
      usage: { promptTokens: 60, completionTokens: 30, totalTokens: 90 },
      finishReason: 'STOP'
    };
  }
}

module.exports = {
  PaidLlmAdapter
};
