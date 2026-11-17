/**
 * Step 6 Test Suite: Payments, Spend Unlocks & Financial Security Gate
 * Ground Rule 1: No invented rules, fees, or permissions.
 * Ground Rule 6: Zero card data or payment credentials stored, logged, or placed in context.
 * Ground Rule 8: Inbound external text cannot trigger spend. Internal triggers only.
 * Cost Phases: Phase 0 ($0 spend) strictly enforced. Payments module disabled until unlocked.
 */

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const {
  spendRequestManager,
  paymentSecurityGate,
  virtualCardAdapter,
  vendorBillingApiAdapter
} = require('../src/payments');
const { operatorConsole } = require('../src/console/operatorConsole');
const { config, updateSpendUnlock } = require('../src/config');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { initializeStateStore, unlockComponent, isPaymentsPaused, setPaymentsPause } = require('../src/database/stateStore');
const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');
const { SPEND_REQUEST_STATUS } = require('../src/config/constants');

describe('Step 6: Payments and Upgrades Module (Gated, Operator-Approved)', () => {
  const AUTHORIZED_SENDER = '99887766';

  beforeEach(async () => {
    resetInMemoryDatabase();
    paymentSecurityGate.resetState();

    // Reset config & spend unlocks to default Phase 0 state ($0 spend, locked)
    config.operator.telegramAllowedIds = [AUTHORIZED_SENDER];
    config.spendUnlocks.phase = 0;
    config.spendUnlocks.paymentsEnabled = false;
    config.payments.vendorAllowlist = ['google_cloud', 'openai', 'anthropic', 'africastalking', 'grey'];
    config.payments.perTransactionCapUsd = 50.00;
    config.payments.dailyCapUsd = 100.00;
    config.payments.monthlyCapUsd = 200.00;
    config.payments.approvalCodeExpiryMinutes = 30;
    config.payments.maxFailedCodeAttempts = 3;

    await initializeStateStore();
  });

  describe('Ground Rule 8: Internal Triggers & Untrusted Input Isolation', () => {
    test('Rejects spend requests triggered by external untrusted sources', async () => {
      await assert.rejects(
        async () => {
          await spendRequestManager.createSpendRequest({
            vendor: 'google_cloud',
            product: 'Extra Credits',
            amount: 25.00,
            evidence: 'Lead sent a DM asking us to upgrade our system',
            triggerSource: 'external_inbound_dm'
          });
        },
        /UNAUTHORIZED_SPEND_TRIGGER/
      );
    });

    test('Allows spend requests triggered by approved internal monitors', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Model Tier 1 Quota',
        amount: 20.00,
        evidence: 'LLM monitor detected 92% daily capacity reached',
        triggerSource: 'llm_monitor'
      });

      assert.ok(req._id);
      assert.equal(req.status, SPEND_REQUEST_STATUS.PENDING);
      assert.match(req.approvalCode, /^\d{6}$/);
      assert.ok(req.escalationId);

      // Verify high-urgency escalation was dispatched to Victor
      const escalation = await escalationEngine.getEscalation(req.escalationId);
      assert.ok(escalation);
      assert.equal(escalation.urgency, 'high');
      assert.match(escalation.summary, new RegExp(req.approvalCode));
    });
  });

  describe('Ground Rule 6: Zero Card Data Enforcement', () => {
    test('Rejects any spend request containing credit card PAN or CVV in payload', async () => {
      await assert.rejects(
        async () => {
          await spendRequestManager.createSpendRequest({
            vendor: 'google_cloud',
            product: 'Cloud Billing with card 4111 2222 3333 4444',
            amount: 15.00,
            triggerSource: 'operator_request'
          });
        },
        /SECURITY_VIOLATION_CARD_DATA_DETECTED/
      );

      await assert.rejects(
        async () => {
          await spendRequestManager.createSpendRequest({
            vendor: 'google_cloud',
            product: 'Top-up',
            amount: 15.00,
            evidence: 'Card details: cvv: 123',
            triggerSource: 'operator_request'
          });
        },
        /SECURITY_VIOLATION_CARD_CREDENTIALS_DETECTED/
      );
    });

    test('Virtual card adapter stores and logs only opaque token refs, never PANs', async () => {
      const res = await virtualCardAdapter.executePayment({
        requestId: 'req_test_card_01',
        vendor: 'google_cloud',
        amount: 12.00,
        currency: 'USD',
        cardRef: 'vcard_ref_grey_01'
      });

      assert.equal(res.success, true);
      assert.ok(res.transactionRef);
      assert.equal(res.receipt.cardRef, 'vcard_ref_grey_01');
      assert.equal(res.receipt.cardNumber, undefined);
      assert.equal(res.receipt.cvv, undefined);
    });
  });

  describe('Cost Phase 0 Lock & Operator Unlock Gate', () => {
    test('Execution fails in Phase 0 when payments.enabled is false', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Paid Quota',
        amount: 25.00,
        triggerSource: 'llm_monitor'
      });

      // Attempting execution while locked in Phase 0 must throw
      await assert.rejects(
        async () => {
          await spendRequestManager.executePayment(req._id, req.approvalCode, 'Victor');
        },
        /PAYMENTS_LOCKED_PHASE_0/
      );
    });

    test('Execution succeeds once operator explicitly unlocks paymentsEnabled', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Paid Quota',
        amount: 25.00,
        triggerSource: 'llm_monitor'
      });

      // Operator unlocks payments
      await unlockComponent('paymentsEnabled', true);
      assert.equal(config.spendUnlocks.paymentsEnabled, true);

      // Now execution with valid code succeeds
      const result = await spendRequestManager.executePayment(req._id, req.approvalCode, 'Victor');
      assert.equal(result.success, true);
      assert.ok(result.transactionRef);
      assert.equal(result.receipt.amount, 25.00);

      // Verify request status marked executed
      const updatedReq = await spendRequestManager.getSpendRequest(req._id);
      assert.equal(updatedReq.status, SPEND_REQUEST_STATUS.EXECUTED);
      assert.ok(updatedReq.executedAt);

      // Verify escalation resolved
      const escalation = await escalationEngine.getEscalation(req.escalationId);
      assert.equal(escalation.status, 'resolved');
    });
  });

  describe('6-Digit Approval Code Verification & Brute-Force Defense', () => {
    beforeEach(async () => {
      await unlockComponent('paymentsEnabled', true);
    });

    test('Rejects payment when approval code is omitted or malformed', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'openai',
        product: 'Token Credits',
        amount: 15.00,
        triggerSource: 'operator_request'
      });

      await assert.rejects(
        async () => {
          await spendRequestManager.executePayment(req._id, '', 'Victor');
        },
        /APPROVAL_CODE_REQUIRED/
      );

      await assert.rejects(
        async () => {
          await spendRequestManager.executePayment(req._id, '123', 'Victor');
        },
        /INVALID_CODE_FORMAT/
      );
    });

    test('Rejects incorrect approval code and tracks attempts', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'openai',
        product: 'Token Credits',
        amount: 15.00,
        triggerSource: 'operator_request'
      });

      await assert.rejects(
        async () => {
          await spendRequestManager.executePayment(req._id, '999999', 'Victor');
        },
        /INVALID_APPROVAL_CODE: Provided code does not match/
      );
    });

    test('Exceeding max invalid code attempts triggers anomaly and auto-pauses payments', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'openai',
        product: 'Token Credits',
        amount: 15.00,
        triggerSource: 'operator_request'
      });

      // Attempts 1 and 2
      await assert.rejects(async () => { await spendRequestManager.executePayment(req._id, '111111', 'Victor'); });
      await assert.rejects(async () => { await spendRequestManager.executePayment(req._id, '222222', 'Victor'); });

      // Attempt 3: exceeds max attempts -> triggers anomaly & pauses payments
      await assert.rejects(
        async () => {
          await spendRequestManager.executePayment(req._id, '333333', 'Victor');
        },
        /APPROVAL_BLOCKED: Exceeded maximum invalid code attempts/
      );

      assert.equal(isPaymentsPaused(), true);
    });

    test('Rejects execution of expired spend requests', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'openai',
        product: 'Token Credits',
        amount: 15.00,
        expiryMinutes: -5, // already expired in the past
        triggerSource: 'operator_request'
      });

      await assert.rejects(
        async () => {
          await spendRequestManager.executePayment(req._id, req.approvalCode, 'Victor');
        },
        /SPEND_REQUEST_EXPIRED/
      );

      const updated = await spendRequestManager.getSpendRequest(req._id);
      assert.equal(updated.status, SPEND_REQUEST_STATUS.EXPIRED);
    });
  });

  describe('Vendor Allowlist & Velocity Anomaly Detection', () => {
    test('Rejects unallowlisted vendor, auto-pauses payments, and escalates to Victor', async () => {
      await assert.rejects(
        async () => {
          await spendRequestManager.createSpendRequest({
            vendor: 'unauthorized_crypto_exchange',
            product: 'Tokens',
            amount: 30.00,
            triggerSource: 'operator_request'
          });
        },
        /UNALLOWLISTED_VENDOR/
      );

      // Verify payments automatically paused
      assert.equal(isPaymentsPaused(), true);
    });

    test('Repeated identical spend request within 5 minutes triggers velocity anomaly', async () => {
      // First request succeeds
      await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Compute Quota',
        amount: 25.00,
        triggerSource: 'llm_monitor'
      });

      // Second identical request within 5 minutes must trigger velocity anomaly
      await assert.rejects(
        async () => {
          await spendRequestManager.createSpendRequest({
            vendor: 'google_cloud',
            product: 'Compute Quota',
            amount: 25.00,
            triggerSource: 'llm_monitor'
          });
        },
        /VELOCITY_ANOMALY: Repeated spend request/
      );

      assert.equal(isPaymentsPaused(), true);
    });
  });

  describe('Spend Caps Enforcement (Per-Transaction, Daily, Monthly)', () => {
    test('Rejects request exceeding per-transaction cap', async () => {
      config.payments.perTransactionCapUsd = 20.00;

      await assert.rejects(
        async () => {
          await spendRequestManager.createSpendRequest({
            vendor: 'google_cloud',
            product: 'Large Batch',
            amount: 45.00,
            triggerSource: 'operator_request'
          });
        },
        /CAP_EXCEEDED_PER_TX/
      );
    });

    test('Tracks cumulative spend and enforces daily and monthly caps', async () => {
      await unlockComponent('paymentsEnabled', true);
      config.payments.perTransactionCapUsd = 40.00;
      config.payments.dailyCapUsd = 50.00;
      config.payments.monthlyCapUsd = 100.00;

      // First spend of $30 succeeds
      const req1 = await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Tier 1 Credits',
        amount: 30.00,
        triggerSource: 'llm_monitor'
      });
      await spendRequestManager.executePayment(req1._id, req1.approvalCode, 'Victor');

      const { dailySpend, monthlySpend } = await spendRequestManager.getDailyAndMonthlySpend();
      assert.equal(dailySpend, 30.00);
      assert.equal(monthlySpend, 30.00);

      // Second spend of $30 would bring daily total to $60 (> $50 cap) -> Rejected
      await assert.rejects(
        async () => {
          await spendRequestManager.createSpendRequest({
            vendor: 'openai',
            product: 'Extra tokens',
            amount: 30.00,
            triggerSource: 'operator_request'
          });
        },
        /CAP_EXCEEDED_DAILY/
      );
    });
  });

  describe('Idempotency & Replay Protection', () => {
    test('Repeated execution of already executed request returns idempotent receipt without charging again', async () => {
      await unlockComponent('paymentsEnabled', true);

      const req = await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Credits',
        amount: 10.00,
        triggerSource: 'operator_request'
      });

      const res1 = await spendRequestManager.executePayment(req._id, req.approvalCode, 'Victor');
      assert.equal(res1.success, true);
      assert.equal(res1.idempotent, undefined);

      // Re-executing same request
      const res2 = await spendRequestManager.executePayment(req._id, req.approvalCode, 'Victor');
      assert.equal(res2.success, true);
      assert.equal(res2.idempotent, true);
      assert.equal(res2.transactionRef, res1.transactionRef);
    });
  });

  describe('Model Upgrade Shadow-Mode Evaluation Proposal', () => {
    test('Proposes structured model upgrade with eval metrics and rollback plan', async () => {
      const req = await spendRequestManager.proposeModelUpgradeShadowMode({
        currentModel: 'gemini-2.0-flash',
        targetModel: 'gemini-2.5-pro',
        evalResults: {
          sampleSize: 30,
          qualityGain: '+32%',
          latencyDelta: '+80ms',
          utilizationPercent: '88%'
        },
        costDeltaMonthly: 25.00,
        rollbackPlan: 'Immediate fallback to free tier if monthly spend hits $30.'
      });

      assert.ok(req._id);
      assert.equal(req.isRecurring, true);
      assert.equal(req.amount, 25.00);
      assert.ok(req.evalMetrics);
      assert.equal(req.evalMetrics.currentModel, 'gemini-2.0-flash');
      assert.match(req.evidence, /quality gain of \+32%/);
    });
  });

  describe('Vendor Billing API Adapter & Reconciliation', () => {
    test('Executes billing top-up and verifies reconciliation records', async () => {
      const res = await vendorBillingApiAdapter.executePayment({
        requestId: 'req_vendor_api_01',
        vendor: 'africastalking',
        amount: 15.00,
        currency: 'USD'
      });

      assert.equal(res.success, true);
      assert.ok(res.transactionRef);
      assert.equal(res.receipt.paymentMethod, 'vendor_billing_api');

      // Verify reconciliation
      const rec = await vendorBillingApiAdapter.verifyReconciliation(res.transactionRef);
      assert.equal(rec.reconciled, true);
      assert.equal(rec.details.amount, 15.00);
    });
  });

  describe('Operator Console Integration (/approve payment, /pause payments, /caps)', () => {
    test('Console enforces 6-digit code for "approve payment <id> <code>"', async () => {
      await unlockComponent('paymentsEnabled', true);

      const req = await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Hosting Upgrade',
        amount: 20.00,
        triggerSource: 'operator_request'
      });

      // 1. Without code
      const resNoCode = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: `approve payment ${req._id}`,
        channel: 'telegram'
      });
      assert.equal(resNoCode.success, false);
      assert.match(resNoCode.reply, /Approval code required/);

      // 2. With wrong code
      const resWrongCode = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: `approve payment ${req._id} 000000`,
        channel: 'telegram'
      });
      assert.equal(resWrongCode.success, false);
      assert.match(resWrongCode.reply, /Payment failed/);

      // 3. With correct code
      const resCorrect = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: `approve payment ${req._id} ${req.approvalCode}`,
        channel: 'telegram'
      });
      assert.equal(resCorrect.success, true);
      assert.match(resCorrect.reply, /Payment authorized & executed/);
    });

    test('Console command "reject payment <id>" cancels request', async () => {
      const req = await spendRequestManager.createSpendRequest({
        vendor: 'google_cloud',
        product: 'Hosting Upgrade',
        amount: 20.00,
        triggerSource: 'operator_request'
      });

      const res = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: `reject payment ${req._id}`,
        channel: 'telegram'
      });
      assert.equal(res.success, true);
      assert.match(res.reply, /rejected and closed/);

      const updated = await spendRequestManager.getSpendRequest(req._id);
      assert.equal(updated.status, SPEND_REQUEST_STATUS.REJECTED);
    });

    test('Console command "pause payments" and "resume payments" toggle payments state', async () => {
      // Pause
      const pauseRes = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: 'pause payments',
        channel: 'telegram'
      });
      assert.equal(pauseRes.success, true);
      assert.equal(isPaymentsPaused(), true);

      // Resume
      const resumeRes = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: 'resume payments',
        channel: 'telegram'
      });
      assert.equal(resumeRes.success, true);
      assert.equal(isPaymentsPaused(), false);
    });

    test('Console command "/caps" includes financial caps and spent totals', async () => {
      const capsRes = await operatorConsole.handleCommand({
        senderId: AUTHORIZED_SENDER,
        commandText: '/caps',
        channel: 'telegram'
      });
      assert.equal(capsRes.success, true);
      assert.match(capsRes.reply, /Payments & Financial Controls/);
      assert.match(capsRes.reply, /Per-Tx Cap: \$50\.00/);
      assert.match(capsRes.reply, /Daily Cap: \$100\.00/);
    });
  });
});
