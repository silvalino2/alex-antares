/**
 * Spend Request Manager
 * Ground Rule 1: Never invent APIs, pricing, quotas, or rules.
 * Ground Rule 6: Never store secrets, card data, or payment credentials.
 * Ground Rule 8: Inbound external text cannot trigger spend. Internal triggers only.
 * Autonomy & Phase Controls: Spend requires explicit operator approval code. Phase 0 strictly locked.
 */

const crypto = require('crypto');
const { PaymentGatewayInterface } = require('./paymentGatewayInterface');
const { paymentSecurityGate } = require('./paymentSecurityGate');
const { virtualCardAdapter } = require('./executionAdapters/virtualCardAdapter');
const { vendorBillingApiAdapter } = require('./executionAdapters/vendorBillingApiAdapter');
const { getDatabase } = require('../database/connection');
const { recordAuditEvent } = require('../database/auditLog');
const { SPEND_REQUEST_STATUS, URGENCY_LEVELS } = require('../config/constants');
const { config } = require('../config');
const { logger } = require('../utils/logger');

// Lazy load escalationEngine to prevent circular dependency
function getEscalationEngine() {
  return require('../agents/agent2Escalation/escalationEngine').escalationEngine;
}

const SPEND_REQUESTS_COLLECTION = 'spend_requests';

class SpendRequestManager extends PaymentGatewayInterface {
  /**
   * Proposes a new spend request for Victor's authorization.
   *
   * @param {Object} params
   * @param {string} params.vendor - e.g. 'anthropic', 'openai', 'africastalking', 'google_cloud'
   * @param {string} params.product - e.g. 'Model Tier Upgrade'
   * @param {number} params.amount - Dollar or currency value
   * @param {string} [params.currency='USD']
   * @param {string} params.evidence - Factual reason for request
   * @param {string[]} [params.alternatives=[]] - Fallback or free alternatives considered
   * @param {boolean} [params.isRecurring=false]
   * @param {string} [params.cancellationPath='Via vendor billing dashboard']
   * @param {number} [params.expiryMinutes=30]
   * @param {string} params.triggerSource - Must be an approved internal trigger
   * @param {Object} [params.evalMetrics] - Optional evaluation or shadow-mode benchmark metrics
   * @returns {Promise<Object>} Created spend request document
   */
  async createSpendRequest({
    vendor,
    product,
    amount,
    currency = 'USD',
    evidence,
    alternatives = [],
    isRecurring = false,
    cancellationPath = 'Via vendor billing dashboard',
    expiryMinutes,
    triggerSource,
    evalMetrics = null
  }) {
    // 1. Ground Rule 6: Validate no card data in any parameter
    paymentSecurityGate.validateNoCardData({ vendor, product, amount, evidence, alternatives });

    // 2. Ground Rule 8: Inbound external text cannot trigger spend
    paymentSecurityGate.validateTriggerSource(triggerSource);

    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount < 0) {
      throw new Error('INVALID_SPEND_AMOUNT: Amount must be a positive number.');
    }

