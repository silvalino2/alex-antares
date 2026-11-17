/**
 * Layer 1: Conversation Memory (per contact and platform)
 * Ground Rule: Send only the relevant window and summary to the LLM.
 * Privacy Rule: Redact sensitive credentials; never store passwords or card data.
 */

const { getDatabase } = require('../database/connection');
const { scrubSensitiveData, logger } = require('../utils/logger');
const { recordAuditEvent } = require('../database/auditLog');

const CONVERSATIONS_COLLECTION = 'conversation_history';
const DEFAULT_WINDOW_SIZE = 6; // Last 6 turns sent to LLM to preserve token budget

class ConversationMemory {
  /**
   * Appends a message to conversation history
   *
   * @param {Object} params
   * @param {string} params.contactId
   * @param {string} params.platform - 'facebook' | 'instagram' | 'youtube' | 'tiktok'
   * @param {string} params.role - 'contact' | 'assistant' | 'operator'
   * @param {string} params.text
   * @param {Object} [params.metadata]
   */
  async appendMessage({ contactId, platform, role, text, metadata = {} }) {
    if (!contactId || !text) {
      throw new Error('contactId and text are required to record conversation message');
    }

    const db = getDatabase();
    const col = db.collection(CONVERSATIONS_COLLECTION);

    const scrubbedText = scrubSensitiveData(text);
    const messageDoc = {
      contactId,
      platform: (platform || 'general').toLowerCase(),
      role, // 'contact' | 'assistant' | 'operator'
      text: scrubbedText,
      timestamp: new Date().toISOString(),
      metadata: scrubSensitiveData(metadata)
    };

    await col.insertOne(messageDoc);
    logger.debug('CONVERSATION_MESSAGE_RECORDED', { contactId, platform, role });

    return messageDoc;
  }

  /**
   * Retrieves conversation context optimized for LLM prompting:
   * Returns a compact recent message window plus rolling summary of older history.
   *
   * @param {string} contactId
   * @param {string} platform
   * @param {number} [windowSize=DEFAULT_WINDOW_SIZE]
   * @returns {Promise<{ recentMessages: Array, totalMessages: number, formattedContext: string }>}
   */
  async getContextForLlm(contactId, platform, windowSize = DEFAULT_WINDOW_SIZE) {
    const db = getDatabase();
    const col = db.collection(CONVERSATIONS_COLLECTION);

    const query = { contactId };
    if (platform) {
      query.platform = platform.toLowerCase();
    }

    const cursor = await col.find(query);
    const allMessages = await cursor.toArray();

    // Sort chronologically ascending
    allMessages.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    if (allMessages.length === 0) {
      return {
        recentMessages: [],
        totalMessages: 0,
        formattedContext: 'No prior conversation history.'
      };
    }

    // Split into older history (for summary) and recent window
    const recentMessages = allMessages.slice(-windowSize);
    const olderMessages = allMessages.slice(0, -windowSize);

    let summaryText = '';
    if (olderMessages.length > 0) {
      const summarySnippets = olderMessages
        .map(m => `[${m.role.toUpperCase()}]: ${m.text.substring(0, 100)}`)
        .join('; ');
      summaryText = `[Earlier Conversation Summary (${olderMessages.length} turns): ${summarySnippets}]\n\n`;
    }

    const formattedTurns = recentMessages
      .map(m => `${m.role === 'contact' ? 'Contact' : m.role === 'assistant' ? 'Antares Automated Assistant' : 'Operator (Victor)'}: ${m.text}`)
      .join('\n');

    const formattedContext = `${summaryText}Recent Conversation:\n${formattedTurns}`;

    return {
      recentMessages,
      olderMessageCount: olderMessages.length,
      totalMessages: allMessages.length,
      formattedContext
    };
  }

  /**
   * Deletes all conversation records for a contact (GDPR/NDPR Right to Erasure)
   */
  async deleteContactConversations(contactId) {
    const db = getDatabase();
    const col = db.collection(CONVERSATIONS_COLLECTION);
    const result = await col.deleteOne({ contactId });
    logger.info('CONTACT_CONVERSATIONS_PURGED', { contactId });
    return result;
  }
}

const conversationMemory = new ConversationMemory();

module.exports = {
  ConversationMemory,
  conversationMemory,
  CONVERSATIONS_COLLECTION
};
