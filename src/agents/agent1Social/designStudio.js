/**
 * Antares Design Studio (Graphic Designer Agent)
 * Creates publication-grade SVG social media graphics for eventful days and operator requests,
 * pairs them with compliant copy, and hands them off to the Social Media Manager (contentLibrary / PublishingEngine).
 * Zero external dependencies — pure Node.js SVG generation + optional Gemini art direction.
 */

const fs = require('fs');
const path = require('path');
const { contentLibrary } = require('../../memory/contentLibrary');
const { validateOutboundText } = require('../../security/validator');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');

function getEscalationEngine() {
  return require('../agent2Escalation/escalationEngine').escalationEngine;
}

function getExecuteLlmTask() {
  return require('../../llm').executeLlmTask;
}

const EVENTFUL_DAYS_CALENDAR = [
  {
    mmdd: '01-01',
    name: "New Year's Day",
    theme: 'luxury_gold',
    headline: 'New Year. Zero Missed Bookings.',
    subheadline: 'Start the year with 24/7 automated guest communication for your property.',
    caption: 'Wishing hoteliers and hospitality leaders a prosperous New Year! Make this the year your front desk never misses an international inquiry at 2 AM.'
  },
  {
    mmdd: '02-14',
    name: "Valentine's Day",
    theme: 'royal_crimson',
    headline: 'Guests Book With Emotion. Reply Instantly.',
    subheadline: 'Turn romantic getaway inquiries into confirmed direct reservations in under 60 seconds.',
    caption: 'Peak seasonal bookings demand instant guest responses. Ensure every Valentine stay inquiry is answered in seconds on WhatsApp and voice.'
  },
  {
    mmdd: '03-08',
    name: "International Women's Day",
    theme: 'emerald_editorial',
    headline: 'Celebrating Women Leading Global Hospitality',
    subheadline: 'Empowering hospitality teams with intelligent guest communication systems.',
    caption: 'Honoring the women leading boutique hotels, resorts, and guest experiences worldwide.'
  },
  {
    mmdd: '04-22',
    name: 'Earth Day',
    theme: 'emerald_editorial',
    headline: 'Sustainable Hospitality Starts With Smart Operations',
    subheadline: 'Paperless digital check-ins and instant WhatsApp guest concierge.',
    caption: 'Happy Earth Day! Modern eco-resorts reduce waste and elevate guest care through streamlined digital communication.'
  },
  {
    mmdd: '04-29',
    name: 'World Hospitality Day',
    theme: 'luxury_gold',
    headline: 'World Hospitality Day',
    subheadline: 'Great hospitality means being there for every guest, at every hour.',
    caption: 'Happy World Hospitality Day! Free your front-desk team from repetitive FAQ calls so they can deliver unforgettable on-property service.'
  },
  {
    mmdd: '09-27',
    name: 'World Tourism Day',
    theme: 'luxury_gold',
    headline: 'World Tourism Day',
    subheadline: 'Welcoming international travelers across every time zone, 24/7.',
    caption: 'Happy World Tourism Day! When travelers message from across the globe, your property should reply in under 60 seconds.'
  },
  {
    mmdd: '11-27',
    name: 'Black Friday Travel Week',
    theme: 'midnight_modern',
    headline: 'High Traffic? Never Miss a Direct Booking.',
    subheadline: 'Capture every holiday deal inquiry without paying 20% OTA commissions.',
    caption: 'Seasonal travel spikes bring surges of guest questions. Handle 100% of WhatsApp, SMS, and voice inquiries automatically.'
  },
  {
    mmdd: '12-25',
    name: 'Christmas & Festive Season',
    theme: 'royal_crimson',
    headline: 'Season Greetings from Antares',
    subheadline: 'Seamless 24/7 guest care throughout the busiest holiday season.',
    caption: 'Warmest holiday wishes to hospitality teams everywhere! Keep your festive bookings flowing even when your front desk is at full capacity.'
  }
];

