/**
 * Per-Contact Geo-Gating Module
 * Purpose: Enforce compliance with LLM Free-Tier terms and international privacy regimes (GDPR).
 * While on Free LLM tier (SPEND_UNLOCK_PAID_LLM_ENABLED = false), end users located in the
 * EEA, Switzerland, and UK are blocked from automated processing and routed to manual fallback.
 */

const { config } = require('../config');
const { logger } = require('../utils/logger');

/**
 * Checks whether automated processing is allowed for a contact in a specific country.
 *
 * @param {string} countryCode - ISO 3166-1 alpha-2 country code (e.g., 'GB', 'DE', 'US')
 * @param {Object} overrideOptions - Optional overrides for testing
 * @returns {Object} { allowed: boolean, reason: string, country: string }
 */
function checkGeoGating(countryCode, overrideOptions = {}) {
  const paidLlmActive = overrideOptions.paidLlmEnabled !== undefined
    ? overrideOptions.paidLlmEnabled
    : config.spendUnlocks.paidLlmEnabled;

  const geoGatedList = overrideOptions.geoGatedCountries || config.geoGating.geoGatedCountries;

  if (!countryCode || typeof countryCode !== 'string') {
    // If country is missing or unverified, flag for caution
    return {
      allowed: true,
      requiresCountryVerification: true,
      reason: 'COUNTRY_UNSPECIFIED_DEFAULT_PERMISSIVE_WITH_FLAG',
      country: 'UNKNOWN'
    };
  }

  const normalizedCountry = countryCode.trim().toUpperCase();

  // If Paid LLM tier is active, EEA/UK/CH restrictions are lifted under commercial privacy terms
  if (paidLlmActive) {
    return {
      allowed: true,
      reason: 'PAID_LLM_TIER_ACTIVE_RESTRICTIONS_LIFTED',
      country: normalizedCountry
    };
  }

  // On Free Tier: check if country is in geo-gated list
  const isRestricted = geoGatedList.includes(normalizedCountry);

  if (isRestricted) {
    logger.warn('GEO_GATING_BLOCKED_CONTACT', {
      country: normalizedCountry,
      reason: 'FREE_TIER_TERMS_RESTRICTION'
    });

    return {
      allowed: false,
      reason: 'GEO_GATED_FREE_TIER_RESTRICTION',
      country: normalizedCountry,
      message: `Automated processing for ${normalizedCountry} is disabled on the free tier to comply with privacy terms. Route to manual operator handling.`
    };
  }

  return {
    allowed: true,
    reason: 'COUNTRY_ALLOWED_ON_FREE_TIER',
    country: normalizedCountry
  };
}

module.exports = {
  checkGeoGating
};
