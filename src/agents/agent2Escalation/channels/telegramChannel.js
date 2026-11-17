/**
 * Telegram Free Notification & Console Channel (Phase 0)
 * Uses native fetch to deliver escalation notifications and receive operator replies.
 */

const { config } = require('../../../config');
const { logger } = require('../../../utils/logger');
const { mockChannel } = require('./mockChannel');

class TelegramChannel {
  constructor() {
    this.token = config.telegram.botToken;
    this.primaryChatId = config.operator.telegramAllowedIds[0] || null;
  }

  async sendMessage({ recipient, text, replyMarkup = null }) {
    const targetChatId = recipient || this.primaryChatId;

    // Use mock channel in test or when token is not configured
    if (!this.token || config.env === 'test' || !targetChatId) {
      logger.info('TELEGRAM_MOCK_DISPATCH', {
        targetChatId: targetChatId || 'NO_CHAT_ID',
        textPreview: text.substring(0, 80)
      });
      return mockChannel.sendMessage({ recipient: targetChatId, text, options: { replyMarkup } });
    }

    const endpoint = `https://api.telegram.org/bot${this.token}/sendMessage`;
    const payload = {
      chat_id: targetChatId,
      text,
      parse_mode: 'Markdown'
    };

    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000)
      });

      const data = await response.json();
      if (!data.ok) {
        throw new Error(`TELEGRAM_API_ERROR: ${data.description || 'Unknown error'}`);
      }

      logger.info('TELEGRAM_MESSAGE_DELIVERED', {
        messageId: data.result?.message_id,
        chatId: targetChatId
      });

      return { ok: true, messageId: data.result?.message_id };
    } catch (err) {
      logger.error('TELEGRAM_SEND_FAILED', { error: err.message, targetChatId });
      // Fallback record to mock channel so message is never lost
      return mockChannel.sendMessage({ recipient: targetChatId, text });
    }
  }
}

const telegramChannel = new TelegramChannel();

module.exports = {
  TelegramChannel,
  telegramChannel
};
