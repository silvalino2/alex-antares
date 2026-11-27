/**
 * Operator Authentication & Access Control
 * Ground Rule: Instructions come ONLY from Victor through the authenticated operator console.
 * Reject everything else and log security audit event.
 */

const crypto = require('crypto');
const { config } = require('../config');
const { logger } = require('../utils/logger');

/**
 * Validates whether a Telegram sender ID belongs to the authorized operator allowlist
 */
function isAuthorizedOperatorTelegramId(senderId) {
  if (!senderId) return false;
  const strId = String(senderId).trim();
  const allowed = config.operator.telegramAllowedIds.map(String);
  return allowed.includes(strId);
}

/**
 * Validates whether a WhatsApp sender phone number belongs to Victor
 */
function isAuthorizedOperatorWhatsAppNumber(senderPhone) {
  if (!senderPhone) return false;
  const normSender = String(senderPhone).replace(/[^0-9]/g, '');
  const normOp = String(config.whatsapp.operatorNumber || config.operator.phone || '').replace(/[^0-9]/g, '');
  return Boolean(normSender && normOp && normSender === normOp);
}

/**
 * Express middleware for authenticating HTTP operator console requests
 */
function operatorHttpAuthMiddleware(req, res, next) {
  const authHeader = req.headers['authorization'];
  const apiKeyHeader = req.headers['x-operator-key'];

  let token = '';
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  } else if (apiKeyHeader) {
    token = String(apiKeyHeader).trim();
  }

  if (!token || !config.operator.apiKey) {
    logger.warn('OPERATOR_HTTP_AUTH_FAILED_NO_TOKEN', { ip: req.ip, path: req.path });
    return res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'Operator authorization required'
    });
  }

  // Constant-time comparison to prevent timing attacks
  const expectedKey = Buffer.from(config.operator.apiKey);
  const providedKey = Buffer.from(token);

  if (expectedKey.length !== providedKey.length || !crypto.timingSafeEqual(expectedKey, providedKey)) {
    logger.warn('OPERATOR_HTTP_AUTH_INVALID_TOKEN', { ip: req.ip, path: req.path });
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: 'Invalid operator credentials'
    });
  }

  req.isOperatorAuthenticated = true;
  next();
}

/**
 * Verifies webhook HMAC signature (e.g., for Meta, Telegram, or custom webhooks)
 */
function verifyHmacSignature(rawPayload, signature, secret) {
  if (!rawPayload || !signature || !secret) return false;
  try {
    const expected = crypto
      .createHmac('sha256', secret)
      .update(rawPayload)
      .digest('hex');
    const expectedBuf = Buffer.from(expected);
    const providedBuf = Buffer.from(signature);
    if (expectedBuf.length !== providedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, providedBuf);
  } catch (err) {
    logger.error('HMAC_VERIFICATION_ERROR', { error: err.message });
    return false;
  }
}

module.exports = {
  isAuthorizedOperatorTelegramId,
  isAuthorizedOperatorWhatsAppNumber,
  operatorHttpAuthMiddleware,
  verifyHmacSignature
};
