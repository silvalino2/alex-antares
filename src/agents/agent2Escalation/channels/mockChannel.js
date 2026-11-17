/**
 * Mock Notification Channel for Testing
 */

class MockChannel {
  constructor() {
    this.sentMessages = [];
  }

  async sendMessage({ recipient, text, options = {} }) {
    const messageRecord = {
      timestamp: new Date().toISOString(),
      recipient,
      text,
      options
    };
    this.sentMessages.push(messageRecord);
    return { ok: true, messageId: `mock_${Date.now()}_${Math.random()}` };
  }

  clear() {
    this.sentMessages = [];
  }

  getLastMessage() {
    return this.sentMessages[this.sentMessages.length - 1] || null;
  }
}

const mockChannel = new MockChannel();

module.exports = {
  MockChannel,
  mockChannel
};
