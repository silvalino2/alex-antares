const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { isAuthorizedOperatorTelegramId, operatorHttpAuthMiddleware } = require('../src/security/auth');
const { operatorConsole } = require('../src/console/operatorConsole');
const { config } = require('../src/config');
const { resetInMemoryDatabase } = require('../src/database/connection');
const { initializeStateStore } = require('../src/database/stateStore');

describe('Operator Console Authentication & Command Parsing', () => {
  beforeEach(async () => {
    resetInMemoryDatabase();
    config.operator.telegramAllowedIds = ['99887766'];
    config.operator.apiKey = 'test_secret_operator_key_12345';
    await initializeStateStore();
  });

  test('Validates authorized operator Telegram ID from allowlist', () => {
    assert.equal(isAuthorizedOperatorTelegramId('99887766'), true);
    assert.equal(isAuthorizedOperatorTelegramId(99887766), true);
  });

  test('Rejects unauthorized Telegram sender IDs with security denial', async () => {
    assert.equal(isAuthorizedOperatorTelegramId('11122233'), false);

    const result = await operatorConsole.handleCommand({
      senderId: '11122233',
      commandText: '/status',
      channel: 'telegram'
    });

    assert.equal(result.success, false);
    assert.match(result.reply, /Access Denied/i);
  });

  test('HTTP Auth Middleware accepts valid Bearer token and rejects invalid token', () => {
    let nextCalled = false;
    const reqValid = {
      headers: { authorization: 'Bearer test_secret_operator_key_12345' },
      ip: '127.0.0.1'
    };
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(obj) { this.body = obj; return this; }
    };

    operatorHttpAuthMiddleware(reqValid, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);

    // Invalid Token
    let nextInvalidCalled = false;
    const reqInvalid = {
      headers: { authorization: 'Bearer WRONG_KEY' },
      ip: '127.0.0.1'
    };
    operatorHttpAuthMiddleware(reqInvalid, res, () => { nextInvalidCalled = true; });
    assert.equal(nextInvalidCalled, false);
    assert.equal(res.statusCode, 403);
  });

  test('Executes operator console commands (/status, /pause all, /resume, /caps)', async () => {
    const authorizedSender = '99887766';

    // 1. /status command
    const statusRes = await operatorConsole.handleCommand({
      senderId: authorizedSender,
      commandText: '/status',
      channel: 'telegram'
    });
    assert.equal(statusRes.success, true);
    assert.match(statusRes.reply, /Alex Antares — System Status/);

    // 2. /pause all command
    const pauseRes = await operatorConsole.handleCommand({
      senderId: authorizedSender,
      commandText: '/pause all',
      channel: 'telegram'
    });
    assert.equal(pauseRes.success, true);
    assert.match(pauseRes.reply, /Global kill switch engaged/);

    // 3. /resume command
    const resumeRes = await operatorConsole.handleCommand({
      senderId: authorizedSender,
      commandText: '/resume',
      channel: 'telegram'
    });
    assert.equal(resumeRes.success, true);
    assert.match(resumeRes.reply, /Global operations resumed/);

    // 4. /caps command
    const capsRes = await operatorConsole.handleCommand({
      senderId: authorizedSender,
      commandText: '/caps',
      channel: 'telegram'
    });
    assert.equal(capsRes.success, true);
    assert.match(capsRes.reply, /System Budget & Rate Caps/);
  });
});
