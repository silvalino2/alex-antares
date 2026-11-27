/**
 * Africa's Talking Voice Provider Implementation
 * Ground Rule: Twilio is strictly banned. Official Africa's Talking Voice API.
 * Gated behind spend_unlocks.voiceEnabled flag.
 */

const { VoiceProvider } = require('./voiceProviderInterface');
const { VoiceXmlBuilder } = require('./voiceXmlBuilder');
const { config } = require('../config');
const { logger } = require('../utils/logger');
const { recordAuditEvent } = require('../database/auditLog');

// Lazy resolver to break circular dependency with escalationEngine
function getEscalationEngine() {
  return require('../agents/agent2Escalation/escalationEngine').escalationEngine;
}

class AfricasTalkingVoiceProvider extends VoiceProvider {
  constructor(options = {}) {
    super();
    this.username = options.username || config.voice.username || 'sandbox';
    this.apiKey = options.apiKey || config.voice.apiKey || '';
    this.virtualNumber = options.virtualNumber || config.voice.virtualNumber || '+23412345678';
    this.isSandbox = this.username.toLowerCase() === 'sandbox';

    // Active session store mapping sessionId -> { escalationId, attempt, timestamp }
    this.activeSessions = new Map();
  }

  getEndpoint() {
    return this.isSandbox
      ? 'https://voice.sandbox.africastalking.com/call'
      : 'https://voice.africastalking.com/call';
  }

