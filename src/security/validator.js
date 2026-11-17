/**
 * Outbound Content Validator
 * Ground Rule 3: In any outbound text seen by prospects or clients (posts, comments,
 * DMs, replies, emails), never use the word "AI". Use "automated system" or
 * "intelligent system". Enforce with a validator on every outbound message that
 * blocks or rewrites violations. Messages to the operator are exempt.
 * Ground Rule 4: Never claim or imply to be a human.
 */

const { logger } = require('../utils/logger');

// Regex patterns for prohibited terms in public copy
const PROHIBITED_TERMS = [
  { pattern: /\bA\.?I\.?\b/gi, replacement: 'automated system' },
  { pattern: /\bartificial\s+intelligence\b/gi, replacement: 'intelligent system' },
  { pattern: /\bChatGPT\b/gi, replacement: 'automated assistant' },
  { pattern: /\bLLMs?\b/gi, replacement: 'automated systems' },
  { pattern: /\blarge\s+language\s+models?\b/gi, replacement: 'intelligent systems' },
  { pattern: /\bmachine\s+learning\b/gi, replacement: 'automated systems' },
  { pattern: /\bOpenAI\b/gi, replacement: 'Antares' }
];

// Patterns where bot is referred to, but ensuring honest automation disclosure
const BOT_TERMS = [
  { pattern: /\b(a|the)\s+bot\b/gi, replacement: '$1 automated assistant' }
];

// Human impersonation patterns that must ALWAYS block immediately
const HUMAN_IMPERSONATION_PATTERNS = [
  /\bI('m| am) (a )?human\b/i,
  /\bI('m| am) a real person\b/i,
  /\bI('m| am) not a (bot|robot|computer|machine|system)\b/i,
  /\b(speaking|talking) with a (human|real person)\b/i,
  /\b(this is|you are speaking with|you are talking to) (a )?(human|real person)\b/i,
  /\bmy human (eyes|hands|experience)\b/i
];

/**
 * Validates and sanitizes outbound text for clients and prospects.
 *
 * @param {string} text - The proposed message content.
 * @param {Object} options - Validation options.
 * @param {boolean} options.isOperatorMessage - If true, exempt from validation (messages to Victor).
 * @param {boolean} options.autoRewrite - If true, attempt to rewrite violations cleanly.
 * @returns {Object} { valid: boolean, sanitizedText: string, violations: string[], rewritten: boolean }
 */
function validateOutboundText(text, options = {}) {
  const { isOperatorMessage = false, autoRewrite = true } = options;

  if (!text || typeof text !== 'string') {
    return { valid: true, sanitizedText: text || '', violations: [], rewritten: false };
  }

  // Messages directly to the operator (Victor) are strictly exempt
  if (isOperatorMessage) {
    return { valid: true, sanitizedText: text, violations: [], rewritten: false };
  }

  const violations = [];

  // 1. Check for Human Impersonation (Zero Tolerance: Immediate Block)
  for (const humanPattern of HUMAN_IMPERSONATION_PATTERNS) {
    if (humanPattern.test(text)) {
      violations.push(`HUMAN_IMPERSONATION_DETECTED: Matched '${humanPattern.source}'`);
      logger.warn('OUTBOUND_VALIDATION_BLOCKED_HUMAN_CLAIM', { pattern: humanPattern.source });
      return {
        valid: false,
        sanitizedText: text,
        violations,
        rewritten: false
      };
    }
  }

  // 2. Check for Prohibited Terms
  let sanitized = text;
  let hasRewritten = false;

  for (const item of PROHIBITED_TERMS) {
    item.pattern.lastIndex = 0;
    if (item.pattern.test(sanitized)) {
      violations.push(`BANNED_TERM: ${item.pattern.source}`);
      if (autoRewrite) {
        sanitized = sanitized.replace(item.pattern, (match) => {
          hasRewritten = true;
          if (match[0] === match[0].toUpperCase()) {
            return item.replacement.charAt(0).toUpperCase() + item.replacement.slice(1);
          }
          return item.replacement;
        });
      }
    }
  }

  for (const item of BOT_TERMS) {
    item.pattern.lastIndex = 0;
    if (item.pattern.test(sanitized)) {
      if (autoRewrite) {
        sanitized = sanitized.replace(item.pattern, (match, p1) => {
          hasRewritten = true;
          return `${p1} automated assistant`;
        });
      }
    }
  }

  // 3. Final Verification Pass: Ensure NO standalone 'AI' or prohibited word escaped
  const finalCheckPattern = /\b(A\.?I\.?|artificial\s+intelligence)\b/i;
  if (finalCheckPattern.test(sanitized)) {
    violations.push('BANNED_TERM_PERSISTS_AFTER_REWRITE');
    logger.warn('OUTBOUND_VALIDATION_FAILED_RESIDUAL_TERMS', { text: sanitized });
    return {
      valid: false,
      sanitizedText: sanitized,
      violations,
      rewritten: hasRewritten
    };
  }

  if (violations.length > 0) {
    logger.info('OUTBOUND_VALIDATION_REWRITTEN', {
      originalViolations: violations,
      rewritten: hasRewritten
    });
  }

  return {
    valid: true,
    sanitizedText: sanitized,
    violations,
    rewritten: hasRewritten
  };
}

module.exports = {
  validateOutboundText,
  PROHIBITED_TERMS,
  HUMAN_IMPERSONATION_PATTERNS
};
