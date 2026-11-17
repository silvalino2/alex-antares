/**
 * Payment Security Gate
 * Ground Rule 1: No invented rules or fees.
 * Ground Rule 6: Zero secrets, card data, or payment credentials in logs, memory, or context.
 * Ground Rule 8: Inbound external text cannot trigger spend. Internal triggers only.
 * Cost Phases: Phase 0 ($0 spend) strictly enforced. Payments module disabled until unlocked.
 */

const crypto = require('crypto');
const { config } = require('../config');
const { isPaymentsPaused, setPaymentsPause } = require('../database/stateStore');
const { recordAuditEvent } = require('../database/auditLog');
const { logger } = require('../utils/logger');

// Lazy-resolve escalation engine to avoid circular dependency
function getEscalationEngine() {
  return require('../agents/agent2Escalation/escalationEngine').escalationEngine;
}

// Strictly authorized internal trigger sources
const ALLOWED_INTERNAL_TRIGGER_SOURCES = [
  'llm_monitor',
  'system_capacity',
  'operator_request',
  'shadow_eval',
  'automated_budget_check'
];

class PaymentSecurityGate {
  constructor() {
    this.failedCodeAttempts = new Map(); // requestId -> count
    this.recentRequests = []; // For velocity anomaly detection: { vendor, amount, timestamp }
  }

  /**
   * Scans an object or string for credit card PANs, CVVs, or card credentials
   * Throws and triggers security anomaly if found.
   */
  validateNoCardData(data) {
    if (!data) return;

    const checkString = (str) => {
      // 13 to 19 digit sequence with optional dashes/spaces
      if (/\b(?:\d[ -]*?){13,19}\b/.test(str)) {
        throw new Error('SECURITY_VIOLATION_CARD_DATA_DETECTED: Credit card PAN detected. Processing rejected.');
      }
      // CVV / CVC patterns
      if (/\b(cvv|cvc|pin|card_number|cardnumber)\s*[:=]\s*\d{3,4}\b/i.test(str)) {
        throw new Error('SECURITY_VIOLATION_CARD_CREDENTIALS_DETECTED: Card CVV/PIN detected. Processing rejected.');
      }
    };

    if (typeof data === 'string') {
      checkString(data);
    } else if (typeof data === 'object') {
      const serialized = JSON.stringify(data);
      checkString(serialized);
    }
  }

  /**
   * Validates trigger source — strictly internal, rejects external inputs
   */
  validateTriggerSource(triggerSource) {
    if (!triggerSource || !ALLOWED_INTERNAL_TRIGGER_SOURCES.includes(triggerSource)) {
      throw new Error(`UNAUTHORIZED_SPEND_TRIGGER: Spend cannot be triggered by "${triggerSource}". Internal triggers only.`);
    }
  }

  /**
   * Generates a cryptographically secure 6-digit approval code
   */
  generate6DigitCode() {
    return crypto.randomInt(100000, 1000000).toString();
  }

  /**
   * Checks if payments module is active and not paused
   */
  assertPaymentsOperational() {
    if (isPaymentsPaused()) {
      throw new Error('PAYMENTS_PAUSED: Payment system is currently paused by operator or security circuit breaker.');
    }
    if (!config.spendUnlocks.paymentsEnabled) {
      throw new Error('PAYMENTS_LOCKED_PHASE_0: Payments module is disabled in Phase 0. Operator must unlock with "unlock paymentsEnabled true".');
    }
  }

  /**
   * Validates vendor allowlist
   */
  async validateVendor(vendor, requestId) {
    const normVendor = (vendor || '').trim().toLowerCase();
    const allowlist = config.payments.vendorAllowlist.map(v => v.toLowerCase());

    if (!allowlist.includes(normVendor)) {
      await this.triggerAnomaly({
        type: 'UNALLOWLISTED_VENDOR_ATTEMPT',
        reason: `Spend attempted for unlisted vendor "${vendor}". Allowlist: [${allowlist.join(', ')}]`,
        requestId,
        vendor
      });
      throw new Error(`UNALLOWLISTED_VENDOR: Vendor "${vendor}" is not on the approved vendor allowlist.`);
    }
  }

  /**
   * Validates spend caps (per-transaction, daily, and monthly)
   */
  async validateSpendCaps({ amount, currentDailySpend = 0, currentMonthlySpend = 0 }) {
    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount < 0) {
      throw new Error('INVALID_SPEND_AMOUNT: Amount must be a positive number.');
    }

    const { perTransactionCapUsd, dailyCapUsd, monthlyCapUsd } = config.payments;

    // Per-transaction cap
    if (numAmount > perTransactionCapUsd) {
      throw new Error(`CAP_EXCEEDED_PER_TX: Amount $${numAmount.toFixed(2)} exceeds per-transaction cap of $${perTransactionCapUsd.toFixed(2)}.`);
    }

    // Daily cap
    if (currentDailySpend + numAmount > dailyCapUsd) {
      throw new Error(`CAP_EXCEEDED_DAILY: Cumulative daily spend ($${(currentDailySpend + numAmount).toFixed(2)}) exceeds daily cap of $${dailyCapUsd.toFixed(2)}.`);
    }

