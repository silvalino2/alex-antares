/**
 * Voice Provider Interface
 * Ground Rule: Isolate every capability behind an adapter interface so it can be stubbed or swapped.
 * Twist Rule: Twilio is strictly banned.
 */

class VoiceProvider {
  /**
   * Places an outbound call to a target phone number
   * @param {Object} params
   * @param {string} params.to - Destination phone number (+234...)
   * @param {string} params.from - Caller ID / Virtual Number leased from provider
   * @param {string} params.spokenText - Summary to be converted to speech
   * @param {string} params.escalationId - Associated escalation reference ID
   * @param {string} params.callbackUrl - URL where provider fetches call instructions upon answer
   * @returns {Promise<{ success: boolean, sessionId: string, status: string }>}
   */
  async makeOutboundCall(params) {
    throw new Error('makeOutboundCall() must be implemented by voice provider subclass');
  }

  /**
   * Builds provider-specific Voice XML / instruction payload upon call pickup
   * @param {Object} params
   * @param {string} params.spokenText
   * @param {string[]} [params.options]
   * @param {string} params.dtmfCallbackUrl
   * @returns {string} XML string
   */
  buildCallAnswerResponse(params) {
    throw new Error('buildCallAnswerResponse() must be implemented by voice provider subclass');
  }

  /**
   * Processes DTMF touch-tone keypad input from the operator
   * @param {Object} params
   * @param {string} params.sessionId
   * @param {string} params.dtmfDigits
   * @param {string} [params.callerNumber]
   * @returns {Promise<{ xmlResponse: string, selectedOption: number, actionTaken: string }>}
   */
  async processDtmfInput(params) {
    throw new Error('processDtmfInput() must be implemented by voice provider subclass');
  }

  /**
   * Handles call status lifecycle webhooks (e.g. Answered, Completed, Busy, Failed)
   * @param {Object} payload
   * @returns {Promise<{ handled: boolean, status: string, duration?: number }>}
   */
  async handleCallStatusWebhook(payload) {
    throw new Error('handleCallStatusWebhook() must be implemented by voice provider subclass');
  }
}

module.exports = {
  VoiceProvider
};
