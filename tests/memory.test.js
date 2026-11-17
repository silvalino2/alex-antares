const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { conversationMemory } = require('../src/memory/conversationMemory');
const { contactMemory, LEAD_STAGES } = require('../src/memory/contactMemory');
const { knowledgeBase } = require('../src/memory/knowledgeBase');
const { operatorMemory } = require('../src/memory/operatorMemory');
const { proofRegistry } = require('../src/memory/proofRegistry');
const { contentLibrary } = require('../src/memory/contentLibrary');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { mockChannel } = require('../src/agents/agent2Escalation/channels/mockChannel');

describe('Step 3: Memory Layers, Knowledge Base, Proof Registry & Content Library', () => {
  beforeEach(() => {
    resetInMemoryDatabase();
    mockChannel.clear();
  });

  describe('Layer 1: Conversation Memory (Context Windowing & Privacy)', () => {
    test('Appends messages and retrieves formatted window with older rolling summary', async () => {
      const contactId = 'contact_hotel_101';
      const platform = 'instagram';

      // Simulate 8 conversation turns (window size is default 6)
      for (let i = 1; i <= 8; i++) {
        await conversationMemory.appendMessage({
          contactId,
          platform,
          role: i % 2 === 1 ? 'contact' : 'assistant',
          text: `Message turn ${i}: Inquiring about guest check-in automation.`
        });
      }

      const context = await conversationMemory.getContextForLlm(contactId, platform, 6);
      assert.equal(context.totalMessages, 8);
      assert.equal(context.recentMessages.length, 6);
      assert.equal(context.olderMessageCount, 2);
      assert.ok(context.formattedContext.includes('[Earlier Conversation Summary (2 turns)'));
      assert.ok(context.formattedContext.includes('Message turn 8'));
    });

    test('Purges conversation data on erasure request', async () => {
      const contactId = 'contact_purge_test';
      await conversationMemory.appendMessage({
        contactId,
        platform: 'facebook',
        role: 'contact',
        text: 'Please delete my data.'
      });

      await conversationMemory.deleteContactConversations(contactId);
      const context = await conversationMemory.getContextForLlm(contactId, 'facebook');
      assert.equal(context.totalMessages, 0);
    });
  });

  describe('Layer 2: Contact Memory (Lead Profiling, Opt-Out & PII Hygiene)', () => {
    test('Creates lead profile with explicit stated needs and objections without inferring attributes', async () => {
      const contact = await contactMemory.upsertContact('lead_paradise_resort', {
        name: 'Sarah Jenkins',
        role: 'General Manager',
        business: 'Paradise Coast Resort',
        country: 'US',
        timezone: 'America/New_York',
        statedNeeds: ['Automate WhatsApp booking inquiries', 'Answer weekend FAQ calls'],
        objections: ['Worried automated system might sound robotic']
      });

      assert.equal(contact.contactId, 'lead_paradise_resort');
      assert.equal(contact.leadStage, LEAD_STAGES.NEW_INQUIRY);
      assert.equal(contact.statedNeeds.length, 2);
      assert.equal(contact.country, 'US');
      assert.equal(contact.optOut, false);
    });

    test('Global opt-out is honored and recorded across all platforms', async () => {
      const contactId = 'lead_optout_test';
      await contactMemory.upsertContact(contactId, { name: 'Mark' });

      assert.equal(await contactMemory.isOptedOut(contactId), false);

      await contactMemory.setOptOut(contactId, 'User sent STOP via SMS');
      assert.equal(await contactMemory.isOptedOut(contactId), true);

      const contact = await contactMemory.getContact(contactId);
      assert.equal(contact.leadStage, LEAD_STAGES.OPTED_OUT);
      assert.equal(contact.optOut, true);
    });

    test('Exports and permanently deletes contact data on request (GDPR/NDPR)', async () => {
      const contactId = 'lead_gdpr_test';
      await contactMemory.upsertContact(contactId, { name: 'Elena', country: 'CA' });

      const exported = await contactMemory.exportContactData(contactId);
      assert.ok(exported);
      assert.equal(exported.profile.name, 'Elena');

      await contactMemory.deleteContactData(contactId);
      const afterDelete = await contactMemory.getContact(contactId);
      assert.equal(afterDelete, null);
    });
  });

  describe('Layer 3: Knowledge Base (Approved Facts Only)', () => {
    test('Seeds and queries approved Antares hospitality facts', async () => {
      await knowledgeBase.seedKnowledgeBase();

      const servicesFacts = await knowledgeBase.queryApprovedFacts('services');
      assert.ok(servicesFacts.length > 0);
      assert.match(servicesFacts[0].content, /automated guest communication infrastructure/i);

      const pricingFacts = await knowledgeBase.queryApprovedFacts('pricing');
      assert.ok(pricingFacts.length > 0);
      assert.match(pricingFacts[0].content, /custom-scoped based on property size/i);
    });

    test('Generates strict prompt context restricting LLM to approved facts', async () => {
      await knowledgeBase.seedKnowledgeBase();
      const promptContext = await knowledgeBase.getKnowledgePromptContext();

      assert.ok(promptContext.includes('=== APPROVED ANTARES KNOWLEDGE BASE'));
      assert.ok(promptContext.includes('CRITICAL RULE: You may only state business facts present above.'));
    });
  });

  describe('Layer 4: Operator Memory (Victor Style Corrections & Few-Shot)', () => {
    test('Records operator correction and formats few-shot prompt examples', async () => {
      await operatorMemory.recordFeedback({
        originalDraft: 'Our AI will generate 200% more bookings for your hotel.',
        correctedText: 'Our automated system recovers missed off-hours booking inquiries.',
        reason: 'Never use the word AI and never make unsubstantiated revenue claims.',
        category: 'social_post'
      });

      const examples = await operatorMemory.getFewShotExamples('social_post', 3);
      assert.equal(examples.length, 1);
      assert.equal(examples[0].correctedText, 'Our automated system recovers missed off-hours booking inquiries.');

      const promptContext = await operatorMemory.getFormattedFewShotPrompt('social_post');
      assert.ok(promptContext.includes('=== OPERATOR STYLE EXAMPLES'));
      assert.ok(promptContext.includes('Never use the word AI'));
    });
  });

  describe('Proof Registry (Anti-Fabrication & Evidenced Claims)', () => {
    test('Blocks unverified case study or testimonial claims with no backing registry entry', async () => {
      const fabricatedCopy = 'Case study: How boutique hotel Azure scaled revenue by 50% using our system.';
      const check = await proofRegistry.validateCopyAgainstProof(fabricatedCopy);

      assert.equal(check.valid, false);
      assert.ok(check.violations.some(v => v.includes('UNVERIFIED_CLAIM_REJECTED')));
    });

    test('Permits claims matching verified permission-flagged proof assets', async () => {
      await proofRegistry.registerProof({
        proofId: 'proof_demo_01',
        claim: 'Antares automated WhatsApp reservation sandbox responds in under 15 seconds.',
        category: 'sandbox_demo',
        evidenceUrl: 'https://demo.antares.example/walkthrough',
        permissionFlag: true
      });

      const permittedCopy = 'Check our demo: Antares automated WhatsApp reservation sandbox responds in under 15 seconds.';
      const check = await proofRegistry.validateCopyAgainstProof(permittedCopy);
      assert.equal(check.valid, true);
      assert.equal(check.violations.length, 0);
    });
  });

  describe('Content Library & Low-Stock Trigger', () => {
    test('Enforces outbound "AI" validator and adds approved post', async () => {
      const draft = await contentLibrary.addDraft({
        platform: 'instagram',
        topic: 'Missed guest inquiries',
        hook: 'What happens when a traveler messages your hotel at 2 AM?',
        bodyText: 'Our AI answers guest questions instantly so front desk staff can rest.',
        callToAction: 'DM us for a system demo.'
      });

      assert.ok(draft.contentId);
      assert.equal(draft.status, 'draft');
      // Verify "AI" was rewritten to "automated system"
      assert.match(draft.bodyText, /automated system/i);
      assert.doesNotMatch(draft.bodyText, /\bAI\b/);
    });

    test('Triggers Agent 2 escalation when approved inventory drops below threshold', async () => {
      // Library starts with 0 approved items (under threshold of 3)
      const stockStatus = await contentLibrary.checkLowStockAndAlert(3);

      assert.equal(stockStatus.lowStock, true);
      assert.equal(stockStatus.approvedCount, 0);
      assert.equal(stockStatus.alertTriggered, true);

      // Verify Agent 2 received the low-stock escalation notification
      const lastMsg = mockChannel.getLastMessage();
      assert.ok(lastMsg);
      assert.match(lastMsg.text, /Content Library Stock Alert: 0 Approved Posts Remaining/);
      assert.match(lastMsg.text, /Approve new batch of content proposals/);
    });

    test('Approving drafts increases approved inventory and publishing decrements it', async () => {
      const draft = await contentLibrary.addDraft({
        platform: 'facebook',
        topic: 'Front desk workload',
        bodyText: 'Hospitality teams spend 3+ hours daily answering routine guest FAQs.'
      });

      await contentLibrary.approveDraft(draft.contentId);

      const nextItem = await contentLibrary.getNextApprovedItem('facebook');
      assert.ok(nextItem);
      assert.equal(nextItem.contentId, draft.contentId);

      await contentLibrary.markPublished(draft.contentId, { postUrl: 'https://facebook.com/post/1' });
      const nextAfterPublish = await contentLibrary.getNextApprovedItem('facebook');
      assert.equal(nextAfterPublish, null);
    });
  });
});