  /**
   * Dispatches outbound phone call to Victor via Africa's Talking
   */
  async makeOutboundCall({ to, from, spokenText, escalationId, callbackUrl }) {
    const callerId = from || this.virtualNumber;
    const destination = to || config.operator.phone;

    // In offline test mode or when API key is unset
    if (!this.apiKey || config.env === 'test') {
      const mockSessionId = `at_sess_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      this.activeSessions.set(mockSessionId, {
        escalationId,
        spokenText,
        to: destination,
        createdAt: new Date().toISOString()
      });

      logger.info('AFRICASTALKING_VOICE_MOCK_CALL_INITIATED', {
        to: destination,
        callerId,
        sessionId: mockSessionId,
        escalationId
      });

      return {
        success: true,
        sessionId: mockSessionId,
        status: 'Queued',
        mock: true
      };
    }

    const endpoint = this.getEndpoint();
    const bodyParams = new URLSearchParams({
      username: this.username,
      from: callerId,
      to: destination
    });

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'apiKey': this.apiKey,
          'Accept': 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: bodyParams.toString(),
        signal: AbortSignal.timeout(15000)
      });

      const data = await response.json();

      if (!response.ok || data.errorMessage) {
        const errorMsg = data.errorMessage || `HTTP ${response.status}`;
        logger.error('AFRICASTALKING_CALL_INITIATION_FAILED', { error: errorMsg, destination });
        throw new Error(`AFRICASTALKING_API_ERROR: ${errorMsg}`);
      }

      // Africa's Talking returns entries: [{ phoneNumber, status, sessionId }]
      const entry = Array.isArray(data.entries) ? data.entries[0] : data;
      const sessionId = entry?.sessionId || `at_${Date.now()}`;

      this.activeSessions.set(sessionId, {
        escalationId,
        spokenText,
        to: destination,
        createdAt: new Date().toISOString()
      });

      await recordAuditEvent({
        agent: 'agent_2_escalation',
        action: 'VOICE_CALL_INITIATED_AFRICASTALKING',
        output: { sessionId, to: destination, status: entry?.status || 'Queued' }
      });

      logger.info('AFRICASTALKING_OUTBOUND_CALL_DISPATCHED', {
        sessionId,
        status: entry?.status,
        destination
      });

      return {
        success: true,
        sessionId,
        status: entry?.status || 'Queued'
      };
    } catch (err) {
      logger.error('AFRICASTALKING_OUTBOUND_CALL_EXCEPTION', { error: err.message });
      throw err;
    }
  }

  /**
   * Generates Africa's Talking Voice XML when Victor answers the phone
   */
  buildCallAnswerResponse({ spokenText, dtmfCallbackUrl }) {
    const prompt = (
      `Hello Victor. This is Alex Antares automated notification. ${spokenText} ` +
      `Press 1 to acknowledge and approve. Press 2 to reject. Press 3 for operator WhatsApp transfer.`
    );

    return VoiceXmlBuilder.buildGetDigitsPrompt({
      promptText: prompt,
      callbackUrl: dtmfCallbackUrl,
      numDigits: 1,
      timeout: 25
    });
  }

  /**
   * Processes Victor's DTMF keypad press (e.g., 1, 2, or 3)
   */
  async processDtmfInput({ sessionId, dtmfDigits, isActive }) {
    const digit = String(dtmfDigits || '').trim();
    const session = this.activeSessions.get(sessionId) || {};
    const escalationId = session.escalationId;

    logger.info('AFRICASTALKING_DTMF_DIGIT_RECEIVED', { sessionId, digit, escalationId });

    let responseXml = '';
    let actionTaken = 'NO_ACTION';
    const engine = getEscalationEngine();

    if (digit === '1') {
      // Option 1: Acknowledge and Approve
      actionTaken = 'APPROVED_VIA_PHONE_KEYPAD';
      if (escalationId && engine) {
        await engine.resolve(escalationId, 'Approved by Victor via DTMF Keypad (Digit 1)');
      }
      responseXml = VoiceXmlBuilder.buildSayOnly(
        'Thank you Victor. Your approval has been confirmed and recorded. Alex Antares is executing now. Goodbye.'
      );
    } else if (digit === '2') {
      // Option 2: Reject
      actionTaken = 'REJECTED_VIA_PHONE_KEYPAD';
      if (escalationId && engine) {
        await engine.resolve(escalationId, 'Rejected by Victor via DTMF Keypad (Digit 2)');
      }
      responseXml = VoiceXmlBuilder.buildSayOnly(
        'Understood Victor. The item has been rejected and closed. Goodbye.'
      );
    } else if (digit === '3') {
      // Option 3: Request Detailed Follow-up / WhatsApp Handoff
      actionTaken = 'HANDOFF_REQUESTED';
      if (escalationId && engine) {
        await engine.acknowledge(escalationId, 'Victor requested WhatsApp transfer via DTMF (Digit 3)');
      }
      responseXml = VoiceXmlBuilder.buildSayOnly(
        'Details have been sent to your Telegram and WhatsApp console. Goodbye.'
      );
    } else {
      // Invalid input
      actionTaken = 'INVALID_DTMF_INPUT';
      responseXml = VoiceXmlBuilder.buildSayOnly(
        'Invalid selection received. Please check your Telegram console. Goodbye.'
      );
    }

    await recordAuditEvent({
      agent: 'agent_2_escalation',
      action: 'VOICE_DTMF_ACTION_EXECUTED',
      output: { sessionId, digit, actionTaken, escalationId }
    });

    return {
      xmlResponse: responseXml,
      selectedOption: parseInt(digit, 10) || null,
      actionTaken
    };
  }

  /**
   * Handles call status callbacks from Africa's Talking
   */
  async handleCallStatusWebhook(payload = {}) {
    const sessionId = payload.sessionId;
    const status = payload.status || payload.callStatus;
    const duration = payload.durationInSeconds || 0;
    const cost = payload.amount || '0.00';
    const currency = payload.currencyCode || 'KES';

    logger.info('AFRICASTALKING_CALL_STATUS_UPDATE', {
      sessionId,
      status,
      duration,
      cost: `${currency} ${cost}`
    });

    await recordAuditEvent({
      agent: 'agent_2_escalation',
      action: 'VOICE_CALL_STATUS_RECORDED',
      output: { sessionId, status, duration, cost, currency }
    });

    if (status === 'Completed' || status === 'Failed') {
      this.activeSessions.delete(sessionId);
    }

    return { handled: true, status, duration };
  }
}

const africasTalkingProvider = new AfricasTalkingVoiceProvider();

module.exports = {
  AfricasTalkingVoiceProvider,
  africasTalkingProvider
};
