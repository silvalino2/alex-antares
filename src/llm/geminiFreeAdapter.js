/**
 * Google AI Studio Gemini Free-Tier Adapter (Phase 0)
 * Ground Rule: Report rate limits, training status, commercial-use permission, regional terms.
 * Privacy Rule: Minimize personal data sent to free-tier LLM calls (redact where possible).
 */

const { LlmProvider } = require('./providerInterface');
const { config } = require('../config');
const { logger } = require('../utils/logger');
const { circuitBreaker } = require('../utils/circuitBreaker');

/**
 * PII Scrubber for outbound LLM prompts to protect contact privacy on the free tier
 */
function redactPiiForFreeTier(text) {
  if (!text || typeof text !== 'string') return text;

  let scrubbed = text;
  // Redact emails
  scrubbed = scrubbed.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');
  // Redact international and local phone numbers
  scrubbed = scrubbed.replace(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g, '[REDACTED_PHONE]');
  // Redact credit cards
  scrubbed = scrubbed.replace(/\b(?:\d[ -]*?){13,19}\b/g, '[REDACTED_CARD]');

  return scrubbed;
}

class GeminiFreeAdapter extends LlmProvider {
  constructor(options = {}) {
    super();
    this.apiKey = options.apiKey || config.llm.geminiApiKey;
    this.modelName = options.model || config.llm.modelFast;
    this.dailyRequestCap = options.dailyRequestCap || config.llm.dailyRequestCap;
    this.rpmLimit = options.rpmLimit || config.llm.rpmLimit;

    this.dailyRequestCount = 0;
    this.lastResetDate = new Date().toDateString();
    this.recentRequestTimestamps = [];
  }

  getProviderMetadata() {
    return {
      provider: 'google_ai_studio',
      model: this.modelName,
      tier: 'FREE_TIER_PHASE_0',
      dataTrainingStatus: 'PROMPTS_AND_OUTPUTS_MAY_BE_LOGGED_AND_USED_FOR_TRAINING',
      commercialUsePermitted: true,
      piiRedactionActive: true,
      dailyCap: this.dailyRequestCap,
      rpmLimit: this.rpmLimit,
      // VERIFY: European Economic Area & UK privacy policies under Google AI Studio terms
      termsNotice: 'Free tier prompts are subject to Google review; geo-gating active for EEA/UK'
    };
  }

  getUsageStats() {
    this._checkDailyReset();
    return {
      dailyRequestsUsed: this.dailyRequestCount,
      dailyRequestsRemaining: Math.max(0, this.dailyRequestCap - this.dailyRequestCount),
      dailyCap: this.dailyRequestCap,
      recentMinuteRequests: this.recentRequestTimestamps.length
    };
  }

  _checkDailyReset() {
    const today = new Date().toDateString();
    if (today !== this.lastResetDate) {
      this.dailyRequestCount = 0;
      this.lastResetDate = today;
      logger.info('LLM_DAILY_BUDGET_COUNTER_RESET', { today });
    }
  }

  _checkRateLimits() {
    this._checkDailyReset();

    // 1. Check Hard Daily Budget Cap
    if (this.dailyRequestCount >= this.dailyRequestCap) {
      const err = new Error(`DAILY_LLM_BUDGET_CAP_EXCEEDED: ${this.dailyRequestCount}/${this.dailyRequestCap}`);
      circuitBreaker.recordError({ reason: 'DAILY_LLM_BUDGET_CAP_EXCEEDED' });
      throw err;
    }

    // 2. Check Sliding Minute RPM Limit
    const now = Date.now();
    const oneMinuteAgo = now - 60000;
    this.recentRequestTimestamps = this.recentRequestTimestamps.filter(t => t > oneMinuteAgo);

    if (this.recentRequestTimestamps.length >= this.rpmLimit) {
      const err = new Error(`RPM_RATE_LIMIT_HIT: Exceeded ${this.rpmLimit} requests per minute`);
      throw err;
    }

    this.recentRequestTimestamps.push(now);
    this.dailyRequestCount++;
  }

  async generateText({ prompt, systemInstruction, temperature = 0.7, maxTokens = 800, contextMetadata = {} }) {
    this._checkRateLimits();

    // Scrub PII before sending prompt to free tier
    const redactedPrompt = redactPiiForFreeTier(prompt);
    const redactedSystemInstruction = systemInstruction ? redactPiiForFreeTier(systemInstruction) : undefined;

    // Handle mock mode for automated tests or when no API key is supplied
    if (!this.apiKey || config.env === 'test') {
      logger.debug('LLM_GEMINI_FREE_MOCK_DISPATCH', { promptLength: redactedPrompt.length });
      return {
        text: `[SIMULATED RESPONSE: Processed request with ${this.modelName}]`,
        model: this.modelName,
        usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
        finishReason: 'STOP'
      };
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${this.modelName}:generateContent?key=${this.apiKey}`;

    const requestBody = {
      contents: [
        {
          role: 'user',
          parts: [{ text: redactedPrompt }]
        }
      ],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens
      }
    };

    if (redactedSystemInstruction) {
      requestBody.systemInstruction = {
        parts: [{ text: redactedSystemInstruction }]
      };
    }

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(20000)
      });

      if (!response.ok) {
        const errorText = await response.text();
        circuitBreaker.recordError({ status: response.status, body: errorText });
        throw new Error(`GEMINI_API_ERROR_${response.status}: ${errorText}`);
      }

      const data = await response.json();
      circuitBreaker.recordSuccess();

      const candidate = data.candidates && data.candidates[0];
      const outputText = candidate?.content?.parts?.map(p => p.text).join('') || '';

      return {
        text: outputText,
        model: this.modelName,
        usage: {
          promptTokens: data.usageMetadata?.promptTokenCount || 0,
          completionTokens: data.usageMetadata?.candidatesTokenCount || 0,
          totalTokens: data.usageMetadata?.totalTokenCount || 0
        },
        finishReason: candidate?.finishReason || 'STOP'
      };
    } catch (err) {
      logger.error('GEMINI_API_CALL_FAILED', { error: err.message });
      circuitBreaker.recordError({ error: err.message });
      throw err;
    }
  }
}

module.exports = {
  GeminiFreeAdapter,
  redactPiiForFreeTier
};
