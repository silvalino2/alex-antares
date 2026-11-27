/**
 * Structured Logger for Alex Antares
 * Ground Rule: Never hardcode secrets. Never log secrets, card data, or payment credentials.
 */

const SENSITIVE_KEYS = [
  'password',
  'token',
  'secret',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'card',
  'cardnumber',
  'card_number',
  'cvv',
  'cvc',
  'pan',
  'pin',
  'privatekey',
  'private_key'
];

/**
 * Recursively scrubs sensitive keys and values from objects before logging
 */
function scrubSensitiveData(data) {
  if (data === null || data === undefined) {
    return data;
  }

  if (typeof data === 'string') {
    // Redact credit card patterns (13-19 digits)
    let scrubbed = data.replace(/\b(?:\d[ -]*?){13,19}\b/g, '[REDACTED_CARD_NUMBER]');
    // Redact Bearer tokens
    scrubbed = scrubbed.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_TOKEN]');
    return scrubbed;
  }

  if (Array.isArray(data)) {
    return data.map(item => scrubSensitiveData(item));
  }

  if (typeof data === 'object') {
    const scrubbedObj = {};
    for (const [key, value] of Object.entries(data)) {
      const lowerKey = key.toLowerCase();
      const isSensitive = SENSITIVE_KEYS.some(sens => lowerKey.includes(sens));
      if (isSensitive) {
        scrubbedObj[key] = '[REDACTED]';
      } else {
        scrubbedObj[key] = scrubSensitiveData(value);
      }
    }
    return scrubbedObj;
  }

  return data;
}

const LOG_LEVELS = {
  DEBUG: 10,
  INFO: 20,
  WARN: 30,
  ERROR: 40,
  AUDIT: 50
};

class Logger {
  constructor(defaultContext = {}) {
    this.defaultContext = defaultContext;
  }

  log(levelName, message, context = {}) {
    const timestamp = new Date().toISOString();
    const entry = {
      timestamp,
      level: levelName,
      message,
      context: scrubSensitiveData({ ...this.defaultContext, ...context })
    };

    const serialized = JSON.stringify(entry);
    if (levelName === 'ERROR') {
      console.error(serialized);
    } else if (levelName === 'WARN') {
      console.warn(serialized);
    } else {
      console.log(serialized);
    }
    return entry;
  }

  debug(msg, ctx) { return this.log('DEBUG', msg, ctx); }
  info(msg, ctx) { return this.log('INFO', msg, ctx); }
  warn(msg, ctx) { return this.log('WARN', msg, ctx); }
  error(msg, ctx) { return this.log('ERROR', msg, ctx); }
  audit(msg, ctx) { return this.log('AUDIT', msg, ctx); }

  child(context = {}) {
    return new Logger({ ...this.defaultContext, ...context });
  }
}

const defaultLogger = new Logger({ service: 'alex-antares' });

module.exports = {
  Logger,
  logger: defaultLogger,
  scrubSensitiveData
};
