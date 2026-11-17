const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { cadenceEngine } = require('../src/agents/agent1Social/cadenceEngine');
const { contactMemory, LEAD_STAGES } = require('../src/memory/contactMemory');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');
const { mockChannel } = require('../src/agents/agent2Escalation/channels/mockChannel');

describe('Step 5: Lead Follow-Up Cadence Engine & Stop Conditions', () => {
  beforeEach(() => {
    resetInMemoryDatabase();
    mockChannel.clear();
  });

  test('Enrolls buying-intent lead and schedules multi-touch cadence', async () => {
    await contactMemory.upsertContact('lead_resort_miami', {
      name: 'Michael',
      business: 'Miami Sands Hotel'
    });

    const enrollment = await cadenceEngine.enrollContactInCadence({
      contactId: 'lead_resort_miami',
      platform: 'facebook',
      initialInquiry: 'Want pricing for 50 rooms'
    });

    assert.equal(enrollment.enrolled, true);
    assert.equal(enrollment.nextStep, 1);
    assert.equal(enrollment.delayHours, 24);
  });

  test('Stop Condition 1: Opt-Out ("STOP") halts cadence immediately and marks contact opted-out', async () => {
    const contactId = 'lead_optout_cadence';
    await contactMemory.upsertContact(contactId, { name: 'Sarah' });

    const stopCheck = await cadenceEngine.checkInboundStopConditions(contactId, 'Please STOP messaging me.');
    assert.equal(stopCheck.stopCadence, true);
    assert.equal(stopCheck.newStage, LEAD_STAGES.OPTED_OUT);

    const contact = await contactMemory.getContact(contactId);
    assert.equal(contact.optOut, true);
    assert.equal(contact.leadStage, LEAD_STAGES.OPTED_OUT);
  });

  test('Stop Condition 2: Negative reply ("Not interested") halts cadence and marks closed_lost', async () => {
    const contactId = 'lead_negative_reply';
    await contactMemory.upsertContact(contactId, { name: 'Robert' });

    const stopCheck = await cadenceEngine.checkInboundStopConditions(contactId, 'No thanks, we are not interested right now.');
    assert.equal(stopCheck.stopCadence, true);
    assert.equal(stopCheck.newStage, LEAD_STAGES.CLOSED_LOST);

    const contact = await contactMemory.getContact(contactId);
    assert.equal(contact.leadStage, LEAD_STAGES.CLOSED_LOST);
  });

  test('Stop Condition 3: Conversion ("Let\'s schedule a call") halts cadence and marks proposal_sent', async () => {
    const contactId = 'lead_converted_reply';
    await contactMemory.upsertContact(contactId, { name: 'Clara' });

    const stopCheck = await cadenceEngine.checkInboundStopConditions(contactId, 'Sounds good! Let\'s schedule a call with Victor.');
    assert.equal(stopCheck.stopCadence, true);
    assert.equal(stopCheck.newStage, LEAD_STAGES.PROPOSAL_SENT);

    const contact = await contactMemory.getContact(contactId);
    assert.equal(contact.leadStage, LEAD_STAGES.PROPOSAL_SENT);
  });

  test('Draft-First Execution: Cadence step proposes follow-up message to Victor for approval', async () => {
    const contactId = 'lead_draft_execution';
    await contactMemory.upsertContact(contactId, {
      name: 'James',
      business: 'Harbor Boutique Hotel'
    });

    await cadenceEngine.executeCadenceStep({
      contactId,
      platform: 'instagram',
      stepIndex: 0 // Step 1 (Day 1)
    });

    const pending = await escalationEngine.getPendingEscalations();
    const cadenceEsc = pending.find(e => e.metadata?.step === 1 && e.contactId === contactId);

    assert.ok(cadenceEsc);
    assert.match(cadenceEsc.title, /Follow-Up Cadence \(Step 1\/3\)/);
    assert.doesNotMatch(cadenceEsc.metadata.proposedMessage, /\bAI\b/);
  });
});
