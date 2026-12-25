/**
 * Antares Kinetic Video Studio (Motion Graphics Agent)
 * Generates SaaS-style kinetic typography & logo reveal motion ads
 * using the Antares Obsidian (#060A12) & Electric Cyan (#00C2FF) identity.
 * Zero external dependencies — renders at 60fps in the Dashboard with 1-click WebM export.
 */

const { getDatabase } = require('../../database/connection');
const { contentLibrary } = require('../../memory/contentLibrary');
const { validateOutboundText } = require('../../security/validator');
const { recordAuditEvent } = require('../../database/auditLog');
const { logger } = require('../../utils/logger');

const VIDEOS_COLLECTION = 'generated_videos';

function getExecuteLlmTask() {
  return require('../../llm').executeLlmTask;
}

const DEFAULT_VIDEO_PRESETS = [
  {
    topic: '24/7 Hospitality Booking Recovery',
    beat1: 'MISSED CALLS COST BOOKINGS.',
    beat2: '24/7 AUTOMATED GUEST CARE.',
    pills: ['WhatsApp', 'SMS', 'Voice'],
    beat3: 'RECOVER EVERY DIRECT BOOKING.',
    caption: 'Missed calls at 2 AM cost boutique hotels direct bookings. Our automated guest care answers WhatsApp, SMS, and voice in under 60 seconds. DM Victor to see the demo.'
  },
  {
    topic: 'Stop Paying 20% OTA Commissions',
    beat1: 'WHY PAY 20% TO OTAS?',
    beat2: 'INSTANT DIRECT REPLIES.',
    pills: ['WhatsApp', 'SMS', '24/7'],
    beat3: 'KEEP MORE REVENUE IN-HOUSE.',
    caption: 'Guests who message your property want fast answers. Reply automatically in under 60 seconds and convert them into direct bookings.'
  },
  {
    topic: 'Free Your Front Desk Team',
    beat1: 'TIRED OF REPEATED FAQS?',
    beat2: 'UNDER 60-SECOND ANSWERS.',
    pills: ['Check-In', 'WiFi', 'Transfers'],
    beat3: 'FOCUS ON ON-SITE GUESTS.',
    caption: 'Let your front desk focus on hospitality while our automated system handles routine guest questions around the clock.'
  }
];

class VideoStudio {
  /**
   * Generates a 4-beat kinetic typography video spec (using Gemini when live, or presets)
   * and saves it to MongoDB + content_library so it appears on the Dashboard.
   */
  async createMotionVideo({ topic = '', aspect = '1:1', platform = 'instagram' } = {}) {
    const cleanTopic = (topic || '').trim() || '24/7 Hospitality Booking Recovery';

    let script = { ...DEFAULT_VIDEO_PRESETS[0], topic: cleanTopic };
    // Pick matching preset if topic is generic
    if (cleanTopic.toLowerCase().includes('ota')) script = { ...DEFAULT_VIDEO_PRESETS[1], topic: cleanTopic };
    if (cleanTopic.toLowerCase().includes('front') || cleanTopic.toLowerCase().includes('faq')) {
      script = { ...DEFAULT_VIDEO_PRESETS[2], topic: cleanTopic };
    }

    // Try live Gemini generation for custom beat copy
    try {
      const executeLlmTask = getExecuteLlmTask();
      const prompt = (
        `Write a 4-beat kinetic typography SaaS motion ad script for Antares Automation ` +
        `(24/7 automated WhatsApp, SMS, and voice guest communication for boutique hotels) on the topic: "${cleanTopic}". ` +
        `Return ONLY JSON with keys: "beat1" (max 5 words, ALL CAPS problem), "beat2" (max 5 words, ALL CAPS solution), ` +
        `"pills" (array of 3 short 1-word tags), "beat3" (max 5 words, ALL CAPS outcome), "caption" (1-2 sentence social caption). ` +
        `Never use the word "AI".`
      );
      const res = await executeLlmTask({ prompt, maxTokens: 300 });
      if (res?.text && !res.text.startsWith('[SIMULATED RESPONSE')) {
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (parsed.beat1 && parsed.beat2 && parsed.beat3) {
            script = {
              topic: cleanTopic,
              beat1: String(parsed.beat1).toUpperCase().slice(0, 48),
              beat2: String(parsed.beat2).toUpperCase().slice(0, 48),
              pills: Array.isArray(parsed.pills) ? parsed.pills.slice(0, 3).map(String) : ['WhatsApp', 'SMS', 'Voice'],
              beat3: String(parsed.beat3).toUpperCase().slice(0, 48),
              caption: String(parsed.caption || script.caption)
            };
          }
        }
      }
    } catch (err) {
      logger.warn('VIDEO_STUDIO_LLM_FALLBACK', { error: err.message });
    }

    // Enforce Ground Rule 3 ("AI" banned) across all text beats and caption
    script.beat1 = validateOutboundText(script.beat1, { isOperatorMessage: false }).sanitizedText.toUpperCase();
    script.beat2 = validateOutboundText(script.beat2, { isOperatorMessage: false }).sanitizedText.toUpperCase();
    script.beat3 = validateOutboundText(script.beat3, { isOperatorMessage: false }).sanitizedText.toUpperCase();
    script.caption = validateOutboundText(script.caption, { isOperatorMessage: false }).sanitizedText;

    const videoId = `vid_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const draft = await contentLibrary.addDraft({
      platform,
      topic: `Motion Video: ${cleanTopic}`,
      hook: script.beat1,
      bodyText: script.caption,
      callToAction: 'DM Victor for demo.'
    });

    try {
      const { designStudio } = require('./designStudio');
      await designStudio.attachPosterToDraft({
        contentId: draft.contentId,
        badge: 'ANTARES',
        headline: script.beat1,
        subheadline: `${script.beat2}  ${script.beat3}`
      });
    } catch (err) {
      logger.warn('VIDEO_POSTER_FAILED', { error: err.message });
    }

    const videoDoc = {
      videoId,
      topic: cleanTopic,
      aspect: aspect === '9:16' ? '9:16' : '1:1',
      platform,
      durationSeconds: 10,
      script,
      contentId: draft.contentId,
      brandPalette: {
        bg: '#060A12',
        accent: '#00C2FF',
        text: '#F1F7FF',
        muted: '#7DD3FC'
      },
      createdAt: new Date().toISOString()
    };

    try {
      const db = getDatabase();
      await db.collection(VIDEOS_COLLECTION).insertOne(videoDoc);
    } catch (err) {
      logger.warn('VIDEO_DB_SAVE_SKIPPED', { error: err.message });
    }

    await recordAuditEvent({
      agent: 'video_studio',
      action: 'MOTION_VIDEO_CREATED',
      platform,
      output: { videoId, topic: cleanTopic, contentId: draft.contentId }
    });

    logger.info('VIDEO_STUDIO_MOTION_AD_CREATED', { videoId, topic: cleanTopic });
    return videoDoc;
  }

  /**
   * Lists generated motion videos (newest first) for the Dashboard
   */
  async listVideos(limit = 20) {
    try {
      const db = getDatabase();
      const cursor = await db.collection(VIDEOS_COLLECTION).find({});
      const docs = await cursor.toArray();
      return (docs || [])
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, limit);
    } catch (err) {
      logger.warn('VIDEO_LIST_FAILED', { error: err.message });
      return [];
    }
  }
}

const videoStudio = new VideoStudio();

module.exports = {
  VideoStudio,
  videoStudio,
  DEFAULT_VIDEO_PRESETS
};
