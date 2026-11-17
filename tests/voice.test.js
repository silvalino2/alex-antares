const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { VoiceXmlBuilder, escapeXml } = require('../src/voice/voiceXmlBuilder');
const { africasTalkingProvider } = require('../src/voice/africasTalkingProvider');
const { voiceEscalationManager, isQuietHoursInLagos } = require('../src/agents/agent2Escalation/voiceDormant');
const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { config } = require('../src/config');
const { ESCALATION_STATUS } = require('../src/config/constants');

describe('Step 2: Africa\'s Talking Voice Escalation Module & Safeguards', () => {
  beforeEach(() => {
    resetInMemoryDatabase();
    config.spendUnlocks.voiceEnabled = false; // Default dormant
    config.voice.maxCallsPerEscalation = 3;
    config.voice.maxCallsPerDay = 10;
    africasTalkingProvider.activeSessions.clear();
  });

  describe('Voice XML Builder', () => {
    test('Escapes special characters to prevent XML injection', () => {
      const unsafe = '<script>alert("hack")</script> & "quotes" \'apostrophes\'';
      const safe = escapeXml(unsafe);

      assert.doesNotMatch(safe, /<script>/);
      assert.ok(safe.includes('&lt;script&gt;'));
      assert.ok(safe.includes('&amp;'));
      assert.ok(safe.includes('&quot;'));
      assert.ok(safe.includes('&apos;'));
    });

    test('Generates compliant GetDigits XML with Say tag and DTMF callback', () => {
      const xml = VoiceXmlBuilder.buildGetDigitsPrompt({
        promptText: 'Antares Alert: High priority client inquiry.',
        callbackUrl: 'https://ops.antares.example/webhooks/voice/dtmf',
        numDigits: 1,
        timeout: 20
      });

      assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
      assert.ok(xml.includes('<Response>'));
      assert.ok(xml.includes('<GetDigits numDigits="1" timeout="20" finishOnKey="#" callbackUrl="https://ops.antares.example/webhooks/voice/dtmf">'));
      assert.ok(xml.includes('<Say voice="woman" playBeep="true">Antares Alert: High priority client inquiry.</Say>'));
      assert.ok(xml.includes('</Response>'));
    });

    test('Generates terminal announcement Say XML', () => {
      const xml = VoiceXmlBuilder.buildSayOnly('Thank you Victor. Execution approved.');
      assert.ok(xml.includes('<Say voice="woman">Thank you Victor. Execution approved.</Say>'));
    });
  });

  describe('Africa\'s Talking Call Placement & Session Lifecycle', () => {
    test('Initiates outbound call and stores active session metadata', async () => {
      const result = await africasTalkingProvider.makeOutboundCall({
        to: '+2348012345678',
        spokenText: 'Test escalation message',
        escalationId: 'esc_at_test_01'
      });

      assert.equal(result.success, true);
      assert.ok(result.sessionId);
      assert.equal(result.status, 'Queued');

      const session = africasTalkingProvider.activeSessions.get(result.sessionId);
      assert.ok(session);
      assert.equal(session.escalationId, 'esc_at_test_01');
      assert.equal(session.to, '+2348012345678');
    });

    test('buildCallAnswerResponse generates interactive menu with numbered options', () => {
      const xml = africasTalkingProvider.buildCallAnswerResponse({
        spokenText: 'Booking system integration error.',
        dtmfCallbackUrl: 'http://localhost:3000/webhooks/voice/dtmf'
      });

      assert.ok(xml.includes('Booking system integration error.'));
      assert.ok(xml.includes('Press 1 to acknowledge and approve.'));
      assert.ok(xml.includes('Press 2 to reject.'));
      assert.ok(xml.includes('Press 3 for operator WhatsApp transfer.'));
    });

    test('DTMF Digit 1 approves and resolves escalation', async () => {
      const escalation = await escalationEngine.createEscalation({
        title: 'High Urgency Lead Request',
        summary: 'Hotel chain wants 24/7 pilot.',
        neededAction: 'Approve pilot proposal',
        urgency: 'high'
      });

      const sessionId = 'test_session_dtmf_1';
      africasTalkingProvider.activeSessions.set(sessionId, {
        escalationId: escalation._id,
        to: '+2348012345678'
      });

      const dtmfResult = await africasTalkingProvider.processDtmfInput({
        sessionId,
        dtmfDigits: '1',
        isActive: '1'
      });

      assert.equal(dtmfResult.selectedOption, 1);
      assert.equal(dtmfResult.actionTaken, 'APPROVED_VIA_PHONE_KEYPAD');
      assert.ok(dtmfResult.xmlResponse.includes('Your approval has been confirmed and recorded'));

      // Verify escalation state is marked resolved in database
      const pendingList = await escalationEngine.getPendingEscalations();
      assert.equal(pendingList.some(e => e._id === escalation._id), false);
    });

    test('DTMF Digit 2 rejects and closes escalation', async () => {
      const escalation = await escalationEngine.createEscalation({
        title: 'Unbudgeted Spend Request',
        summary: 'Proposed server upgrade.',
        neededAction: 'Approve or reject',
        urgency: 'high'
      });

      const sessionId = 'test_session_dtmf_2';
      africasTalkingProvider.activeSessions.set(sessionId, {
        escalationId: escalation._id,
        to: '+2348012345678'
      });

      const dtmfResult = await africasTalkingProvider.processDtmfInput({
        sessionId,
        dtmfDigits: '2',
        isActive: '1'
      });

      assert.equal(dtmfResult.selectedOption, 2);
      assert.equal(dtmfResult.actionTaken, 'REJECTED_VIA_PHONE_KEYPAD');
      assert.ok(dtmfResult.xmlResponse.includes('The item has been rejected and closed'));
    });

    test('DTMF Invalid Digit returns clear voice guidance', async () => {
      const dtmfResult = await africasTalkingProvider.processDtmfInput({
        sessionId: 'test_session_invalid',
        dtmfDigits: '9',
        isActive: '1'
      });

      assert.equal(dtmfResult.actionTaken, 'INVALID_DTMF_INPUT');
      assert.ok(dtmfResult.xmlResponse.includes('Invalid selection received'));
    });

    test('Call Status Webhook records call metrics and cleans up completed sessions', async () => {
      const sessionId = 'test_session_status';
      africasTalkingProvider.activeSessions.set(sessionId, { escalationId: 'esc_99' });

      const webhookResult = await africasTalkingProvider.handleCallStatusWebhook({
        sessionId,
        status: 'Completed',
        durationInSeconds: 45,
        amount: '15.50',
        currencyCode: 'NGN'
      });

      assert.equal(webhookResult.handled, true);
      assert.equal(webhookResult.status, 'Completed');
      assert.equal(webhookResult.duration, 45);
      assert.equal(africasTalkingProvider.activeSessions.has(sessionId), false);
    });
  });

  describe('Feature Flag voice.enabled & Operator Unlock', () => {
    test('Dormant in Phase 0: voice.enabled = false logs "would have called" with simulated status', async () => {
      config.spendUnlocks.voiceEnabled = false;

      const result = await voiceEscalationManager.triggerVoiceEscalation({
        escalationId: 'esc_dormant_01',
        urgency: 'high',
        spokenSummary: 'Emergency test alert',
        currentCallAttempt: 1
      });

      assert.equal(result.dispatched, true);
      assert.equal(result.simulated, true);
      assert.equal(result.reason, 'VOICE_DORMANT_LOGGED_SUCCESSFULLY');
    });

    test('Live in Phase 1+: Flipping voice.enabled = true routes to live Africa\'s Talking provider', async () => {
      config.spendUnlocks.voiceEnabled = true;

      const result = await voiceEscalationManager.triggerVoiceEscalation({
        escalationId: 'esc_live_01',
        urgency: 'high',
        spokenSummary: 'Urgent system alert',
        currentCallAttempt: 1
      });

      assert.equal(result.dispatched, true);
      assert.equal(result.simulated, false);
      assert.equal(result.reason, 'LIVE_CALL_INITIATED');
      assert.ok(result.sessionId);
    });
  });
});
