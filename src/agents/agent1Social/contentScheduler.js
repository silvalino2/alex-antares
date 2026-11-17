/**
 * Audience Timezone Adaptive Scheduler
 * Ground Rule: Operator timezone is Africa/Lagos.
 * Audience timezone and country are stored per contact/target audience,
 * and all posting and reply timing adapts to the audience's timezone.
 */

const { config } = require('../../config');
const { logger } = require('../../utils/logger');

// Standard Tier-1 Target Timezones
const TARGET_TIMEZONES = {
  US_EASTERN: 'America/New_York',
  US_PACIFIC: 'America/Los_Angeles',
  UK_LONDON: 'Europe/London',
  AU_SYDNEY: 'Australia/Sydney',
  EU_BERLIN: 'Europe/Berlin'
};

class ContentScheduler {
  /**
   * Computes the next optimal publishing window adjusted for the target audience timezone.
   * Default target: US Eastern (major hospitality business market).
   *
   * @param {string} [audienceTimezone='America/New_York']
   * @param {'morning'|'afternoon'} [windowPreference='morning']
   * @returns {{ targetUtcDate: Date, audienceLocalHour: number, audienceTimezone: string, operatorLagosTime: string }}
   */
  calculateOptimalPostTime(audienceTimezone = 'America/New_York', windowPreference = 'morning') {
    const targetHour = windowPreference === 'morning' ? 10 : 15; // 10:00 AM or 3:00 PM local
    const now = new Date();

    // Determine current hour in audience timezone
    const audienceTimeString = now.toLocaleTimeString('en-US', {
      timeZone: audienceTimezone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit'
    });

    const [curAudienceHour, curAudienceMin] = audienceTimeString.split(':').map(Number);

    // Calculate how many hours until the target hour
    let hoursDiff = targetHour - curAudienceHour;
    if (hoursDiff <= 0) {
      // Target time for today has passed; schedule for tomorrow
      hoursDiff += 24;
    }

    const scheduledDate = new Date(now.getTime() + (hoursDiff * 60 - curAudienceMin) * 60 * 1000);

    const operatorLagosTime = scheduledDate.toLocaleTimeString('en-US', {
      timeZone: config.operator.timezone || 'Africa/Lagos',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit'
    });

    return {
      targetUtcDate: scheduledDate,
      audienceLocalHour: targetHour,
      audienceTimezone,
      operatorLagosTime
    };
  }

  /**
   * Checks whether the current time in the contact's timezone is within reasonable hours (08:00 to 20:00).
   * Prevents automated messages or notifications from pinging contacts in the middle of the night.
   *
   * @param {string} [contactTimezone='America/New_York']
   * @param {Date} [checkDate=new Date()]
   * @returns {boolean}
   */
  isWithinAudienceWakingHours(contactTimezone = 'America/New_York', checkDate = new Date()) {
    try {
      const timeStr = checkDate.toLocaleTimeString('en-US', {
        timeZone: contactTimezone,
        hour12: false,
        hour: '2-digit'
      });
      const hour = parseInt(timeStr, 10);
      return hour >= 8 && hour < 20; // 8:00 AM to 8:00 PM
    } catch (err) {
      logger.warn('TIMEZONE_EVALUATION_ERROR_FALLBACK_PERMISSIVE', { contactTimezone, error: err.message });
      return true;
    }
  }
}

const contentScheduler = new ContentScheduler();

module.exports = {
  ContentScheduler,
  contentScheduler,
  TARGET_TIMEZONES
};
