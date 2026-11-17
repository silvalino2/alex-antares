/**
 * Abstract Payment Gateway & Spend Controller Interface
 * Ground Rule: Isolate all spend and payment capabilities behind an adapter interface.
 * Ground Rule 6: Never store secrets, card data, or payment credentials.
 */

class PaymentGatewayInterface {
  /**
   * Generates a structured spend proposal
   * @param {Object} params
   * @returns {Promise<Object>} Spend request record
   */
  async createSpendRequest(params) {
    throw new Error('createSpendRequest() must be implemented by payment gateway');
  }

  /**
   * Generates a cryptographically secure 6-digit one-time approval code
   * @param {string} requestId
   * @returns {Promise<string>} 6-digit code
   */
  async generateApprovalCode(requestId) {
    throw new Error('generateApprovalCode() must be implemented by payment gateway');
  }

  /**
   * Executes approved payment after rigorous verification of the 6-digit code and caps
   * @param {string} requestId
   * @param {string} approvalCode
   * @param {string} operatorId
   * @returns {Promise<{ success: boolean, transactionRef: string, receipt: Object }>}
   */
  async executePayment(requestId, approvalCode, operatorId) {
    throw new Error('executePayment() must be implemented by payment gateway');
  }

  /**
   * Verifies payment reconciliation and balance status
   * @param {string} transactionRef
   * @returns {Promise<{ reconciled: boolean, details: Object }>}
   */
  async verifyReconciliation(transactionRef) {
    throw new Error('verifyReconciliation() must be implemented by payment gateway');
  }
}

module.exports = {
  PaymentGatewayInterface
};
