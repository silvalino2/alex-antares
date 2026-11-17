/**
 * Africa's Talking Voice XML Builder
 * Generates compliant, secure XML for TTS prompts and DTMF keypad collection.
 */

function escapeXml(unsafe) {
  if (!unsafe || typeof unsafe !== 'string') return '';
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

class VoiceXmlBuilder {
  /**
   * Generates interactive prompt XML collecting 1 digit via DTMF
   */
  static buildGetDigitsPrompt({ promptText, callbackUrl, numDigits = 1, timeout = 30, finishOnKey = '#' }) {
    const escapedText = escapeXml(promptText);
    const escapedUrl = escapeXml(callbackUrl);

    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<Response>\n` +
      `    <GetDigits numDigits="${numDigits}" timeout="${timeout}" finishOnKey="${finishOnKey}" callbackUrl="${escapedUrl}">\n` +
      `        <Say voice="woman" playBeep="true">${escapedText}</Say>\n` +
      `    </GetDigits>\n` +
      `    <Say voice="woman">We did not receive any input. Goodbye.</Say>\n` +
      `</Response>`
    );
  }

  /**
   * Generates a terminal announcement XML (e.g. after Victor presses a key)
   */
  static buildSayOnly(text) {
    const escapedText = escapeXml(text);
    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<Response>\n` +
      `    <Say voice="woman">${escapedText}</Say>\n` +
      `</Response>`
    );
  }

  /**
   * Generates empty response to hang up call
   */
  static buildHangup() {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Response></Response>`;
  }
}

module.exports = {
  VoiceXmlBuilder,
  escapeXml
};