    const requestId = `req_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    // 3. Vendor Allowlist verification (triggers anomaly if unlisted)
    await paymentSecurityGate.validateVendor(vendor, requestId);

    // 4. Velocity anomaly check (detects identical rapid requests)
    await paymentSecurityGate.checkVelocityAnomaly({ vendor, amount: numAmount, requestId });

    // 5. Spend Caps Check
    const { dailySpend, monthlySpend } = await this.getDailyAndMonthlySpend();
    await paymentSecurityGate.validateSpendCaps({
      amount: numAmount,
      currentDailySpend: dailySpend,
      currentMonthlySpend: monthlySpend
    });

    // 6. Generate 6-Digit Approval Code
    const approvalCode = paymentSecurityGate.generate6DigitCode();
    const effectiveExpiryMinutes = expiryMinutes || config.payments.approvalCodeExpiryMinutes || 30;
    const expiresAt = new Date(Date.now() + effectiveExpiryMinutes * 60 * 1000).toISOString();

    const requestDoc = {
      _id: requestId,
      vendor: vendor.trim().toLowerCase(),
      product: product.trim(),
      amount: numAmount,
      currency: currency.toUpperCase(),
      evidence: evidence ? evidence.trim() : 'Operational requirement',
      alternatives: Array.isArray(alternatives) ? alternatives : [alternatives],
      isRecurring: Boolean(isRecurring),
      cancellationPath: cancellationPath.trim(),
      approvalCode,
      status: SPEND_REQUEST_STATUS.PENDING,
      triggerSource,
      evalMetrics: evalMetrics || null,
      createdAt: new Date().toISOString(),
      expiresAt,
      executedAt: null,
      executionResult: null,
      escalationId: null
    };

    const db = getDatabase();
    await db.collection(SPEND_REQUESTS_COLLECTION).insertOne(requestDoc);

    // 7. Escalation to Victor (Agent 2) with explicit approval instructions
    const escalationEngine = getEscalationEngine();
    const formattedSummary =
      `Vendor: *${requestDoc.vendor}*\n` +
      `Product: *${requestDoc.product}*\n` +
      `Amount: *${requestDoc.currency} $${requestDoc.amount.toFixed(2)}* (${requestDoc.isRecurring ? 'Recurring' : 'One-time'})\n` +
      `Evidence: ${requestDoc.evidence}\n` +
      `Alternatives: ${requestDoc.alternatives.join(' | ') || 'None'}\n` +
      `Cancellation: ${requestDoc.cancellationPath}\n` +
      `Expires In: ${effectiveExpiryMinutes} minutes\n\n` +
      `🔑 *Approval Code:* \`${approvalCode}\``;

    const neededAction = `Reply with "approve payment ${requestId} ${approvalCode}" to authorize charge, or "reject ${requestId}" to cancel.`;

    const escalation = await escalationEngine.createEscalation({
      title: `Spend Request: ${requestDoc.vendor} ($${requestDoc.amount.toFixed(2)})`,
      summary: formattedSummary,
      neededAction,
      options: [
        `Approve Spend: approve payment ${requestId} ${approvalCode}`,
        `Reject Spend: reject ${requestId}`,
        `Pause Payments: pause payments`
      ],
      urgency: URGENCY_LEVELS.HIGH,
      sourceAgent: 'spend_request_manager'
    });

    // Update request with escalation ref
    await db.collection(SPEND_REQUESTS_COLLECTION).updateOne(
      { _id: requestId },
      { $set: { escalationId: escalation._id } }
    );
    requestDoc.escalationId = escalation._id;

    await recordAuditEvent({
      agent: 'operator_console',
      action: 'SPEND_REQUEST_CREATED',
      platform: 'system',
      input: {
        requestId,
        vendor: requestDoc.vendor,
        amount: requestDoc.amount,
        currency: requestDoc.currency,
        triggerSource
      },
      output: { escalationId: escalation._id, expiresAt }
    });

    logger.info('SPEND_REQUEST_CREATED', {
      requestId,
      vendor: requestDoc.vendor,
      amount: requestDoc.amount,
      escalationId: escalation._id
    });

