/**
 * Antares Design Studio (Graphic Designer Agent)
 * Creates publication-grade SVG social media graphics for eventful days and operator requests,
 * pairs them with compliant copy, and hands them off to the Social Media Manager (contentLibrary / PublishingEngine).
 * Zero external dependencies — pure Node.js SVG generation + optional Gemini art direction.
 */

const fs = require('fs');
const path = require('path');
const { getDatabase } = require('../../database/connection');
const { config } = require('../../config');
const { contentLibrary } = require('../../memory/contentLibrary');
const { validateOutboundText } = require('../../security/validator');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');
const { svgToPngBase64 } = require('./rasterizer');

const DESIGNS_COLLECTION = 'generated_designs';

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
  antares_brand: {
    bgTop: '#060A12',
    bgBottom: '#0D1626',
    accent: '#00C2FF',
    secondary: '#0A2540',
    textMain: '#F1F7FF',
    textMuted: '#7DD3FC',
    gridColor: '#0E2238'
  },
  luxury_gold: {
    bgTop: '#060A12',
    bgBottom: '#101B2E',
    accent: '#00C2FF',
    secondary: '#0A2540',
    textMain: '#F1F7FF',
    textMuted: '#94A3B8',
    gridColor: '#0E2238'
  },
  emerald_editorial: {
    bgTop: '#060E12',
    bgBottom: '#0B242B',
    accent: '#00E5C3',
    secondary: '#0E3B43',
    textMain: '#F8FAFC',
    textMuted: '#7DD3FC',
    gridColor: '#0D2933'
  },
  royal_crimson: {
    bgTop: '#0B0814',
    bgBottom: '#1B112B',
    accent: '#00C2FF',
    secondary: '#2B1942',
    textMain: '#F8FAFC',
    textMuted: '#A5B4FC',
    gridColor: '#191430'
  },
  midnight_modern: {
    bgTop: '#060A12',
    bgBottom: '#121E33',
    accent: '#38BDF8',
    secondary: '#1E293B',
    textMain: '#F8FAFC',
    textMuted: '#94A3B8',
    gridColor: '#0F223A'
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
  renderSvgPoster({ badge, headline, subheadline, themeName = 'antares_brand', footerLabel = 'ANTARES' }) {
    const theme = THEMES[themeName] || THEMES.antares_brand;
    const headlineLines = wrapTextLines(headline, 22, 3);
    const subLines = wrapTextLines(subheadline, 40, 3);

    const headlineSvg = headlineLines
      .map((line, i) => `<text x="96" y="${380 + i * 82}" font-family="Arial, Helvetica, sans-serif" font-size="64" font-weight="700" fill="${theme.textMain}">${escapeXml(line)}</text>`)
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
    <linearGradient id="cyanLine" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${theme.accent}"/>
      <stop offset="100%" stop-color="${theme.accent}" stop-opacity="0.15"/>
    </linearGradient>
    <pattern id="techGrid" width="60" height="60" patternUnits="userSpaceOnUse">
      <path d="M 60 0 L 0 0 0 60" fill="none" stroke="${theme.gridColor || '#0E2238'}" stroke-width="1"/>
    </pattern>
    <filter id="cyanGlow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="4" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>

  <rect width="1080" height="1080" fill="url(#bgGrad)"/>
  <rect width="1080" height="1080" fill="url(#techGrid)" opacity="0.65"/>

  <!-- Editorial architectural framing -->
  <rect x="48" y="48" width="984" height="984" rx="24" fill="none" stroke="${theme.accent}" stroke-opacity="0.35" stroke-width="2"/>
  <circle cx="930" cy="180" r="220" fill="${theme.secondary}" fill-opacity="0.22"/>
  <circle cx="930" cy="180" r="140" fill="none" stroke="${theme.accent}" stroke-opacity="0.3" stroke-width="1.5"/>

  <!-- Event Badge -->
  <rect x="96" y="128" width="440" height="52" rx="26" fill="${theme.accent}" fill-opacity="0.14" stroke="${theme.accent}" stroke-width="1.5"/>
  <text x="124" y="162" font-family="Arial, Helvetica, sans-serif" font-size="22" font-weight="700" letter-spacing="2.5" fill="${theme.accent}">${escapeXml(badge.toUpperCase())}</text>

  <!-- Accent divider -->
  <rect x="96" y="250" width="160" height="5" rx="2.5" fill="url(#cyanLine)"/>

  <!-- Main Headline -->
  ${headlineSvg}

  <!-- Subheadline -->
  ${subSvg}

  <!-- Bottom Brand Bar with Antares Constellation 'A' Mark -->
  <line x1="96" y1="890" x2="984" y2="890" stroke="${theme.accent}" stroke-opacity="0.35" stroke-width="1.5"/>
  <g transform="translate(96, 922)" filter="url(#cyanGlow)">
    <line x1="20" y1="6" x2="4" y2="48" stroke="${theme.accent}" stroke-width="3.5" stroke-linecap="round"/>
    <line x1="20" y1="6" x2="36" y2="48" stroke="${theme.accent}" stroke-width="3.5" stroke-linecap="round"/>
    <circle cx="20" cy="6" r="4.5" fill="${theme.bgTop}" stroke="${theme.accent}" stroke-width="2.5"/>
    <circle cx="11" cy="29" r="3.5" fill="${theme.bgTop}" stroke="${theme.accent}" stroke-width="2"/>
    <circle cx="29" cy="29" r="3.5" fill="${theme.bgTop}" stroke="${theme.accent}" stroke-width="2"/>
    <circle cx="4" cy="48" r="3.5" fill="${theme.bgTop}" stroke="${theme.accent}" stroke-width="2"/>
    <circle cx="36" cy="48" r="3.5" fill="${theme.bgTop}" stroke="${theme.accent}" stroke-width="2"/>
  </g>
  <text x="148" y="962" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="700" letter-spacing="5" fill="${theme.textMain}">${escapeXml(footerLabel)}</text>
  <text x="984" y="960" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="18" letter-spacing="2" fill="${theme.textMuted}">AUTOMATION · INTELLIGENCE · GROWTH</text>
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
    themeName = 'antares_brand',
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

    const baseUrl = String(config.appBaseUrl || '').replace(/\/+$/, '');
    const publicSvgUrl = `${baseUrl}/public/designs/${designId}.svg`;
    const publicPngUrl = `${baseUrl}/public/media/${designId}.png`;
    const defaultFallbackPngUrl = `${baseUrl}/public/assets/antares-post-default.png`;
    const pngBase64 = await svgToPngBase64(svgContent);

    // Hand off to Social Media Manager's content_library
    const draft = await contentLibrary.addDraft({
      platform,
      topic: `Design: ${eventName || safeHeadline}`,
      hook: safeHeadline,
      bodyText: safeCaption,
      callToAction: 'DM Victor for system specs.',
      mediaAssetPath: filePath,
      mediaUrl: pngBase64 ? publicPngUrl : defaultFallbackPngUrl,
      designId
    });

    // Persist design in MongoDB so flyers survive Railway restarts and appear on the Dashboard
    const designDoc = {
      designId,
      eventName: eventName || safeHeadline,
      headline: safeHeadline,
      subheadline: safeSub,
      caption: safeCaption,
      platform,
      svgContent,
      pngBase64,
      publicSvgUrl,
      publicPngUrl,
      contentId: draft.contentId,
      createdAt: new Date().toISOString()
    };

    try {
      const db = getDatabase();
      await db.collection(DESIGNS_COLLECTION).insertOne(designDoc);
    } catch (err) {
      logger.warn('DESIGN_DB_PERSIST_SKIPPED', { error: err.message });
    }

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
      publicSvgUrl,
      publicPngUrl,
      draft
    };
  }

  /**
   * Lists persisted flyers newest-first for the Dashboard
   */
  async listDesigns(limit = 20) {
    try {
      const db = getDatabase();
      const cursor = await db.collection(DESIGNS_COLLECTION).find({});
      const docs = await cursor.toArray();
      return (docs || [])
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, limit)
        .map(d => ({
          designId: d.designId,
          eventName: d.eventName,
          headline: d.headline,
          caption: d.caption,
          platform: d.platform,
          svgContent: d.svgContent,
          hasPng: Boolean(d.pngBase64),
          publicSvgUrl: d.publicSvgUrl,
          publicPngUrl: d.publicPngUrl,
          contentId: d.contentId,
          createdAt: d.createdAt
        }));
    } catch (err) {
      logger.warn('DESIGN_LIST_FAILED', { error: err.message });
      return [];
    }
  }

  async getDesignById(designId) {
    const db = getDatabase();
    return await db.collection(DESIGNS_COLLECTION).findOne({ designId });
  }

  async attachPngToDesign(designId, pngBase64) {
    const cleanB64 = String(pngBase64 || '').replace(/^data:image\/png;base64,/, '');
    if (!cleanB64) throw new Error('Invalid PNG data');
    const db = getDatabase();
    await db.collection(DESIGNS_COLLECTION).updateOne(
      { designId },
      { $set: { pngBase64: cleanB64, updatedAt: new Date().toISOString() } }
    );
    const baseUrl = String(config.appBaseUrl || '').replace(/\/+$/, '');
    const publicPngUrl = `${baseUrl}/public/media/${designId}.png`;
    await db.collection('content_library').updateOne({ designId }, { $set: { mediaUrl: publicPngUrl } });
    return { designId, publicPngUrl };
  }

  /**
   * Renders a branded poster for an EXISTING draft (used for motion-video posts) and attaches it.
   */
  async attachPosterToDraft({ contentId, badge, headline, subheadline, themeName = 'antares_brand' }) {
    const svg = this.renderSvgPoster({ badge, headline, subheadline, themeName });
    const pngBase64 = await svgToPngBase64(svg);
    if (!pngBase64) return null;
    const designId = `design_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const baseUrl = String(config.appBaseUrl || '').replace(/\/+$/, '');
    const publicPngUrl = `${baseUrl}/public/media/${designId}.png`;
    await getDatabase().collection(DESIGNS_COLLECTION).insertOne({
      designId, eventName: badge, headline, subheadline, caption: '', platform: 'instagram',
      svgContent: svg, pngBase64, publicSvgUrl: null, publicPngUrl, contentId, createdAt: new Date().toISOString()
    });
    await getDatabase().collection('content_library').updateOne({ contentId }, { $set: { mediaUrl: publicPngUrl, designId } });
    return publicPngUrl;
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
