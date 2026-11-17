/**
 * LLM Provider Interface
 * Ground Rule: Isolate every capability behind an adapter interface so it can be stubbed or swapped.
 */

class LlmProvider {
  /**
   * Generates text completion or structured response
   * @param {Object} params
   * @param {string} params.prompt
   * @param {string} [params.systemInstruction]
   * @param {number} [params.temperature]
   * @param {number} [params.maxTokens]
   * @param {Object} [params.contextMetadata]
   * @returns {Promise<{ text: string, model: string, usage: Object, finishReason: string }>}
   */
  async generateText(params) {
    throw new Error('generateText() must be implemented by adapter subclass');
  }

  /**
   * Returns provider metadata, tier, and training terms status
   */
  getProviderMetadata() {
    throw new Error('getProviderMetadata() must be implemented by adapter subclass');
  }

  /**
   * Returns current session usage counters
   */
  getUsageStats() {
    throw new Error('getUsageStats() must be implemented by adapter subclass');
  }
}

module.exports = {
  LlmProvider
};
