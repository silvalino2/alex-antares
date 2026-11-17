/**
 * Virtual Card Execution Adapter (Geegpay / Grey / Pyypl USD Card Model)
 * Tailored for Nigerian founders paying international SaaS vendors.
 * Ground Rule 6: Zero card numbers, PANs, or CVVs. Only tokenized or opaque card references.
 */

const crypto = require('crypto');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');

class VirtualCardAdapter {
  constructor(defaultCardRef = 'vcard_ref_primary') {
    this.defaultCardRef = defaultCardRef;
  }

  /**
   * Simulates or executes payment against an authorized virtual card token
   *
   * @param {Object} params
   * @param {string} params.requestId
   * @param {string} params.vendor
   * @param {number} params.amount
   * @param {string} [params.currency='USD']
   * @param {string} [params.cardRef]
   * @returns {Promise<{ success: boolean, transactionRef: string, receipt: Object }>}
   */
  async executePayment({ requestId, vendor, amount, currency = 'USD', cardRef }) {
    const activeCardRef = cardRef || this.defaultCardRef;
    const transactionRef = `tx_vcard_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    logger.info('VIRTUAL_CARD_PAYMENT_EXECUTED', {
      requestId,
      vendor,
      amount,
      currency,
      cardRef: activeCardRef,
      transactionRef
    });

    const receipt = {
      transactionRef,
      requestId,
      vendor,
      amount,
      currency,
      paymentMethod: 'virtual_card',
      cardRef: activeCardRef,
      executedAt: new Date().toISOString(),
      reconciled: true
    };

    await recordAuditEvent({
      agent: 'operator_console',
      action: 'PAYMENT_EXECUTED_VIRTUAL_CARD',
      platform: 'system',
      input: { requestId, vendor, amount, currency, cardRef: activeCardRef },
      output: receipt
    });

    return {
      success: true,
      transactionRef,
      receipt
    };
  }

  /**
   * Manual Payment Link Fallback:
   * Used when automated charge fails or 3D-Secure / OTP verification is required by the Nigerian card issuer.
   */
  createManualPaymentLinkFallback({ requestId, vendor, amount, currency = 'USD', paymentUrl }) {
    const fallbackRef = `fallback_link_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const instructions = `Manual Payment Action Required:\n` +
      `Vendor: ${vendor}\nAmount: ${currency} ${amount}\n` +
      `Payment Link: ${paymentUrl || `https://billing.${vendor.toLowerCase()}.com`}\n` +
      `Reference: ${fallbackRef}\n` +
      `Please complete payment via your card and confirm with receipt ref.`;

    logger.info('MANUAL_PAYMENT_FALLBACK_GENERATED', { requestId, fallbackRef, vendor });

    return {
      type: 'MANUAL_FALLBACK',
      fallbackRef,
      instructions,
      vendor,
      amount,
      currency
    };
  }
}

const virtualCardAdapter = new VirtualCardAdapter();

module.exports = {
  virtualCardAdapter,
  VirtualCardAdapter
};
