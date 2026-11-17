/**
 * Persistent System State & Kill-Switch Store
 * Persists runtime states (kill-switches, paused platforms, spend unlocks) in MongoDB Atlas.
 */

const { getDatabase } = require('./connection');
const { config, updateSpendUnlock } = require('../config');
const { recordAuditEvent } = require('./auditLog');
const { logger } = require('../utils/logger');

const STATE_COLLECTION = 'system_state';
const STATE_DOC_ID = 'global_ops_state';

// In-memory cache for ultra-fast checks in request paths
let cachedState = {
  systemPaused: false,
  paymentsPaused: false,
  pausedPlatforms: [],
  spendUnlocks: { ...config.spendUnlocks }
};

function resetStateStore() {
  cachedState = {
    systemPaused: false,
    paymentsPaused: false,
    pausedPlatforms: [],
    spendUnlocks: { ...config.spendUnlocks }
  };
}

async function initializeStateStore() {
  try {
    const db = getDatabase();
    const col = db.collection(STATE_COLLECTION);
    const existing = await col.findOne({ _id: STATE_DOC_ID });

    if (existing) {
      cachedState = {
        systemPaused: Boolean(existing.systemPaused),
        paymentsPaused: Boolean(existing.paymentsPaused),
        pausedPlatforms: Array.isArray(existing.pausedPlatforms) ? existing.pausedPlatforms : [],
        spendUnlocks: { ...config.spendUnlocks, ...(existing.spendUnlocks || {}) }
      };

      // Sync config spend unlocks
      for (const [k, v] of Object.entries(cachedState.spendUnlocks)) {
        updateSpendUnlock(k, v);
      }
    } else {
      resetStateStore();
      // Seed default state
      await col.insertOne({
        _id: STATE_DOC_ID,
        ...cachedState,
        updatedAt: new Date().toISOString()
      });
    }

    logger.info('SYSTEM_STATE_INITIALIZED', { cachedState });
    return cachedState;
  } catch (err) {
    logger.error('SYSTEM_STATE_INIT_ERROR', { error: err.message });
    return cachedState;
  }
}

async function persistState() {
  try {
    const db = getDatabase();
    const col = db.collection(STATE_COLLECTION);
    await col.updateOne(
      { _id: STATE_DOC_ID },
      { $set: { ...cachedState, updatedAt: new Date().toISOString() } }
    );
  } catch (err) {
    logger.error('PERSIST_STATE_FAILED', { error: err.message });
  }
}

function isSystemPaused() {
  return cachedState.systemPaused;
}

function isPlatformPaused(platform) {
  if (cachedState.systemPaused) return true;
  return cachedState.pausedPlatforms.includes(platform.toLowerCase());
}

function isPaymentsPaused() {
  if (cachedState.systemPaused) return true;
  return Boolean(cachedState.paymentsPaused);
}

async function setPaymentsPause(paused, reason = 'Operator command') {
  cachedState.paymentsPaused = paused;
  await persistState();
  await recordAuditEvent({
    agent: 'operator_console',
    action: paused ? 'PAYMENTS_PAUSED' : 'PAYMENTS_RESUMED',
    metadata: { reason }
  });
  logger.warn('PAYMENTS_PAUSE_STATE_CHANGED', { paymentsPaused: paused, reason });
  return cachedState;
}

async function setGlobalPause(paused, reason = 'Operator command') {
  cachedState.systemPaused = paused;
  await persistState();
  await recordAuditEvent({
    agent: 'operator_console',
    action: paused ? 'GLOBAL_PAUSE_ENGAGED' : 'GLOBAL_PAUSE_RELEASED',
    metadata: { reason }
  });
  logger.warn('GLOBAL_PAUSE_STATE_CHANGED', { systemPaused: paused, reason });
  return cachedState;
}

async function setPlatformPause(platform, paused, reason = 'Operator command') {
  const norm = platform.toLowerCase();
  if (paused) {
    if (!cachedState.pausedPlatforms.includes(norm)) {
      cachedState.pausedPlatforms.push(norm);
    }
  } else {
    cachedState.pausedPlatforms = cachedState.pausedPlatforms.filter(p => p !== norm);
  }
  await persistState();
  await recordAuditEvent({
    agent: 'operator_console',
    action: paused ? 'PLATFORM_PAUSED' : 'PLATFORM_RESUMED',
    platform: norm,
    metadata: { reason }
  });
  logger.info('PLATFORM_PAUSE_CHANGED', { platform: norm, paused });
  return cachedState;
}

async function unlockComponent(key, value = true, operatorId = 'operator') {
  if (key in cachedState.spendUnlocks) {
    cachedState.spendUnlocks[key] = value;
    updateSpendUnlock(key, value);
    await persistState();
    await recordAuditEvent({
      agent: 'operator_console',
      action: 'SPEND_UNLOCK_APPLIED',
      output: { key, value },
      metadata: { operatorId }
    });
    logger.audit('SPEND_UNLOCK_APPLIED', { key, value, operatorId });
    return true;
  }
  return false;
}

function getSystemState() {
  return { ...cachedState };
}

module.exports = {
  initializeStateStore,
  resetStateStore,
  isSystemPaused,
  isPlatformPaused,
  isPaymentsPaused,
  setGlobalPause,
  setPlatformPause,
  setPaymentsPause,
  unlockComponent,
  getSystemState
};
