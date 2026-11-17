/**
 * Voice Escalation Module (Dormant in Phase 0, Live in Phase 1+)
 * Ground Rule: Ship it behind the feature flag voice.enabled = false.
 * Activation must require ONLY: funding provider account, putting credentials
 * in env vars, and flipping the unlock flag via console. No code changes.
 * Rules: Quiet hours in Africa/Lagos except urgency=high; call caps (3/escalation, 10/day); never loop.
 */

const { config } = require('../../config');
const { logger } = require('../../utils/logger');
const { recordAuditEvent } = require('../../database/auditLog');

// Lazy resolver to avoid circular dependency
function getAfricasTalkingProvider() {
  return require('../../voice/africasTalkingProvider').africasTalkingProvider;
}

/**
 * Checks if the given date/time falls within quiet hours in Africa/Lagos
 * Default quiet hours: 22:00 to 07:00
 *
 * @param {Date} [date] - Date object to check (defaults to now)
 * @returns {boolean} true if inside quiet hours
 */
function isQuietHoursInLagos(date = new Date()) {
  try {
    const lagosTimeString = date.toLocaleTimeString('en-US', {
      timeZone: config.operator.timezone || 'Africa/Lagos',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit'
    });

    const [currentHour, currentMinute] = lagosTimeString.split(':').map(Number);
    const currentTimeVal = currentHour * 60 + currentMinute;

    const [startHour, startMinute] = (config.voice.quietHours.start || '22:00').split(':').map(Number);
    const startTimeVal = startHour * 60 + startMinute;

    const [endHour, endMinute] = (config.voice.quietHours.end || '07:00').split(':').map(Number);
    const endTimeVal = endHour * 60 + endMinute;

    // Quiet hours cross midnight (e.g. 22:00 to 07:00)
    if (startTimeVal > endTimeVal) {
      return currentTimeVal >= startTimeVal || currentTimeVal < endTimeVal;
    } else {
      return currentTimeVal >= startTimeVal && currentTimeVal < endTimeVal;
    }
  } catch (err) {
    logger.warn('LAGOS_QUIET_HOURS_CHECK_ERROR', { error: err.message });
    return false;
  }
}

class VoiceEscalationManager {
  constructor() {
    this.dailyCallCount = 0;
    this.lastResetDate = new Date().toDateString();
  }

  _checkDailyReset() {
    const today = new Date().toDateString();
    if (today !== this.lastResetDate) {
      this.dailyCallCount = 0;
      this.lastResetDate = today;
    }
  }

  /**
   * Attempts to dispatch an escalation voice call to Victor
   *
   * @param {Object} params
   * @param {string} params.escalationId
   * @param {string} params.urgency - 'low' | 'medium' | 'high'
   * @param {string} params.spokenSummary - Short text to read via TTS
   * @param {number} [params.currentCallAttempt] - Number of times called for this escalation
   * @returns {Promise<{ dispatched: boolean, reason: string, simulated: boolean, unreached?: boolean, sessionId?: string }>}
   */
  async triggerVoiceEscalation(params) {
    this._checkDailyReset();
    const { escalationId, urgency, spokenSummary, currentCallAttempt = 1 } = params;

    // 1. Check Call Caps per Escalation (Max 3)
    if (currentCallAttempt > config.voice.maxCallsPerEscalation) {
      logger.warn('VOICE_ESCALATION_CALL_CAP_PER_ESCALATION_HIT', {
        escalationId,
        currentCallAttempt,
        cap: config.voice.maxCallsPerEscalation
      });
      await recordAuditEvent({
        agent: 'agent_2_escalation',
        action: 'VOICE_CALL_ESCALATION_CAP_REACHED',
        output: { escalationId, status: 'unreached' }
      });
      return { dispatched: false, reason: 'ESCALATION_CALL_CAP_REACHED', unreached: true, simulated: false };
    }

    // 2. Check Daily Call Cap (Max 10)
    if (this.dailyCallCount >= config.voice.maxCallsPerDay) {
      logger.warn('VOICE_ESCALATION_DAILY_CAP_HIT', {
        escalationId,
        dailyCallCount: this.dailyCallCount,
        cap: config.voice.maxCallsPerDay
      });
      return { dispatched: false, reason: 'DAILY_VOICE_CAP_REACHED', unreached: true, simulated: false };
    }

    // 3. Check Quiet Hours (Urgency=HIGH overrides quiet hours)
    const isQuiet = isQuietHoursInLagos();
    if (isQuiet && urgency !== 'high') {
      logger.info('VOICE_ESCALATION_SUPPRESSED_BY_QUIET_HOURS', {
        escalationId,
        urgency,
        timezone: config.operator.timezone
      });
      return { dispatched: false, reason: 'QUIET_HOURS_IN_LAGOS', simulated: false };
    }

    // 4. Check Phase Unlock Flag (Phase 0: Dormant)
    if (!config.spendUnlocks.voiceEnabled) {
      this.dailyCallCount++;
      logger.info('VOICE_ESCALATION_DORMANT_WOULD_HAVE_CALLED', {
        escalationId,
        targetPhone: config.operator.phone,
        urgency,
        attempt: currentCallAttempt,
        spokenSummary
      });

      await recordAuditEvent({
        agent: 'agent_2_escalation',
        action: 'VOICE_CALL_SIMULATED_DORMANT',
        output: {
          escalationId,
          targetPhone: config.operator.phone,
          spokenSummary,
          phase: config.spendUnlocks.phase
        }
      });

      return {
        dispatched: true,
        simulated: true,
        reason: 'VOICE_DORMANT_LOGGED_SUCCESSFULLY'
      };
    }

    // 5. Phase 1+ Live Voice Call Execution via Africa's Talking
    logger.info('VOICE_ESCALATION_LIVE_DISPATCH_TRIGGERED', {
      escalationId,
      targetPhone: config.operator.phone,
      provider: 'africastalking'
    });

    try {
      const provider = getAfricasTalkingProvider();
      const callResult = await provider.makeOutboundCall({
        to: config.operator.phone,
        spokenText: spokenSummary,
        escalationId
      });

      this.dailyCallCount++;
      return {
        dispatched: true,
        simulated: false,
        reason: 'LIVE_CALL_INITIATED',
        sessionId: callResult.sessionId
      };
    } catch (err) {
      logger.error('VOICE_ESCALATION_LIVE_CALL_FAILED', { error: err.message, escalationId });
      return {
        dispatched: false,
        simulated: false,
        reason: `LIVE_CALL_FAILED: ${err.message}`
      };
    }
  }
}

const voiceEscalationManager = new VoiceEscalationManager();

module.exports = {
  isQuietHoursInLagos,
  VoiceEscalationManager,
  voiceEscalationManager
};
