/**
 * Configuration Module for Alex Antares
 * Ground Rule: All secrets live in environment variables. Never hardcode.
 * Non-negotiable: Spend unlocks default to false until explicit operator action.
 */

require('dotenv').config();
const { DEFAULT_EEA_UK_CH_COUNTRIES } = require('./constants');
const { logger } = require('../utils/logger');

function parseBoolean(val, defaultVal = false) {
  if (val === undefined || val === null || val === '') return defaultVal;
  return String(val).trim().toLowerCase() === 'true' || String(val).trim() === '1';
}

function parseNumber(val, defaultVal) {
  const parsed = parseInt(val, 10);
  return isNaN(parsed) ? defaultVal : parsed;
}

function parseList(val, defaultVal = []) {
  if (!val) return defaultVal;
  return val.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
}

const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseNumber(process.env.PORT, 3000),
  appBaseUrl: process.env.APP_BASE_URL ||
    (process.env.RENDER_EXTERNAL_URL ? process.env.RENDER_EXTERNAL_URL : '') ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'http://localhost:3000'),

  // If false (default outside tests), a post with no live token is NOT marked published.
  allowSimulatedPublish: process.env.NODE_ENV === 'test' || parseBoolean(process.env.ALLOW_SIMULATED_PUBLISH, false),

  // OPERATOR SETTINGS
  operator: {
    name: process.env.OPERATOR_NAME || 'Victor',
    timezone: process.env.OPERATOR_TIMEZONE || 'Africa/Lagos',
    phone: process.env.OPERATOR_PHONE || '+2348000000000',
    telegramAllowedIds: (process.env.OPERATOR_TELEGRAM_ALLOWED_IDS || '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean),
    apiKey: process.env.OPERATOR_API_KEY || 'dev_operator_key_change_in_production'
  },

  // DATABASE
  database: {
    uri: process.env.MONGODB_URI || '',
    dbName: process.env.MONGODB_DB_NAME || 'antares_ops'
  },

  // TELEGRAM
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN || '',
    webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || ''
  },

  // WHATSAPP (META CLOUD API - OPERATOR ESCALATION & CONSOLE)
  whatsapp: {
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || '',
    operatorNumber: process.env.OPERATOR_WHATSAPP_NUMBER || process.env.OPERATOR_PHONE || '',
    verifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || 'alex_antares_wa_verify',
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0'
  },

  // ESCALATION CHANNELS (comma-separated: telegram, whatsapp)
  escalationChannels: (process.env.ESCALATION_CHANNELS || 'telegram,whatsapp')
    .split(',')
    .map(c => c.trim().toLowerCase())
    .filter(Boolean),

  // LLM LAYER (PHASE 0: GOOGLE AI STUDIO / GEMINI FREE TIER)
  llm: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    modelFast: process.env.GEMINI_MODEL_FAST || 'gemini-2.0-flash',
    modelQuality: process.env.GEMINI_MODEL_QUALITY || 'gemini-2.0-flash',
    dailyRequestCap: parseNumber(process.env.GEMINI_DAILY_REQUEST_CAP, 1000),
    rpmLimit: parseNumber(process.env.GEMINI_RPM_LIMIT, 12)
  },

  // SPEND UNLOCKS (Controlled exclusively by Operator Console)
  spendUnlocks: {
    phase: parseNumber(process.env.SPEND_UNLOCK_PHASE, 0),
    voiceEnabled: parseBoolean(process.env.SPEND_UNLOCK_VOICE_ENABLED, false),
    paidLlmEnabled: parseBoolean(process.env.SPEND_UNLOCK_PAID_LLM_ENABLED, false),
    alwaysOnHosting: parseBoolean(process.env.SPEND_UNLOCK_ALWAYS_ON_HOSTING, false),
    paymentsEnabled: parseBoolean(process.env.SPEND_UNLOCK_PAYMENTS_ENABLED, false)
  },

  // VOICE ESCALATION (AFRICA'S TALKING - DORMANT IN PHASE 0)
  voice: {
    provider: 'africastalking',
    username: process.env.AFRICASTALKING_USERNAME || 'sandbox',
    apiKey: process.env.AFRICASTALKING_API_KEY || '',
    virtualNumber: process.env.AFRICASTALKING_VIRTUAL_NUMBER || '+23412345678',
    maxCallsPerEscalation: parseNumber(process.env.VOICE_MAX_CALLS_PER_ESCALATION, 3),
    maxCallsPerDay: parseNumber(process.env.VOICE_MAX_CALLS_PER_DAY, 10),
    quietHours: {
      start: process.env.VOICE_QUIET_HOURS_START || '22:00',
      end: process.env.VOICE_QUIET_HOURS_END || '07:00'
    }
  },

  // GEO-GATING & TARGETING
  geoGating: {
    // Countries restricted from free LLM processing due to terms/GDPR/privacy
    geoGatedCountries: parseList(process.env.GEO_GATED_COUNTRIES, DEFAULT_EEA_UK_CH_COUNTRIES),
    targetCountries: parseList(process.env.TARGET_COUNTRIES, ['US', 'CA', 'GB', 'AU', 'DE', 'FR', 'NL'])
  },

  // SECURITY, CIRCUIT BREAKER & CAPS
  security: {
    circuitBreakerErrorThreshold: parseNumber(process.env.CIRCUIT_BREAKER_ERROR_THRESHOLD, 5),
    circuitBreakerWindowMs: parseNumber(process.env.CIRCUIT_BREAKER_WINDOW_MS, 60000),
    maxMessagesPerContactPerDay: parseNumber(process.env.MAX_MESSAGES_PER_CONTACT_PER_DAY, 5),
    outboundRateLimitPerMinute: parseNumber(process.env.OUTBOUND_RATE_LIMIT_PER_MINUTE, 10)
  },

  // PAYMENTS & SPEND SECURITY (Strictly locked in Phase 0)
  payments: {
    vendorAllowlist: (process.env.PAYMENTS_VENDOR_ALLOWLIST || '')
      .split(',')
      .map(v => v.trim().toLowerCase())
      .filter(Boolean),
    perTransactionCapUsd: parseNumber(process.env.PAYMENTS_PER_TX_CAP_USD, 0),
    dailyCapUsd: parseNumber(process.env.PAYMENTS_DAILY_CAP_USD, 0),
    monthlyCapUsd: parseNumber(process.env.PAYMENTS_MONTHLY_CAP_USD, 0),
    approvalCodeExpiryMinutes: parseNumber(process.env.PAYMENTS_CODE_EXPIRY_MINUTES, 30),
    maxFailedCodeAttempts: parseNumber(process.env.PAYMENTS_MAX_FAILED_ATTEMPTS, 3)
  },

  // EMAIL FALLBACK
  email: {
    host: process.env.SMTP_HOST || '',
    port: parseNumber(process.env.SMTP_PORT, 2525),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    alertTo: process.env.ALERT_EMAIL_TO || ''
  }
};

/**
 * Update a spend unlock flag at runtime (called by Operator Console or persisted state sync)
 */
function updateSpendUnlock(key, value) {
  if (key in config.spendUnlocks) {
    const oldVal = config.spendUnlocks[key];
    config.spendUnlocks[key] = value;
    logger.audit('SPEND_UNLOCK_UPDATED', { key, oldVal, newVal: value });
    return true;
  }
  return false;
}

module.exports = {
  config,
  updateSpendUnlock
};
