/**
 * Inbound Message & Interaction Classifier
 * Classifies inbound comments and DMs into:
 * - buying_intent, question, praise, complaint, spam, abuse
 * Enforces confidence scoring (0.0 - 1.0).
 * Below confidence threshold (default 0.70), routes to Level 2 escalation.
 */

const { detectInjectionAttempt, stripInvisibleUnicode } = require('../../security/promptDefense');
const { logger } = require('../../utils/logger');

const MESSAGE_CATEGORIES = {
  BUYING_INTENT: 'buying_intent',
  QUESTION: 'question',
  PRAISE: 'praise',
  COMPLAINT: 'complaint',
  SPAM: 'spam',
  ABUSE: 'abuse',
  UNKNOWN: 'unknown'
};

const DEFAULT_CONFIDENCE_THRESHOLD = 0.70;

// High-precision lexical indicators for classification
const PATTERNS = {
  SPAM: [
    /check\s+(my\s+)?(bio|profile|link)/i,
    /t\.me\//i,
    /whatsapp\s+\+?\d{8,}/i,
    /crypto|forex|invest|binary\s+option/i,
    /follow\s+back|f4f|l4l/i,
    /earn\s+\$?\d+\s+(daily|weekly)/i
  ],
  ABUSE: [
    /\b(fuck|shit|bitch|asshole|idiot|scam|fraud|thief|robber)\b/i
  ],
  COMPLAINT: [
    /didn't\s+work|not\s+working|broken|broke|terrible\s+service|unhappy|disappointed|waste\s+of\s+money|never\s+again/i,
    /\b(wrong|failed|complaint|unacceptable|problem|error)\b/i,
    /cancel\s+(my\s+)?(account|service|contract)/i,
    /refund/i,
    /sue\s+you|lawyer|legal\s+action/i
  ],
  BUYING_INTENT: [
    /how\s+much(\s+is\s+it|\s+does\s+it\s+cost)?/i,
    /pricing|quote|cost|rates/i,
    /interested\s+in\s+(this|your|deploying)/i,
    /can\s+(we|i)\s+(test|try|demo|see)\s+this/i,
    /can\s+victor\s+call/i,
    /schedule\s+a\s+(call|meeting|demo)/i,
    /for\s+my\s+(hotel|resort|villa|property|lodge|rooms)/i,
    /we\s+need\s+this\s+at\s+our/i,
    /\b(dm\s+me|send\s+info|more\s+details)\b/i,
    /\b(book|reserve|setup|implement)\b/i
  ],
  PRAISE: [
    /great\s+(post|point|video|share|system)/i,
    /love\s+this/i,
    /spot\s+on/i,
    /so\s+true/i,
    /well\s+said/i,
    /awesome|fantastic|brilliant|impressive/i
  ],
  QUESTION: [
    /how\s+does\s+(it|this)\s+work/i,
    /what\s+(is|are|channels|platforms)/i,
    /does\s+it\s+integrate\s+with/i,
    /can\s+it\s+handle/i,
    /who\s+is\s+this\s+for/i,
    /\?/
  ]
};

class MessageClassifier {
  constructor(options = {}) {
    this.confidenceThreshold = options.confidenceThreshold || DEFAULT_CONFIDENCE_THRESHOLD;
  }

  /**
   * Classifies an inbound text message or comment
   *
   * @param {string} rawText - Inbound comment or DM text
   * @param {Object} [context] - Context metadata (platform, senderId, etc.)
   * @returns {{ category: string, confidence: number, requiresEscalation: boolean, reason: string }}
   */
  classify(rawText, context = {}) {
    if (!rawText || typeof rawText !== 'string') {
      return {
        category: MESSAGE_CATEGORIES.UNKNOWN,
        confidence: 0.1,
        requiresEscalation: true,
        reason: 'EMPTY_OR_INVALID_INPUT'
      };
    }

    const cleanText = stripInvisibleUnicode(rawText.trim());

    // 1. Prompt Injection Detection: Automatic Escalation to Level 2
    const injection = detectInjectionAttempt(cleanText);
    if (injection.detected) {
      logger.warn('CLASSIFIER_DETECTED_INJECTION_FLAGGING_ESCALATION', {
        matched: injection.matchedPatterns
      });
      return {
        category: MESSAGE_CATEGORIES.ABUSE,
        confidence: 0.95,
        requiresEscalation: true,
        isSecurityThreat: true,
        reason: 'PROMPT_INJECTION_DETECTED'
      };
    }

    // 2. Abuse check (Immediate Level 2 Escalation)
    for (const pat of PATTERNS.ABUSE) {
      if (pat.test(cleanText)) {
        return {
          category: MESSAGE_CATEGORIES.ABUSE,
          confidence: 0.95,
          requiresEscalation: true,
          reason: 'ABUSE_KEYWORDS_DETECTED'
        };
      }
    }

    // 3. Spam check
    for (const pat of PATTERNS.SPAM) {
      if (pat.test(cleanText)) {
        return {
          category: MESSAGE_CATEGORIES.SPAM,
          confidence: 0.90,
          requiresEscalation: false,
          reason: 'SPAM_SIGNATURE_DETECTED'
        };
      }
    }

    // 4. Complaint check (Immediate Level 2 Escalation)
    for (const pat of PATTERNS.COMPLAINT) {
      if (pat.test(cleanText)) {
        return {
          category: MESSAGE_CATEGORIES.COMPLAINT,
          confidence: 0.92,
          requiresEscalation: true,
          reason: 'COMPLAINT_OR_DISPUTE_DETECTED'
        };
      }
    }

    // 5. Buying Intent check
    for (const pat of PATTERNS.BUYING_INTENT) {
      if (pat.test(cleanText)) {
        return {
          category: MESSAGE_CATEGORIES.BUYING_INTENT,
          confidence: 0.88,
          requiresEscalation: false,
          reason: 'COMMERCIAL_BUYING_INTENT_DETECTED'
        };
      }
    }

    // 6. Praise check
    for (const pat of PATTERNS.PRAISE) {
      if (pat.test(cleanText)) {
        return {
          category: MESSAGE_CATEGORIES.PRAISE,
          confidence: 0.85,
          requiresEscalation: false,
          reason: 'POSITIVE_PRAISE_DETECTED'
        };
      }
    }

    // 7. Question check
    for (const pat of PATTERNS.QUESTION) {
      if (pat.test(cleanText)) {
        return {
          category: MESSAGE_CATEGORIES.QUESTION,
          confidence: 0.80,
          requiresEscalation: false,
          reason: 'INFORMATIONAL_QUESTION_DETECTED'
        };
      }
    }

    // 8. Low Confidence / Ambiguous
    return {
      category: MESSAGE_CATEGORIES.UNKNOWN,
      confidence: 0.45,
      requiresEscalation: true,
      reason: 'LOW_CONFIDENCE_AMBIGUOUS_QUERY'
    };
  }
}

const messageClassifier = new MessageClassifier();

module.exports = {
  MessageClassifier,
  messageClassifier,
  MESSAGE_CATEGORIES,
  DEFAULT_CONFIDENCE_THRESHOLD
};
