/**
 * Layer 3: Knowledge Base
 * Ground Rule: Approved facts about Antares, services, pricing guidance, FAQs, brand rules.
 * Agents may ONLY state business facts that exist here or in the proof registry.
 * Never negotiate prices, promise timelines, or state facts not recorded here.
 */

const { getDatabase } = require('../database/connection');
const { logger } = require('../utils/logger');

const KNOWLEDGE_COLLECTION = 'knowledge_base';

const SEED_APPROVED_FACTS = [
  {
    factId: 'kb_antares_mission',
    category: 'company',
    topic: 'What is Antares?',
    content: 'Antares builds and deploys automated communication systems (voice, WhatsApp, SMS) specifically for hospitality businesses, including boutique hotels, resorts, and luxury stays.',
    tags: ['agency', 'overview', 'services']
  },
  {
    factId: 'kb_services_overview',
    category: 'services',
    topic: 'What services does Antares provide?',
    content: 'Antares deploys automated guest communication infrastructure: 24/7 automated voice answering, instant WhatsApp reservation inquiry handling, and automated SMS guest updates. We focus on recovering missed bookings, cutting front-desk response times to under 60 seconds, and freeing up staff hours.',
    tags: ['voice', 'whatsapp', 'sms', 'hospitality', 'features']
  },
  {
    factId: 'kb_business_outcomes',
    category: 'outcomes',
    topic: 'What business results does Antares target for hotels?',
    content: 'Antares focuses strictly on tangible hospitality metrics: (1) recovering missed direct bookings that occur outside front-desk operating hours, (2) providing instant responses to guest inquiries to increase booking conversions, and (3) saving hours of manual staff time spent answering routine FAQs (check-in, check-out, amenities, directions).',
    tags: ['results', 'bookings', 'conversion', 'staff_time']
  },
  {
    factId: 'kb_pricing_guidance',
    category: 'pricing',
    topic: 'How much does Antares cost?',
    content: 'Antares does not offer one-size-fits-all pricing packages. Every deployment is custom-scoped based on property size, monthly guest inquiry volume, and communication channels (voice, WhatsApp, SMS). Agents must never quote exact prices or negotiate discounts; instead, offer a direct scoping call with Victor.',
    tags: ['pricing', 'quote', 'custom_scope']
  },
  {
    factId: 'kb_brand_voice_rules',
    category: 'brand_rules',
    topic: 'Antares Brand Voice Rules',
    content: 'Brand voice is authoritative, practical, and outcome-focused. Focus on business outcomes (missed revenue recovered, response times, guest satisfaction), not technology jargon. Never use the word "AI" in public text. Always follow the structure: Problem ➔ Solution ➔ Evidenced Proof.',
    tags: ['voice', 'tone', 'guidelines']
  },
  {
    factId: 'kb_faq_human_or_bot',
    category: 'faqs',
    topic: 'Are you a human or a bot?',
    content: 'I\'m Alex, Antares\' automated assistant. I handle initial inquiries and schedule operational reviews. If you would prefer to speak directly with Victor, I can hand you over immediately.',
    tags: ['disclosure', 'transparency', 'handoff']
  }
];

class KnowledgeBase {
  /**
   * Initializes approved facts in the database if empty
   */
  async seedKnowledgeBase() {
    const db = getDatabase();
    const col = db.collection(KNOWLEDGE_COLLECTION);
    const count = await col.countDocuments();

    if (count === 0) {
      for (const item of SEED_APPROVED_FACTS) {
        await col.insertOne({
          ...item,
          verifiedBy: 'Victor',
          verifiedAt: new Date().toISOString()
        });
      }
      logger.info('KNOWLEDGE_BASE_SEEDED', { count: SEED_APPROVED_FACTS.length });
    }
  }

  /**
   * Retrieves approved knowledge facts by category and matching keywords
   */
  async queryApprovedFacts(category, keywords = []) {
    const db = getDatabase();
    const col = db.collection(KNOWLEDGE_COLLECTION);

    const query = {};
    if (category) {
      query.category = category;
    }

    const cursor = await col.find(query);
    let results = await cursor.toArray();

    if (results.length === 0) {
      // Return seed defaults if collection is empty
      results = SEED_APPROVED_FACTS.filter(f => !category || f.category === category);
    }

    if (keywords.length > 0) {
      const lowerKeys = keywords.map(k => k.toLowerCase());
      results = results.filter(f => {
        const text = `${f.topic} ${f.content} ${(f.tags || []).join(' ')}`.toLowerCase();
        return lowerKeys.some(k => text.includes(k));
      });
    }

    return results;
  }

  /**
   * Formats approved knowledge base context for inclusion in LLM prompt system instructions
   */
  async getKnowledgePromptContext() {
    const facts = await this.queryApprovedFacts();
    let text = '=== APPROVED ANTARES KNOWLEDGE BASE (STRICT FACTS ONLY) ===\n';
    facts.forEach(f => {
      text += `[Category: ${f.category.toUpperCase()} | Topic: ${f.topic}]\n${f.content}\n\n`;
    });
    text += 'CRITICAL RULE: You may only state business facts present above. Never invent prices or guarantees.\n';
    text += '=== END KNOWLEDGE BASE ===\n';
    return text;
  }
}

const knowledgeBase = new KnowledgeBase();

module.exports = {
  KnowledgeBase,
  knowledgeBase,
  KNOWLEDGE_COLLECTION,
  SEED_APPROVED_FACTS
};
