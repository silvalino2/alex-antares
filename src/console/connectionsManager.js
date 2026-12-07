/**
 * Runtime Connections Manager
 * Allows Victor to inspect connection status (masked) and configure social handles,
 * Telegram, WhatsApp, Gemini, and Voice credentials directly from the Web Dashboard.
 * Ground Rule: Never log or return raw secrets/tokens in API responses or audit logs.
 */

const { config } = require('../config');
const { getDatabase } = require('../database/connection');
const { recordAuditEvent } = require('../database/auditLog');
const { logger } = require('../utils/logger');

const CONNECTIONS_COLLECTION = 'operator_connections';

const ALLOWED_CONNECTION_KEYS = [
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET',
  'OPERATOR_TELEGRAM_ALLOWED_IDS',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_ACCESS_TOKEN',
  'OPERATOR_WHATSAPP_NUMBER',
  'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
  'ESCALATION_CHANNELS',
  'FACEBOOK_PAGE_ID',
  'FACEBOOK_PAGE_ACCESS_TOKEN',
  'INSTAGRAM_BUSINESS_ACCOUNT_ID',
  'INSTAGRAM_ACCESS_TOKEN',
  'GEMINI_API_KEY',
  'AFRICASTALKING_USERNAME',
  'AFRICASTALKING_API_KEY',
  'AFRICASTALKING_VIRTUAL_NUMBER',
  'OPERATOR_PHONE',
  'APP_BASE_URL'
];

