const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.OPERATOR_TELEGRAM_ALLOWED_IDS = '999999';
process.env.OPERATOR_WHATSAPP_NUMBER = '+2348000000000';

const { connectToDatabase, closeDatabase } = require('../src/database/connection');
const { initializeStateStore } = require('../src/database/stateStore');
const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');
const { mockChannel } = require('../src/agents/agent2Escalation/channels/mockChannel');
const { operatorConsole } = require('../src/console/operatorConsole');
const { contentBatchPlanner } = require('../src/agents/agent1Social/contentBatchPlanner');
const { designStudio } = require('../src/agents/agent1Social/designStudio');

describe('WhatsApp Escalation, Proactive Ideation & Design Studio', () => {
  const testDesignDir = path.resolve(process.cwd(), 'generated_designs');

  before(async () => {
    await connectToDatabase();
    await initializeStateStore();
  });

  after(async () => {
    await closeDatabase();
  });

  beforeEach(async () => {
    mockChannel.clear();
  });

  test('Escalation dispatches to both Telegram and WhatsApp channels', async () => {
    await escalationEngine.createEscalation({
      title: 'VIP Lead Waiting',
      summary: 'A boutique hotel manager requested a custom quote.',
      neededAction: 'Approve reply',
      urgency: 'high'
    });

    const history = mockChannel.sentMessages;
    const channels = history.map(m => m.options?.channel || 'telegram');
    assert.ok(channels.includes('telegram'), 'Expected Telegram dispatch');
    assert.ok(channels.includes('whatsapp'), 'Expected WhatsApp dispatch');
  });

  test('Operator Console authenticates Victor on WhatsApp and rejects unknown numbers', async () => {
    const unauthorized = await operatorConsole.handleCommand({
      senderId: '2348099999999',
      commandText: '/status',
      channel: 'whatsapp'
    });
    assert.equal(unauthorized.success, false);

    const authorized = await operatorConsole.handleCommand({
      senderId: '2348000000000',
      commandText: '/status',
      channel: 'whatsapp'
    });
    assert.equal(authorized.success, true);
    assert.match(authorized.reply, /Alex Antares — System Status/);
  });

  test('Proactive content ideation brainstorms ideas and notifies Victor', async () => {
    const res = await contentBatchPlanner.brainstormContentIdeas({
      count: 2,
      targetPlatform: 'facebook'
    });

    assert.equal(res.createdDrafts.length, 2);
    assert.ok(res.escalationId, 'Expected escalation notification for Victor');

    const history = mockChannel.sentMessages;
    assert.ok(history.some(m => m.text.includes('Fresh Content Ideas')));
  });

  test('Design Studio generates SVG poster on eventful day and hands off to Social Media Manager', async () => {
    // Sept 27 = World Tourism Day
    const worldTourismDay = new Date('2026-09-27T10:00:00Z');
    const result = await designStudio.runEventfulDayCheck({
      date: worldTourismDay,
      platform: 'instagram'
    });

    assert.equal(result.isEventfulDay, true);
    assert.equal(result.eventName, 'World Tourism Day');
    assert.ok(result.filePath.endsWith('.svg'));
    assert.ok(fs.existsSync(result.filePath), 'SVG file should exist on disk');
    assert.ok(result.svgContent.includes('<svg'));
    assert.equal(result.draft.platform, 'instagram');
    assert.equal(result.draft.mediaAssetPath, result.filePath);
    assert.doesNotMatch(result.draft.bodyText, /\bAI\b/);

    // Clean up generated test SVG
    if (fs.existsSync(result.filePath)) {
      fs.unlinkSync(result.filePath);
    }
  });

  test('Operator /post, /ideas, and /design commands work end-to-end', async () => {
    const ideasRes = await operatorConsole.handleCommand({
      senderId: '999999',
      commandText: '/ideas facebook',
      channel: 'telegram'
    });
    assert.equal(ideasRes.success, true);
    assert.match(ideasRes.reply, /Brainstormed/);

    const designRes = await operatorConsole.handleCommand({
      senderId: '999999',
      commandText: '/design Summer Booking Rush',
      channel: 'telegram'
    });
    assert.equal(designRes.success, true);
    assert.match(designRes.reply, /Design Created/);

    // Clean up any generated svg from /design
    if (fs.existsSync(testDesignDir)) {
      for (const f of fs.readdirSync(testDesignDir)) {
        if (f.endsWith('.svg')) fs.unlinkSync(path.join(testDesignDir, f));
      }
    }

    const postRes = await operatorConsole.handleCommand({
      senderId: '999999',
      commandText: '/post facebook: Never miss a guest booking after midnight.',
      channel: 'telegram'
    });
    assert.equal(postRes.success, true);
    assert.match(postRes.reply, /Published to FACEBOOK/);
  });
});
