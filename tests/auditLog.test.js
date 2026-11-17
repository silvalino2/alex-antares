const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { recordAuditEvent, getRecentAuditLogs } = require('../src/database/auditLog');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { scrubSensitiveData } = require('../src/utils/logger');

describe('Append-Only Audit Log & Secret Scrubbing', () => {
  beforeEach(() => {
    resetInMemoryDatabase();
  });

  test('Records immutable audit events with full context metadata', async () => {
    const entry = await recordAuditEvent({
      agent: 'agent_1_social',
      action: 'DRAFT_POST_CREATED',
      platform: 'instagram',
      contactId: 'lead_77',
      input: { topic: 'Hotel booking recovery' },
      output: { draftId: 'draft_99' },
      model: 'gemini-2.0-flash',
      confidence: 0.94,
      autonomyLevel: 0,
      approvalStatus: 'pending'
    });

    assert.ok(entry.timestamp);
    assert.equal(entry.agent, 'agent_1_social');
    assert.equal(entry.action, 'DRAFT_POST_CREATED');
    assert.equal(entry.platform, 'instagram');
    assert.equal(entry.confidence, 0.94);

    const logs = await getRecentAuditLogs(10);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].action, 'DRAFT_POST_CREATED');
  });

  test('Strictly scrubs card numbers, passwords, and tokens before writing to audit log', async () => {
    const sensitivePayload = {
      user: 'test_client',
      apiKey: 'sk-secret-1234567890abcdef',
      password: 'SuperSecretPassword!',
      nested: {
        authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
        cardNumber: '4111 2222 3333 4444'
      }
    };

    const entry = await recordAuditEvent({
      agent: 'system',
      action: 'PAYMENT_TEST_EVENT',
      input: sensitivePayload
    });

    assert.equal(entry.input.apiKey, '[REDACTED]');
    assert.equal(entry.input.password, '[REDACTED]');
    assert.equal(entry.input.nested.authorization, '[REDACTED]');
    assert.equal(entry.input.nested.cardNumber, '[REDACTED]');
  });

  test('scrubSensitiveData utility scrubs card patterns and bearer tokens inside text strings', () => {
    const rawString = 'Client sent card 4532-1234-5678-9012 with Bearer eyJhbGciOiJIUzI1... for deposit.';
    const scrubbed = scrubSensitiveData(rawString);

    assert.doesNotMatch(scrubbed, /4532-1234-5678-9012/);
    assert.match(scrubbed, /\[REDACTED_CARD_NUMBER\]/);
    assert.match(scrubbed, /\[REDACTED_TOKEN\]/);
  });
});