function maskSecret(val) {
  if (!val || typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (trimmed.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(12, trimmed.length - 4))}${trimmed.slice(-4)}`;
}

function sanitizeConnectionValue(key, val) {
  let clean = String(val || '').trim();
  // Strip accidental surrounding quotes
  if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
    clean = clean.slice(1, -1).trim();
  }
  // For API tokens/keys, strip "Bearer " prefix and any accidental spaces/newlines
  if (key.includes('TOKEN') || key.includes('KEY') || key.includes('SECRET')) {
    clean = clean.replace(/^Bearer\s+/i, '').replace(/\s+/g, '');
  }
  return clean;
}

class ConnectionsManager {
  /**
   * Returns masked connection status for every integration (safe to render in browser)
   */
  getConnectionsStatus() {
    const env = process.env;
    return {
      telegram: {
        label: 'Telegram Bot & Console',
        connected: Boolean((env.TELEGRAM_BOT_TOKEN || config.telegram.botToken) && (env.OPERATOR_TELEGRAM_ALLOWED_IDS || config.operator.telegramAllowedIds.length)),
        fields: {
          TELEGRAM_BOT_TOKEN: { configured: Boolean(env.TELEGRAM_BOT_TOKEN || config.telegram.botToken), preview: maskSecret(env.TELEGRAM_BOT_TOKEN || config.telegram.botToken), secret: true },
          OPERATOR_TELEGRAM_ALLOWED_IDS: { configured: Boolean(env.OPERATOR_TELEGRAM_ALLOWED_IDS || config.operator.telegramAllowedIds.length), preview: env.OPERATOR_TELEGRAM_ALLOWED_IDS || config.operator.telegramAllowedIds.join(','), secret: false },
          TELEGRAM_WEBHOOK_SECRET: { configured: Boolean(env.TELEGRAM_WEBHOOK_SECRET || config.telegram.webhookSecret), preview: maskSecret(env.TELEGRAM_WEBHOOK_SECRET || config.telegram.webhookSecret), secret: true }
        }
      },
      whatsapp: {
        label: 'WhatsApp Cloud API (Meta)',
        connected: Boolean((env.WHATSAPP_PHONE_NUMBER_ID || config.whatsapp.phoneNumberId) && (env.WHATSAPP_ACCESS_TOKEN || config.whatsapp.accessToken)),
        fields: {
          WHATSAPP_PHONE_NUMBER_ID: { configured: Boolean(env.WHATSAPP_PHONE_NUMBER_ID || config.whatsapp.phoneNumberId), preview: env.WHATSAPP_PHONE_NUMBER_ID || config.whatsapp.phoneNumberId || '', secret: false },
          WHATSAPP_ACCESS_TOKEN: { configured: Boolean(env.WHATSAPP_ACCESS_TOKEN || config.whatsapp.accessToken), preview: maskSecret(env.WHATSAPP_ACCESS_TOKEN || config.whatsapp.accessToken), secret: true },
          OPERATOR_WHATSAPP_NUMBER: { configured: Boolean(env.OPERATOR_WHATSAPP_NUMBER || config.whatsapp.operatorNumber), preview: env.OPERATOR_WHATSAPP_NUMBER || config.whatsapp.operatorNumber || '', secret: false },
          ESCALATION_CHANNELS: { configured: true, preview: env.ESCALATION_CHANNELS || config.escalationChannels.join(','), secret: false }
        }
      },
      social: {
        label: 'Instagram & Facebook (Meta Graph API)',
        connected: Boolean(
          (env.INSTAGRAM_BUSINESS_ACCOUNT_ID && (env.INSTAGRAM_ACCESS_TOKEN || env.FACEBOOK_PAGE_ACCESS_TOKEN)) ||
          (env.FACEBOOK_PAGE_ID && env.FACEBOOK_PAGE_ACCESS_TOKEN)
        ),
        fields: {
          INSTAGRAM_BUSINESS_ACCOUNT_ID: { configured: Boolean(env.INSTAGRAM_BUSINESS_ACCOUNT_ID), preview: env.INSTAGRAM_BUSINESS_ACCOUNT_ID || '', secret: false },
          INSTAGRAM_ACCESS_TOKEN: { configured: Boolean(env.INSTAGRAM_ACCESS_TOKEN), preview: maskSecret(env.INSTAGRAM_ACCESS_TOKEN), secret: true },
          FACEBOOK_PAGE_ID: { configured: Boolean(env.FACEBOOK_PAGE_ID), preview: env.FACEBOOK_PAGE_ID || '', secret: false },
          FACEBOOK_PAGE_ACCESS_TOKEN: { configured: Boolean(env.FACEBOOK_PAGE_ACCESS_TOKEN), preview: maskSecret(env.FACEBOOK_PAGE_ACCESS_TOKEN), secret: true }
        }
      },
      llm: {
        label: 'Google Gemini (Free Tier)',
        connected: Boolean(env.GEMINI_API_KEY || config.llm.geminiApiKey),
        fields: {
          GEMINI_API_KEY: { configured: Boolean(env.GEMINI_API_KEY || config.llm.geminiApiKey), preview: maskSecret(env.GEMINI_API_KEY || config.llm.geminiApiKey), secret: true }
        }
      },
      voice: {
        label: "Africa's Talking (Voice Calls)",
        connected: Boolean((env.AFRICASTALKING_API_KEY || config.voice.apiKey) && (env.AFRICASTALKING_USERNAME || config.voice.username) !== 'sandbox'),
        fields: {
          AFRICASTALKING_USERNAME: { configured: Boolean(env.AFRICASTALKING_USERNAME || config.voice.username), preview: env.AFRICASTALKING_USERNAME || config.voice.username || 'sandbox', secret: false },
          AFRICASTALKING_API_KEY: { configured: Boolean(env.AFRICASTALKING_API_KEY || config.voice.apiKey), preview: maskSecret(env.AFRICASTALKING_API_KEY || config.voice.apiKey), secret: true },
          OPERATOR_PHONE: { configured: Boolean(env.OPERATOR_PHONE || config.operator.phone), preview: env.OPERATOR_PHONE || config.operator.phone || '', secret: false }
        }
      }
    };
  }

  /**
   * Applies connection values to process.env, runtime config, and live singleton adapters
   */
  _applyToRuntime(updates) {
    for (const [key, val] of Object.entries(updates)) {
      if (!ALLOWED_CONNECTION_KEYS.includes(key)) continue;
      const clean = sanitizeConnectionValue(key, val);
      if (!clean) continue;
      process.env[key] = clean;
    }

    // Sync config object
    if (updates.APP_BASE_URL) config.appBaseUrl = process.env.APP_BASE_URL;
    if (updates.OPERATOR_PHONE) config.operator.phone = process.env.OPERATOR_PHONE;
    if (updates.OPERATOR_TELEGRAM_ALLOWED_IDS) {
      config.operator.telegramAllowedIds = process.env.OPERATOR_TELEGRAM_ALLOWED_IDS.split(',').map(s => s.trim()).filter(Boolean);
    }
    if (updates.TELEGRAM_BOT_TOKEN) config.telegram.botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (updates.TELEGRAM_WEBHOOK_SECRET) config.telegram.webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;

    if (updates.WHATSAPP_PHONE_NUMBER_ID) config.whatsapp.phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (updates.WHATSAPP_ACCESS_TOKEN) config.whatsapp.accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
    if (updates.OPERATOR_WHATSAPP_NUMBER) config.whatsapp.operatorNumber = process.env.OPERATOR_WHATSAPP_NUMBER;
    if (updates.WHATSAPP_WEBHOOK_VERIFY_TOKEN) config.whatsapp.verifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    if (updates.ESCALATION_CHANNELS) {
      config.escalationChannels = process.env.ESCALATION_CHANNELS.split(',').map(c => c.trim().toLowerCase()).filter(Boolean);
    }

    if (updates.GEMINI_API_KEY) config.llm.geminiApiKey = process.env.GEMINI_API_KEY;
    if (updates.AFRICASTALKING_USERNAME) config.voice.username = process.env.AFRICASTALKING_USERNAME;
    if (updates.AFRICASTALKING_API_KEY) config.voice.apiKey = process.env.AFRICASTALKING_API_KEY;
    if (updates.AFRICASTALKING_VIRTUAL_NUMBER) config.voice.virtualNumber = process.env.AFRICASTALKING_VIRTUAL_NUMBER;

    // Sync live singleton adapters
    try {
      const { telegramChannel } = require('../agents/agent2Escalation/channels/telegramChannel');
      telegramChannel.token = config.telegram.botToken;
      telegramChannel.primaryChatId = config.operator.telegramAllowedIds[0] || null;
    } catch (_) {}

    try {
      const { whatsappChannel } = require('../agents/agent2Escalation/channels/whatsappChannel');
      whatsappChannel.phoneNumberId = config.whatsapp.phoneNumberId;
      whatsappChannel.accessToken = config.whatsapp.accessToken;
      whatsappChannel.operatorNumber = config.whatsapp.operatorNumber;
    } catch (_) {}

    try {
      const { facebookPublisher } = require('../agents/agent1Social/facebookPublisher');
      if (process.env.FACEBOOK_PAGE_ID) facebookPublisher.pageId = process.env.FACEBOOK_PAGE_ID;
      if (process.env.FACEBOOK_PAGE_ACCESS_TOKEN) facebookPublisher.pageAccessToken = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
    } catch (_) {}

    try {
      const { instagramAdapter } = require('../agents/agent1Social/platforms/instagramAdapter');
      if (process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID) instagramAdapter.igUserId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
      if (process.env.INSTAGRAM_ACCESS_TOKEN) {
        instagramAdapter.instagramToken = process.env.INSTAGRAM_ACCESS_TOKEN;
        instagramAdapter.accessToken = process.env.INSTAGRAM_ACCESS_TOKEN;
      } else if (process.env.FACEBOOK_PAGE_ACCESS_TOKEN) {
        instagramAdapter.accessToken = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
      }
    } catch (_) {}
  }

  /**
   * Saves updated connection values in runtime and persists them in MongoDB
   */
  async updateConnections(payload = {}) {
    const validUpdates = {};
    for (const key of ALLOWED_CONNECTION_KEYS) {
      if (typeof payload[key] === 'string') {
        const clean = sanitizeConnectionValue(key, payload[key]);
        if (clean !== '') validUpdates[key] = clean;
      }
    }

    const updatedKeys = Object.keys(validUpdates);
    if (updatedKeys.length === 0) {
      return { updatedKeys: [], status: this.getConnectionsStatus() };
    }

    this._applyToRuntime(validUpdates);

    try {
      const db = getDatabase();
      const col = db.collection(CONNECTIONS_COLLECTION);
      for (const [key, value] of Object.entries(validUpdates)) {
        const existing = await col.findOne({ key });
        if (existing) {
          await col.updateOne({ key }, { $set: { key, value, updatedAt: new Date().toISOString() } });
        } else {
          await col.insertOne({ key, value, updatedAt: new Date().toISOString() });
        }
      }
    } catch (err) {
      logger.warn('CONNECTIONS_DB_PERSIST_SKIPPED', { error: err.message });
    }

    // Audit log ONLY key names, NEVER secret values
    await recordAuditEvent({
      agent: 'operator_console',
      action: 'CONNECTIONS_UPDATED_VIA_DASHBOARD',
      platform: 'dashboard',
      output: { updatedKeys }
    });

    logger.info('DASHBOARD_CONNECTIONS_UPDATED', { updatedKeys });
    return { updatedKeys, status: this.getConnectionsStatus() };
  }

  /**
   * Loads persisted dashboard connections from MongoDB on server startup
   */
  async loadPersistedConnections() {
    try {
      const db = getDatabase();
      const col = db.collection(CONNECTIONS_COLLECTION);
      const cursor = await col.find({});
      const docs = await cursor.toArray();
      if (docs && docs.length > 0) {
        const updates = {};
        for (const d of docs) {
          if (d.key && d.value) updates[d.key] = d.value;
        }
        this._applyToRuntime(updates);
        logger.info('PERSISTED_CONNECTIONS_LOADED', { count: Object.keys(updates).length });
      }
    } catch (err) {
      logger.warn('LOAD_PERSISTED_CONNECTIONS_FAILED', { error: err.message });
    }
  }

  /**
   * Registers the Telegram Webhook directly from the dashboard
   */
  async registerTelegramWebhook(baseUrl) {
    const token = process.env.TELEGRAM_BOT_TOKEN || config.telegram.botToken;
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET || config.telegram.webhookSecret;
    if (!token) {
      throw new Error('TELEGRAM_BOT_TOKEN is not configured yet.');
    }
    const cleanBase = String(baseUrl || config.appBaseUrl).replace(/\/+$/, '');
    const webhookUrl = `${cleanBase}/webhooks/telegram`;

    const endpoint = `https://api.telegram.org/bot${token}/setWebhook`;
    const body = { url: webhookUrl };
    if (secret) body.secret_token = secret;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json();
    if (!data.ok) {
      throw new Error(data.description || 'Telegram setWebhook failed');
    }
    return { ok: true, webhookUrl, telegramResponse: data };
  }
}

const connectionsManager = new ConnectionsManager();

module.exports = {
  ConnectionsManager,
  connectionsManager,
  ALLOWED_CONNECTION_KEYS,
  maskSecret
};
