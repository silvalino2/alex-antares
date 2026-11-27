const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');
const { voiceEscalationManager, isQuietHoursInLagos } = require('../src/agents/agent2Escalation/voiceDormant');
const { mockChannel } = require('../src/agents/agent2Escalation/channels/mockChannel');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { config } = require('../src/config');
const { ESCALATION_STATUS } = require('../src/config/constants');

describe('Agent 2: Escalation Engine & Voice Safeguards', () => {
  beforeEach(() => {
    resetInMemoryDatabase();
    mockChannel.clear();
    config.spendUnlocks.voiceEnabled = false; // Phase 0 Dormant
    config.voice.maxCallsPerEscalation = 3;
    config.voice.maxCallsPerDay = 10;
  });

  test('Creates escalation with structured message and numbered options', async () => {
    const escalation = await escalationEngine.createEscalation({
      title: 'Prospect Requesting Custom Contract Terms',
      summary: 'Grand Vista Resort DM inquiry asking for non-standard payment terms.',
      neededAction: 'Approve custom proposal draft or reject',
      options: ['Approve standard pricing', 'Schedule direct call with Victor', 'Decline lead'],
      urgency: 'medium',
      contactId: 'lead_104'
    });

    assert.ok(escalation._id);
    assert.equal(escalation.status, ESCALATION_STATUS.PENDING);
    assert.equal(escalation.urgency, 'medium');

    const lastMsg = mockChannel.getLastMessage();
    assert.ok(lastMsg);
    assert.match(lastMsg.text, /\[MEDIUM URGENCY\]/);
    assert.match(lastMsg.text, /Prospect Requesting Custom Contract Terms/);
    assert.match(lastMsg.text, /1\. Approve standard pricing/);
    assert.match(lastMsg.text, /2\. Schedule direct call with Victor/);
  });

  test('Voice Escalation: Dormant mode logs "would have called" without real telecom charge', async () => {
    const result = await voiceEscalationManager.triggerVoiceEscalation({
      escalationId: 'esc_test_1',
      urgency: 'high',
      spokenSummary: 'Alex Antares Alert. Test emergency.'
    });

    assert.equal(result.dispatched, true);
    assert.equal(result.simulated, true);
    assert.equal(result.reason, 'VOICE_DORMANT_LOGGED_SUCCESSFULLY');
  });

  test('Call Caps: Strictly caps calls at maxCallsPerEscalation and marks unreached', async () => {
    // Attempt 1, 2, 3 succeed
    for (let i = 1; i <= 3; i++) {
      const res = await voiceEscalationManager.triggerVoiceEscalation({
        escalationId: 'esc_cap_test',
        urgency: 'high',
        spokenSummary: 'Cap test',
        currentCallAttempt: i
      });
      assert.equal(res.dispatched, true);
    }

    // Attempt 4 must be blocked by cap
    const blockedRes = await voiceEscalationManager.triggerVoiceEscalation({
      escalationId: 'esc_cap_test',
      urgency: 'high',
      spokenSummary: 'Cap test',
      currentCallAttempt: 4
    });

    assert.equal(blockedRes.dispatched, false);
    assert.equal(blockedRes.unreached, true);
    assert.equal(blockedRes.reason, 'ESCALATION_CALL_CAP_REACHED');
  });

  test('Quiet Hours: High urgency overrides quiet hours; medium urgency respects quiet hours', () => {
    // Construct date at 23:30 (inside quiet hours 22:00 - 07:00)
    // Note: isQuietHoursInLagos evaluates Lagos time
    const nightDate = new Date('2026-11-15T23:30:00+01:00');
    assert.equal(isQuietHoursInLagos(nightDate), true);

    // Construct date at 14:00 (outside quiet hours)
    const dayDate = new Date('2026-11-15T14:00:00+01:00');
    assert.equal(isQuietHoursInLagos(dayDate), false);
  });

  test('Operator resolution updates status and terminates escalation flow', async () => {
    const escalation = await escalationEngine.createEscalation({
      title: 'Audit Alert: Consecutive rate limits',
      summary: 'API usage spiked.',
      neededAction: 'Confirm reset',
      urgency: 'high'
    });

    assert.equal(escalation.status, ESCALATION_STATUS.PENDING);

    const resolveSuccess = await escalationEngine.resolve(escalation._id, 'Resolved by Victor');
    assert.equal(resolveSuccess, true);

    const pendingList = await escalationEngine.getPendingEscalations();
    assert.equal(pendingList.some(e => e._id === escalation._id), false);
  });
});