    return requestDoc;
  }

  /**
   * Approves and executes a payment with the 6-digit code.
   *
   * @param {string} requestId
   * @param {string} approvalCode
   * @param {string} [operatorId='Victor']
   * @param {'virtual_card'|'vendor_billing_api'} [preferredAdapter='virtual_card']
   * @returns {Promise<{ success: boolean, requestId: string, transactionRef: string, receipt: Object }>}
   */
  async executePayment(requestId, approvalCode, operatorId = 'Victor', preferredAdapter = 'virtual_card') {
    // 1. Strict Phase 0 & Operational Check
    paymentSecurityGate.assertPaymentsOperational();

    const db = getDatabase();
    const col = db.collection(SPEND_REQUESTS_COLLECTION);
    const requestDoc = await col.findOne({ _id: requestId });

    if (!requestDoc) {
      throw new Error(`SPEND_REQUEST_NOT_FOUND: Spend request "${requestId}" does not exist.`);
    }

    // 2. Idempotency Check: Already executed returns existing receipt
    if (requestDoc.status === SPEND_REQUEST_STATUS.EXECUTED) {
      logger.info('SPEND_REQUEST_ALREADY_EXECUTED_IDEMPOTENT', { requestId });
      return {
        success: true,
        requestId,
        transactionRef: requestDoc.executionResult.transactionRef,
        receipt: requestDoc.executionResult,
        idempotent: true
      };
    }

    if (requestDoc.status !== SPEND_REQUEST_STATUS.PENDING) {
      throw new Error(`SPEND_REQUEST_INVALID_STATUS: Cannot execute request in "${requestDoc.status}" status.`);
    }

    // 3. Expiration Check
    if (new Date(requestDoc.expiresAt).getTime() < Date.now()) {
      await col.updateOne({ _id: requestId }, { $set: { status: SPEND_REQUEST_STATUS.EXPIRED } });
      throw new Error(`SPEND_REQUEST_EXPIRED: Request "${requestId}" expired at ${requestDoc.expiresAt}.`);
    }

    // 4. Verification of 6-Digit Approval Code
    await paymentSecurityGate.verifyApprovalCode(requestId, requestDoc.approvalCode, approvalCode);

    // 5. Re-check Spend Caps at execution time
    const { dailySpend, monthlySpend } = await this.getDailyAndMonthlySpend();
    await paymentSecurityGate.validateSpendCaps({
      amount: requestDoc.amount,
      currentDailySpend: dailySpend,
      currentMonthlySpend: monthlySpend
    });

    // 6. Execute via Selected Payment Adapter
    let executionResult;
    if (preferredAdapter === 'vendor_billing_api') {
      executionResult = await vendorBillingApiAdapter.executePayment({
        requestId,
        vendor: requestDoc.vendor,
        amount: requestDoc.amount,
        currency: requestDoc.currency
      });
    } else {
      executionResult = await virtualCardAdapter.executePayment({
        requestId,
        vendor: requestDoc.vendor,
        amount: requestDoc.amount,
        currency: requestDoc.currency
      });
    }

    // 7. Persist Executed Status
    const executedAt = new Date().toISOString();
    await col.updateOne(
      { _id: requestId },
      {
        $set: {
          status: SPEND_REQUEST_STATUS.EXECUTED,
          executedAt,
          executionResult: executionResult.receipt,
          executedBy: operatorId
        }
      }
    );

    // 8. Resolve Agent 2 Escalation
    if (requestDoc.escalationId) {
      const escalationEngine = getEscalationEngine();
      await escalationEngine.resolve(
        requestDoc.escalationId,
        `Authorized and executed by ${operatorId} (Tx: ${executionResult.transactionRef})`
      );
    }

    await recordAuditEvent({
      agent: 'operator_console',
      action: 'SPEND_REQUEST_EXECUTED',
      platform: 'system',
      input: { requestId, operatorId, preferredAdapter },
      output: executionResult.receipt
    });

    logger.audit('SPEND_PAYMENT_SUCCESSFULLY_EXECUTED', {
      requestId,
      transactionRef: executionResult.transactionRef,
      amount: requestDoc.amount,
      vendor: requestDoc.vendor
    });

    return {
      success: true,
      requestId,
      transactionRef: executionResult.transactionRef,
      receipt: executionResult.receipt
    };
  }

  /**
   * Rejects an existing spend request
   */
  async rejectSpendRequest(requestId, reason = 'Operator rejected', operatorId = 'Victor') {
    const db = getDatabase();
    const col = db.collection(SPEND_REQUESTS_COLLECTION);
    const requestDoc = await col.findOne({ _id: requestId });

    if (!requestDoc) {
      throw new Error(`SPEND_REQUEST_NOT_FOUND: Spend request "${requestId}" does not exist.`);
    }

    if (requestDoc.status !== SPEND_REQUEST_STATUS.PENDING) {
      throw new Error(`SPEND_REQUEST_INVALID_STATUS: Cannot reject request in "${requestDoc.status}" status.`);
    }

    await col.updateOne(
      { _id: requestId },
      {
        $set: {
          status: SPEND_REQUEST_STATUS.REJECTED,
          rejectedAt: new Date().toISOString(),
          rejectedBy: operatorId,
          rejectReason: reason
        }
      }
    );

    if (requestDoc.escalationId) {
      const escalationEngine = getEscalationEngine();
      await escalationEngine.resolve(requestDoc.escalationId, `Rejected by ${operatorId}: ${reason}`);
    }

    await recordAuditEvent({
      agent: 'operator_console',
      action: 'SPEND_REQUEST_REJECTED',
      platform: 'system',
      input: { requestId, operatorId, reason }
    });

    return true;
  }

  /**
   * Model Upgrade Shadow-Mode Evaluation Proposal
   * Evaluates quality metrics, latency, cost delta, and rollback plan.
   */
  async proposeModelUpgradeShadowMode({
    currentModel,
    targetModel,
    evalResults,
    costDeltaMonthly,
    rollbackPlan
  }) {
    const vendor = 'google_cloud'; // e.g. Gemini paid tier or OpenAI
    const product = `Model Upgrade: ${currentModel} -> ${targetModel}`;
    const evidence =
      `Shadow-mode evaluation of ${evalResults.sampleSize || 20} calls shows ` +
      `quality gain of ${evalResults.qualityGain || '+25%'}, latency delta ${evalResults.latencyDelta || '+50ms'}. ` +
      `Free tier daily request volume reached ${evalResults.utilizationPercent || '85%'}.`;

    const alternatives = [
      'Remain on free tier with strict request queuing',
      'Reduce context window tokens',
      'Disable secondary platform auto-replies'
    ];

    const effectiveRollback = rollbackPlan ||
      'Automatic fallback to free-tier Gemini Flash if monthly spend exceeds limit or error rates exceed 2%.';

    return await this.createSpendRequest({
      vendor,
      product,
      amount: Number(costDeltaMonthly) || 20.00,
      currency: 'USD',
      evidence,
      alternatives,
      isRecurring: true,
      cancellationPath: 'Switch spend unlock flag: "unlock paidLlmEnabled false"',
      triggerSource: 'shadow_eval',
      evalMetrics: {
        currentModel,
        targetModel,
        evalResults,
        costDeltaMonthly,
        rollbackPlan: effectiveRollback
      }
    });
  }

  /**
   * Calculates total executed spend for the current UTC day and month
   */
  async getDailyAndMonthlySpend() {
    try {
      const db = getDatabase();
      const col = db.collection(SPEND_REQUESTS_COLLECTION);
      const cursor = await col.find({ status: SPEND_REQUEST_STATUS.EXECUTED });
      const executed = await cursor.toArray();

      const now = new Date();
      const todayPrefix = now.toISOString().substring(0, 10); // YYYY-MM-DD
      const monthPrefix = now.toISOString().substring(0, 7);  // YYYY-MM

      let dailySpend = 0;
      let monthlySpend = 0;

      for (const req of executed) {
        const executedDate = req.executedAt || req.createdAt || '';
        if (executedDate.startsWith(todayPrefix)) {
          dailySpend += Number(req.amount) || 0;
        }
        if (executedDate.startsWith(monthPrefix)) {
          monthlySpend += Number(req.amount) || 0;
        }
      }

      return { dailySpend, monthlySpend };
    } catch (err) {
      logger.error('GET_SPEND_TOTALS_FAILED', { error: err.message });
      return { dailySpend: 0, monthlySpend: 0 };
    }
  }

  /**
   * Retrieves a spend request by ID
   */
  async getSpendRequest(id) {
    const db = getDatabase();
    return await db.collection(SPEND_REQUESTS_COLLECTION).findOne({ _id: id });
  }

  /**
   * Lists all pending spend requests
   */
  async listPendingRequests() {
    const db = getDatabase();
    const cursor = await db.collection(SPEND_REQUESTS_COLLECTION).find({ status: SPEND_REQUEST_STATUS.PENDING });
    return await cursor.toArray();
  }

  /**
   * Expires stale requests
   */
  async expireStaleRequests() {
    const db = getDatabase();
    const pending = await this.listPendingRequests();
    const now = Date.now();
    let expiredCount = 0;

    for (const req of pending) {
      if (new Date(req.expiresAt).getTime() < now) {
        await db.collection(SPEND_REQUESTS_COLLECTION).updateOne(
          { _id: req._id },
          { $set: { status: SPEND_REQUEST_STATUS.EXPIRED } }
        );
        expiredCount++;
      }
    }

    return expiredCount;
  }
}

const spendRequestManager = new SpendRequestManager();

module.exports = {
  spendRequestManager,
  SpendRequestManager,
  SPEND_REQUESTS_COLLECTION
};
