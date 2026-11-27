/**
 * WhatsApp Cloud API Channel (Meta Graph API)
 * Delivers escalation notifications to Victor's WhatsApp and supports replies.
 * Ground Rule: Official Meta Graph API only. Never Twilio. No hardcoded secrets.
 */

const { config } = require('../../../config');
const { logger } = require('../../../utils/logger');
const { mockChannel } = require('./mockChannel');

class WhatsAppChannel {
  constructor(options = {}) {
    this.phoneNumberId = options.phoneNumberId || config.whatsapp.phoneNumberId;
    this.accessToken = options.accessToken || config.whatsapp.accessToken;
    this.operatorNumber = options.operatorNumber || config.whatsapp.operatorNumber;
    this.apiVersion = options.apiVersion || config.whatsapp.apiVersion || 'v21.0';
  }

  /**
   * Normalizes phone number to digits-only format expected by Meta WhatsApp Cloud API (e.g. 2348000000000)
   */
  _normalizePhone(phone) {
    return String(phone || '').replace(/[^0-9]/g, '');
  }

  isConfigured() {
    return Boolean(this.phoneNumberId && this.accessToken && this._normalizePhone(this.operatorNumber));
  }

  /**
   * Sends a WhatsApp text message to Victor (or specified recipient)
   */
  async sendMessage({ recipient, text }) {
    const targetNumber = this._normalizePhone(recipient || this.operatorNumber);

    if (!this.phoneNumberId || !this.accessToken || config.env === 'test' || !targetNumber) {
      logger.info('WHATSAPP_MOCK_DISPATCH', {
        targetNumber: targetNumber || 'NO_WHATSAPP_NUMBER',
        textPreview: (text || '').substring(0, 80)
      });
      return mockChannel.sendMessage({
        recipient: targetNumber ? `whatsapp:${targetNumber}` : 'whatsapp:mock',
        text,
        options: { channel: 'whatsapp' }
      });
    }

    const endpoint = `https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: targetNumber,
      type: 'text',
      text: {
        preview_url: false,
        body: text
      }
    };

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.accessToken}`
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000)
      });

      const data = await response.json();
      if (!response.ok || data.error) {
        throw new Error(`WHATSAPP_API_ERROR: ${data.error?.message || `HTTP ${response.status}`}`);
      }

      const messageId = data.messages?.[0]?.id || null;
      logger.info('WHATSAPP_MESSAGE_DELIVERED', {
        messageId,
        targetNumber
      });

      return { ok: true, messageId, channel: 'whatsapp' };
    } catch (err) {
      logger.error('WHATSAPP_SEND_FAILED', { error: err.message, targetNumber });
      return mockChannel.sendMessage({
        recipient: `whatsapp:${targetNumber}`,
        text,
        options: { channel: 'whatsapp', fallbackFromError: err.message }
      });
    }
  }
}

const whatsappChannel = new WhatsAppChannel();

module.exports = {
  WhatsAppChannel,
  whatsappChannel
};