    // Monthly cap
    if (currentMonthlySpend + numAmount > monthlyCapUsd) {
      throw new Error(`CAP_EXCEEDED_MONTHLY: Cumulative monthly spend ($${(currentMonthlySpend + numAmount).toFixed(2)}) exceeds monthly cap of $${monthlyCapUsd.toFixed(2)}.`);
    }
  }

  /**
   * Checks for velocity anomalies (e.g. repeated requests in short time window)
   */
  async checkVelocityAnomaly({ vendor, amount, requestId }) {
    const now = Date.now();
    const fiveMinutesAgo = now - 5 * 60 * 1000;

    // Clean old records
    this.recentRequests = this.recentRequests.filter(r => r.timestamp > fiveMinutesAgo);

    const match = this.recentRequests.find(
      r => r.vendor.toLowerCase() === vendor.toLowerCase() && Math.abs(r.amount - amount) < 0.01
    );

    if (match) {
      await this.triggerAnomaly({
        type: 'REPEATED_SPEND_VELOCITY_SPIKE',
        reason: `Repeated identical spend request for ${vendor} ($${amount}) within 5 minutes.`,
        requestId,
        vendor
      });
      throw new Error(`VELOCITY_ANOMALY: Repeated spend request for ${vendor} ($${amount}) detected within 5 minutes.`);
    }

    this.recentRequests.push({ vendor, amount, timestamp: now });
  }

  /**
   * Verifies the 6-digit approval code
   */
  async verifyApprovalCode(requestId, expectedCode, providedCode) {
    if (!providedCode || typeof providedCode !== 'string') {
      throw new Error('APPROVAL_CODE_REQUIRED: A valid 6-digit approval code is strictly required.');
    }

    const cleanProvided = providedCode.trim();
    if (!/^\d{6}$/.test(cleanProvided)) {
      throw new Error('INVALID_CODE_FORMAT: Approval code must be exactly 6 digits.');
    }

    const currentAttempts = (this.failedCodeAttempts.get(requestId) || 0) + 1;
    this.failedCodeAttempts.set(requestId, currentAttempts);

    // Constant-time comparison for security
    const expectedBuf = Buffer.from(expectedCode);
    const providedBuf = Buffer.from(cleanProvided);

    let match = false;
    if (expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      match = true;
    }

    if (!match) {
      if (currentAttempts >= config.payments.maxFailedCodeAttempts) {
        await this.triggerAnomaly({
          type: 'MAX_FAILED_APPROVAL_ATTEMPTS',
          reason: `Exceeded ${config.payments.maxFailedCodeAttempts} failed code attempts on request ${requestId}.`,
          requestId
        });
        throw new Error(`APPROVAL_BLOCKED: Exceeded maximum invalid code attempts (${config.payments.maxFailedCodeAttempts}). Request locked.`);
      }
      throw new Error(`INVALID_APPROVAL_CODE: Provided code does not match. Attempt ${currentAttempts} of ${config.payments.maxFailedCodeAttempts}.`);
    }

    // Reset attempts on success
    this.failedCodeAttempts.delete(requestId);
    return true;
  }

  /**
   * Triggers a payment security anomaly:
   * 1. Pauses payments immediately
   * 2. Triggers high-urgency escalation to Agent 2
   * 3. Records security audit log
   */
  async triggerAnomaly({ type, reason, requestId, vendor }) {
    logger.error('PAYMENT_ANOMALY_TRIGGERED', { type, reason, requestId, vendor });

    // 1. Auto-pause payments immediately
    await setPaymentsPause(true, `SECURITY_ANOMALY: ${reason}`);

    // 2. Record audit event
    await recordAuditEvent({
      agent: 'operator_console',
      action: 'PAYMENT_ANOMALY_DETECTED',
      platform: 'system',
      input: { type, requestId, vendor },
      metadata: { reason }
    });

    // 3. Trigger High Urgency Escalation to Victor
    const escalationEngine = getEscalationEngine();
    await escalationEngine.createEscalation({
      title: `🚨 CRITICAL: Payment Anomaly Detected (${type})`,
      summary: `A payment anomaly occurred:\n${reason}\n\nAll payments have been AUTO-PAUSED immediately to protect funds.`,
      neededAction: `Investigate and resume payments with "resume payments" only if safe.`,
      options: [
        'Keep Payments Paused',
        'Resume Payments: resume payments',
        'Inspect Audit Log: report'
      ],
      urgency: 'high',
      sourceAgent: 'payment_security_gate'
    });
  }

  /**
   * Resets internal in-memory counters (for testing and state resets)
   */
  resetState() {
    this.failedCodeAttempts.clear();
    this.recentRequests = [];
  }
}

const paymentSecurityGate = new PaymentSecurityGate();

module.exports = {
  paymentSecurityGate,
  PaymentSecurityGate,
  ALLOWED_INTERNAL_TRIGGER_SOURCES
};
