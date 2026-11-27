/**
 * Constants for Alex Antares
 * Ground Rule: Never invent APIs, permissions, or rules.
 */

const AUTONOMY_LEVELS = {
  LEVEL_0_DRAFT: 0,      // Draft only; operator must approve
  LEVEL_1_AUTO_SEND: 1,  // Auto-send with audit logging
  LEVEL_2_ESCALATE: 2    // Do not reply; escalate immediately to Agent 2
};

const URGENCY_LEVELS = {
  LOW: 'low',       // Message only; included in daily digest
  MEDIUM: 'medium', // Message immediately; voice call if unacknowledged after timeout (default 60m)
  HIGH: 'high'      // Critical emergency; voice call after 10-15m with 1 retry
};

const ESCALATION_STATUS = {
  PENDING: 'pending',
  ACKNOWLEDGED: 'acknowledged',
  RESOLVED: 'resolved',
  UNREACHED: 'unreached'
};

const PLATFORMS = {
  FACEBOOK: 'facebook',
  INSTAGRAM: 'instagram',
  YOUTUBE: 'youtube',
  TIKTOK: 'tiktok',
  CONSOLE: 'console',
  SYSTEM: 'system'
};

const AGENT_NAMES = {
  AGENT_1_SOCIAL: 'agent_1_social',
  AGENT_2_ESCALATION: 'agent_2_escalation',
  OPERATOR_CONSOLE: 'operator_console',
  SYSTEM: 'system'
};

// Default EEA + UK + Switzerland country codes (ISO 3166-1 alpha-2)
// VERIFY: Confirm specific local territories and EU outermost regions if applicable.
const DEFAULT_EEA_UK_CH_COUNTRIES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'GB', 'CH', 'IS',
  'LI', 'NO'
];

const SPEND_REQUEST_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
  EXECUTED: 'executed',
  FAILED: 'failed'
};

const PAYMENT_METHODS = {
  VIRTUAL_CARD: 'virtual_card',
  VENDOR_BILLING_API: 'vendor_billing_api',
  MANUAL_LINK_FALLBACK: 'manual_link_fallback'
};

module.exports = {
  AUTONOMY_LEVELS,
  URGENCY_LEVELS,
  ESCALATION_STATUS,
  PLATFORMS,
  AGENT_NAMES,
  DEFAULT_EEA_UK_CH_COUNTRIES,
  SPEND_REQUEST_STATUS,
  PAYMENT_METHODS
};