const THEMES = {
  luxury_gold: {
    bgTop: '#0B132B',
    bgBottom: '#1C2541',
    accent: '#D4AF37',
    secondary: '#3A506B',
    textMain: '#F8F9FA',
    textMuted: '#CBD5E1'
  },
  emerald_editorial: {
    bgTop: '#062C24',
    bgBottom: '#0F4C3A',
    accent: '#34D399',
    secondary: '#1B6B52',
    textMain: '#F8FAFC',
    textMuted: '#A7F3D0'
  },
  royal_crimson: {
    bgTop: '#2B0914',
    bgBottom: '#4A0E20',
    accent: '#F59E0B',
    secondary: '#7F1D1D',
    textMain: '#FFFBEB',
    textMuted: '#FDE68A'
  },
  midnight_modern: {
    bgTop: '#090D16',
    bgBottom: '#1E293B',
    accent: '#38BDF8',
    secondary: '#334155',
    textMain: '#F8FAFC',
    textMuted: '#94A3B8'
  }
};

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapTextLines(text, maxCharsPerLine = 26, maxLines = 3) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';

  for (const word of words) {
    if ((current + ' ' + word).trim().length <= maxCharsPerLine) {
      current = (current + ' ' + word).trim();
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

class DesignStudio {
  constructor(options = {}) {
    this.outputDir = options.outputDir || path.resolve(process.cwd(), 'generated_designs');
  }

  _ensureOutputDir() {
    if (!fs.existsSync(this.outputDir)) {
      fs.mkdirSync(this.outputDir, { recursive: true });
    }
  }

  /**
   * Checks if a given date matches an eventful day in the calendar
   */
  getEventForDate(date = new Date()) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const mmdd = `${month}-${day}`;
    return EVENTFUL_DAYS_CALENDAR.find(e => e.mmdd === mmdd) || null;
  }

  /**
   * Builds a high-craft 1080x1080 SVG graphic for social media
   */
  renderSvgPoster({ badge, headline, subheadline, themeName = 'luxury_gold', footerLabel = 'ANTARES • HOSPITALITY SYSTEMS' }) {
    const theme = THEMES[themeName] || THEMES.luxury_gold;
    const headlineLines = wrapTextLines(headline, 22, 3);
    const subLines = wrapTextLines(subheadline, 40, 3);

    const headlineSvg = headlineLines
      .map((line, i) => `<text x="96" y="${380 + i * 82}" font-family="Georgia, 'Times New Roman', serif" font-size="66" font-weight="700" fill="${theme.textMain}">${escapeXml(line)}</text>`)
      .join('\n  ');

    const subStartY = 380 + headlineLines.length * 82 + 36;
    const subSvg = subLines
      .map((line, i) => `<text x="96" y="${subStartY + i * 42}" font-family="Arial, Helvetica, sans-serif" font-size="30" fill="${theme.textMuted}">${escapeXml(line)}</text>`)
      .join('\n  ');

    return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${theme.bgTop}"/>
      <stop offset="100%" stop-color="${theme.bgBottom}"/>
    </linearGradient>
    <linearGradient id="goldLine" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${theme.accent}"/>
      <stop offset="100%" stop-color="${theme.accent}" stop-opacity="0.15"/>
    </linearGradient>
  </defs>

  <rect width="1080" height="1080" fill="url(#bgGrad)"/>

  <!-- Editorial architectural framing -->
  <rect x="48" y="48" width="984" height="984" rx="24" fill="none" stroke="${theme.accent}" stroke-opacity="0.35" stroke-width="2"/>
  <circle cx="930" cy="180" r="220" fill="${theme.secondary}" fill-opacity="0.22"/>
  <circle cx="930" cy="180" r="140" fill="none" stroke="${theme.accent}" stroke-opacity="0.25" stroke-width="1.5"/>

  <!-- Event Badge -->
  <rect x="96" y="128" width="420" height="52" rx="26" fill="${theme.accent}" fill-opacity="0.18" stroke="${theme.accent}" stroke-width="1.5"/>
  <text x="124" y="162" font-family="Arial, Helvetica, sans-serif" font-size="22" font-weight="700" letter-spacing="2.5" fill="${theme.accent}">${escapeXml(badge.toUpperCase())}</text>

  <!-- Accent divider -->
  <rect x="96" y="250" width="160" height="5" rx="2.5" fill="url(#goldLine)"/>

  <!-- Main Headline -->
  ${headlineSvg}

  <!-- Subheadline -->
  ${subSvg}

  <!-- Bottom Brand Bar -->
  <line x1="96" y1="900" x2="984" y2="900" stroke="${theme.accent}" stroke-opacity="0.3" stroke-width="1.5"/>
  <text x="96" y="958" font-family="Arial, Helvetica, sans-serif" font-size="22" font-weight="700" letter-spacing="3" fill="${theme.accent}">${escapeXml(footerLabel)}</text>
  <text x="984" y="958" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="20" fill="${theme.textMuted}">24/7 GUEST COMMUNICATION</text>
</svg>`;
  }

  /**
   * Creates a design asset and hands off a complete post draft to the Social Media Manager
   */
  async createDesignAndHandOff({
    eventName,
    headline,
    subheadline,
    caption,
    themeName = 'luxury_gold',
    platform = 'facebook',
    notifyOperator = true
  }) {
    // Validate all outbound copy against Ground Rule 3 ("AI" banned) & Rule 4
    const safeHeadline = validateOutboundText(headline || eventName, { isOperatorMessage: false }).sanitizedText;
    const safeSub = validateOutboundText(subheadline || 'Automated 24/7 hospitality guest communication.', { isOperatorMessage: false }).sanitizedText;
    const safeCaption = validateOutboundText(
      caption || `${safeHeadline}\n\n${safeSub}\n\nDM Victor to see our interactive WhatsApp demo.`,
      { isOperatorMessage: false }
    ).sanitizedText;

    const designId = `design_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const svgContent = this.renderSvgPoster({
      badge: eventName || 'Antares Editorial',
      headline: safeHeadline,
      subheadline: safeSub,
      themeName
    });

    this._ensureOutputDir();
    const filePath = path.join(this.outputDir, `${designId}.svg`);
    fs.writeFileSync(filePath, svgContent, 'utf8');

    // Hand off to Social Media Manager's content_library
    const draft = await contentLibrary.addDraft({
      platform,
      topic: `Design: ${eventName || safeHeadline}`,
      hook: safeHeadline,
      bodyText: safeCaption,
      callToAction: 'DM Victor for system specs.',
      mediaAssetPath: filePath,
      designId
    });

    await recordAuditEvent({
      agent: 'design_studio',
      action: 'DESIGN_CREATED_AND_HANDED_OFF',
      platform,
      output: { designId, filePath, contentId: draft.contentId }
    });

    logger.info('DESIGN_STUDIO_ASSET_CREATED', { designId, filePath, contentId: draft.contentId });

    if (notifyOperator) {
      const escalationEngine = getEscalationEngine();
      if (escalationEngine) {
        await escalationEngine.createEscalation({
          title: `New Design Ready: ${eventName || safeHeadline}`,
          summary: `Designer created graphic (${designId}.svg) and handed it to the Social Media Manager for ${platform.toUpperCase()}.\nCaption preview: "${safeCaption.substring(0, 120)}..."`,
          neededAction: 'Approve in /pending so the Social Media Manager can publish it.',
          options: ['Approve and queue for publishing', 'Edit caption', 'Reject design'],
          urgency: 'medium',
          sourceAgent: 'design_studio',
          metadata: { designId, filePath, contentId: draft.contentId }
        });
      }
    }

    return {
      designId,
      filePath,
      svgContent,
      draft
    };
  }

  /**
   * Daily check: if today is an eventful day, automatically design + hand off to Social Media Manager
   */
  async runEventfulDayCheck({ date = new Date(), platform = 'facebook' } = {}) {
    const event = this.getEventForDate(date);
    if (!event) {
      logger.info('NO_EVENTFUL_DAY_TODAY', { date: date.toISOString().substring(0, 10) });
      return { isEventfulDay: false };
    }

    let headline = event.headline;
    let subheadline = event.subheadline;
    let caption = event.caption;

    // Enhance copy with Gemini if live API key is available
    try {
      const executeLlmTask = getExecuteLlmTask();
      const res = await executeLlmTask({
        prompt: `Write a crisp 1-sentence social post caption for "${event.name}" for Antares (automated WhatsApp, SMS, and voice communication systems for boutique hotels). Never use the word "AI".`,
        maxTokens: 120
      });
      if (res?.text && !res.text.startsWith('[SIMULATED RESPONSE')) {
        const checked = validateOutboundText(res.text.trim(), { isOperatorMessage: false });
        if (checked.valid && checked.sanitizedText) {
          caption = checked.sanitizedText;
        }
      }
    } catch (err) {
      logger.warn('DESIGN_STUDIO_LLM_FALLBACK', { error: err.message });
    }

    const created = await this.createDesignAndHandOff({
      eventName: event.name,
      headline,
      subheadline,
      caption,
      themeName: event.theme,
      platform,
      notifyOperator: true
    });

    return {
      isEventfulDay: true,
      eventName: event.name,
      ...created
    };
  }
}

const designStudio = new DesignStudio();

module.exports = {
  DesignStudio,
  designStudio,
  EVENTFUL_DAYS_CALENDAR
};
