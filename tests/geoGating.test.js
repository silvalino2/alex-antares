const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { checkGeoGating } = require('../src/security/geoGating');

describe('Per-Contact Geo-Gating Module', () => {
  test('Blocks EEA, UK, and Swiss contacts while on Free Tier (paidLlmEnabled = false)', () => {
    const restrictedCountries = ['GB', 'DE', 'FR', 'IT', 'CH', 'NL', 'ES', 'SE'];

    for (const country of restrictedCountries) {
      const result = checkGeoGating(country, { paidLlmEnabled: false });
      assert.equal(result.allowed, false, `Country ${country} should be blocked on free tier`);
      assert.equal(result.reason, 'GEO_GATED_FREE_TIER_RESTRICTION');
    }
  });

  test('Allows Tier-1 non-EEA countries on Free Tier (US, CA, AU)', () => {
    const allowedCountries = ['US', 'CA', 'AU', 'NG'];

    for (const country of allowedCountries) {
      const result = checkGeoGating(country, { paidLlmEnabled: false });
      assert.equal(result.allowed, true, `Country ${country} should be allowed on free tier`);
      assert.equal(result.reason, 'COUNTRY_ALLOWED_ON_FREE_TIER');
    }
  });

  test('Lifts all geographic restrictions when Paid LLM Tier is active (paidLlmEnabled = true)', () => {
    const testCountries = ['GB', 'DE', 'FR', 'US', 'CA', 'AU', 'CH'];

    for (const country of testCountries) {
      const result = checkGeoGating(country, { paidLlmEnabled: true });
      assert.equal(result.allowed, true, `Country ${country} should be permitted when paid tier active`);
      assert.equal(result.reason, 'PAID_LLM_TIER_ACTIVE_RESTRICTIONS_LIFTED');
    }
  });

  test('Flags contacts with unknown or unspecified country with warning', () => {
    const result = checkGeoGating(null, { paidLlmEnabled: false });
    assert.equal(result.allowed, true);
    assert.equal(result.requiresCountryVerification, true);
  });
});
