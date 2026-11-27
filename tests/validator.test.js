const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { validateOutboundText } = require('../src/security/validator');

describe('Banned-Word "AI" Validator & Impersonation Filter', () => {
  test('Rewrites standalone "AI" to "automated system"', () => {
    const input = 'Our AI handles your incoming hotel reservations 24/7.';
    const result = validateOutboundText(input, { isOperatorMessage: false });

    assert.equal(result.valid, true);
    assert.equal(result.rewritten, true);
    assert.match(result.sanitizedText, /automated system/i);
    assert.doesNotMatch(result.sanitizedText, /\bAI\b/);
  });

  test('Rewrites "artificial intelligence" to "intelligent system"', () => {
    const input = 'We deploy cutting-edge artificial intelligence for guest communication.';
    const result = validateOutboundText(input, { isOperatorMessage: false });

    assert.equal(result.valid, true);
    assert.equal(result.rewritten, true);
    assert.match(result.sanitizedText, /intelligent system/i);
    assert.doesNotMatch(result.sanitizedText, /artificial intelligence/i);
  });

  test('Rewrites "ChatGPT" and "LLM" to compliant terminology', () => {
    const input = 'Powered by ChatGPT and an LLM under the hood.';
    const result = validateOutboundText(input, { isOperatorMessage: false });

    assert.equal(result.valid, true);
    assert.match(result.sanitizedText, /automated assistant/i);
    assert.doesNotMatch(result.sanitizedText, /ChatGPT/i);
    assert.doesNotMatch(result.sanitizedText, /\bLLM\b/);
  });

  test('Exempts messages addressed directly to the operator (Victor)', () => {
    const input = 'Victor, the AI model hit a rate limit on Gemini Free Tier.';
    const result = validateOutboundText(input, { isOperatorMessage: true });

    assert.equal(result.valid, true);
    assert.equal(result.rewritten, false);
    assert.equal(result.sanitizedText, input);
  });

  test('Zero Tolerance: Blocks human impersonation claims immediately', () => {
    const inputs = [
      'Yes, I am a human agent working at the desk.',
      'I am a real person, not an automated system.',
      'You are speaking with a human, feel free to ask.'
    ];

    for (const text of inputs) {
      const result = validateOutboundText(text, { isOperatorMessage: false });
      assert.equal(result.valid, false, `Should have blocked: "${text}"`);
      assert.ok(result.violations.some(v => v.includes('HUMAN_IMPERSONATION_DETECTED')));
    }
  });

  test('Permits honest disclosure of automation', () => {
    const input = 'I\'m Alex, Antares\' automated assistant. Would you like me to hand you over to Victor?';
    const result = validateOutboundText(input, { isOperatorMessage: false });

    assert.equal(result.valid, true);
    assert.doesNotMatch(result.sanitizedText, /\bAI\b/);
  });
});
