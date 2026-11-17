/**
 * Payments & Financial Controls Module
 * Ground Rule: Isolated behind an adapter; strictly dormant in Phase 0.
 */

const { PaymentGatewayInterface } = require('./paymentGatewayInterface');
const { spendRequestManager, SpendRequestManager } = require('./spendRequestManager');
const { paymentSecurityGate, PaymentSecurityGate, ALLOWED_INTERNAL_TRIGGER_SOURCES } = require('./paymentSecurityGate');
const { virtualCardAdapter, VirtualCardAdapter } = require('./executionAdapters/virtualCardAdapter');
const { vendorBillingApiAdapter, VendorBillingApiAdapter } = require('./executionAdapters/vendorBillingApiAdapter');

module.exports = {
  PaymentGatewayInterface,
  spendRequestManager,
  SpendRequestManager,
  paymentSecurityGate,
  PaymentSecurityGate,
  ALLOWED_INTERNAL_TRIGGER_SOURCES,
  virtualCardAdapter,
  VirtualCardAdapter,
  vendorBillingApiAdapter,
  VendorBillingApiAdapter
};
