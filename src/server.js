/**
 * Express Server for Alex Antares
 * Hosts health checks, operator console endpoints, webhooks, and manual escalation triggers.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { config } = require('./config');
const { logger } = require('./utils/logger');
const { operatorHttpAuthMiddleware } = require('./security/auth');
const { escalationEngine } = require('./agents/agent2Escalation/escalationEngine');
const { operatorConsole } = require('./console/operatorConsole');
const { getSystemState } = require('./database/stateStore');
const { getRecentAuditLogs } = require('./database/auditLog');
const { telegramChannel } = require('./agents/agent2Escalation/channels/telegramChannel');
const { whatsappChannel } = require('./agents/agent2Escalation/channels/whatsappChannel');
const { africasTalkingProvider } = require('./voice/africasTalkingProvider');
const { VoiceXmlBuilder } = require('./voice/voiceXmlBuilder');
const { heartbeatMonitor } = require('./monitoring/heartbeat');
const { dailyDigest } = require('./audit/dailyDigest');
const { auditChecker } = require('./audit/auditChecker');
const { databaseBackupEngine } = require('./database/backup');
const { connectionsManager } = require('./console/connectionsManager');
const { renderDashboardHtml } = require('./console/dashboardHtml');
const { designStudio } = require('./agents/agent1Social/designStudio');
const { videoStudio } = require('./agents/agent1Social/videoStudio');

function createServer() {
  const app = express();

  // Parse JSON payloads (5mb to support 1080x1080 flyer PNG uploads from dashboard)
  app.use(express.json({ limit: '5mb' }));
  // Voice webhooks from Africa's Talking arrive as application/x-www-form-urlencoded
  app.use(express.urlencoded({ extended: true }));

  // Inbound request logging (scrubbed)
  app.use((req, res, next) => {
    logger.debug('HTTP_REQUEST_INBOUND', { method: req.method, path: req.path, ip: req.ip });
    next();
  });

  // ==========================================
  // PHYSICAL WEB DASHBOARD (OPERATOR UI)
  // ==========================================
  app.get('/', (req, res) => {
    res.redirect('/dashboard');
  });

  app.get('/dashboard', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderDashboardHtml());
  });

  // ==========================================
  // PUBLIC MEDIA HOSTING (FOR INSTAGRAM GRAPH API)
  // ==========================================
  app.get('/public/assets/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename || '');
    const fullPath = path.resolve(process.cwd(), 'assets', safeName);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).send('Asset not found');
    }
    if (safeName.endsWith('.png')) res.setHeader('Content-Type', 'image/png');
    if (safeName.endsWith('.svg')) res.setHeader('Content-Type', 'image/svg+xml');
    res.sendFile(fullPath);
  });

  app.get('/public/designs/:designId.svg', async (req, res) => {
    try {
      const doc = await designStudio.getDesignById(req.params.designId);
      if (!doc || !doc.svgContent) return res.status(404).send('Design not found');
      res.setHeader('Content-Type', 'image/svg+xml');
      res.send(doc.svgContent);
    } catch (err) {
      res.status(500).send(err.message);
    }
  });

  app.get('/public/media/:designId.png', async (req, res) => {
    try {
      const doc = await designStudio.getDesignById(req.params.designId);
      if (doc && doc.pngBase64) {
        const buf = Buffer.from(doc.pngBase64, 'base64');
        res.setHeader('Content-Type', 'image/png');
        return res.send(buf);
      }
      // Fallback to crisp default Antares 1080x1080 PNG so Instagram URL never 404s
      const fallbackPath = path.resolve(process.cwd(), 'assets', 'antares-post-default.png');
      if (fs.existsSync(fallbackPath)) {
        res.setHeader('Content-Type', 'image/png');
        return res.sendFile(fallbackPath);
      }
      res.status(404).send('Media not found');
    } catch (err) {
      res.status(500).send(err.message);
    }
  });

  // ==========================================
  // CONNECTIONS & DESIGN STUDIO API (AUTH REQUIRED)
  // ==========================================
  app.get('/api/designs', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const designs = await designStudio.listDesigns(20);
      res.json({ success: true, designs });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.post('/api/designs/:designId/png', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const result = await designStudio.attachPngToDesign(req.params.designId, req.body?.pngBase64);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });
  app.get('/api/connections', operatorHttpAuthMiddleware, (req, res) => {
    res.json({ success: true, connections: connectionsManager.getConnectionsStatus() });
  });

  app.post('/api/connections', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const result = await connectionsManager.updateConnections(req.body || {});
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.post('/api/connections/telegram-webhook', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const result = await connectionsManager.registerTelegramWebhook(req.body?.baseUrl);
      res.json(result);
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.post('/api/designs/create', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const topic = (req.body?.topic || '').trim() || '24/7 Hospitality Guest Care';
      const created = await designStudio.createDesignAndHandOff({
        eventName: topic,
        headline: topic,
        subheadline: 'Automated WhatsApp, SMS & Voice Guest Care by Antares',
        platform: req.body?.platform || 'facebook',
        notifyOperator: false
      });
      res.json({ success: true, ...created });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.get('/api/videos', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const videos = await videoStudio.listVideos(20);
      res.json({ success: true, videos });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.post('/api/videos/create', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const video = await videoStudio.createMotionVideo({
        topic: req.body?.topic,
        aspect: req.body?.aspect || '1:1',
        platform: req.body?.platform || 'instagram'
      });
      res.json({ success: true, video });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.post('/api/social/post', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const platform = (req.body?.platform || 'instagram').toLowerCase();
      const text = (req.body?.text || '').trim();
      const mediaUrl = (req.body?.mediaUrl || '').trim() || null;
      if (!text) {
        return res.status(400).json({ success: false, error: 'Post text is required' });
      }
      const { contentLibrary } = require('./memory/contentLibrary');
      const { publishingEngine } = require('./agents/agent1Social/publishingEngine');
      const draft = await contentLibrary.addDraft({
        platform,
        topic: 'Dashboard Direct Post',
        hook: text.substring(0, 60),
        bodyText: text,
        mediaUrl
      });
      await contentLibrary.approveDraft(draft.contentId, 'Victor (Dashboard)');
      const publishResult = await publishingEngine.publishNextApprovedPost(platform, draft.contentId);
      res.json({
        success: publishResult.published,
        draftId: draft.contentId,
        publishResult,
        reply: publishResult.published
          ? `Published to ${platform.toUpperCase()}! Post ID: ${publishResult.post?.postId}`
          : `Saved & approved draft ${draft.contentId}, but publishing returned: ${publishResult.reason}`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ==========================================
  // HEALTH & STATUS ENDPOINT (COMPREHENSIVE MONITORING)
  // ==========================================
  app.get('/health', async (req, res) => {
    try {
      const health = await heartbeatMonitor.getComprehensiveHealth();
      const statusCode = health.status === 'healthy' ? 200 : 200; // Return 200 so monitors don't fail during quiet hours unless server is truly dead
      res.status(statusCode).json(health);
    } catch (err) {
      res.status(500).json({ status: 'error', error: err.message });
    }
  });

  // ==========================================
  // ESCALATION ENDPOINTS (TESTABLE FOR VICTOR)
  // ==========================================

  // Manual Trigger Endpoint: POST /api/escalations
  app.post('/api/escalations', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const { title, summary, neededAction, options, urgency, contactId, metadata } = req.body;

      if (!title || !summary || !neededAction) {
        return res.status(400).json({
          error: 'BAD_REQUEST',
          message: 'title, summary, and neededAction are required'
        });
      }

      const escalation = await escalationEngine.createEscalation({
        title,
        summary,
        neededAction,
        options,
        urgency,
        contactId,
        sourceAgent: 'manual_operator_test',
        metadata
      });

      res.status(201).json({
        success: true,
        message: 'Escalation triggered successfully',
        escalation
      });
    } catch (err) {
      logger.error('API_CREATE_ESCALATION_FAILED', { error: err.message });
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  // List Pending: GET /api/escalations/pending
  app.get('/api/escalations/pending', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const pending = await escalationEngine.getPendingEscalations();
      res.json({ success: true, count: pending.length, pending });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  // Approve: POST /api/escalations/:id/approve
  app.post('/api/escalations/:id/approve', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const success = await escalationEngine.resolve(req.params.id, 'Approved via HTTP Console');
      if (success) {
        res.json({ success: true, message: `Escalation ${req.params.id} approved` });
      } else {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Escalation not found' });
      }
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  // Reject: POST /api/escalations/:id/reject
  app.post('/api/escalations/:id/reject', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const success = await escalationEngine.resolve(req.params.id, 'Rejected via HTTP Console');
      if (success) {
        res.json({ success: true, message: `Escalation ${req.params.id} rejected` });
      } else {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Escalation not found' });
      }
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  // ==========================================
  // OPERATOR CONSOLE HTTP API
  // ==========================================
  app.post('/api/console/command', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const { command } = req.body;
      if (!command) {
        return res.status(400).json({ error: 'BAD_REQUEST', message: 'command text required' });
      }

      const result = await operatorConsole.handleCommand({
        senderId: 'authenticated_http_operator',
        commandText: command,
        channel: 'http'
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  // ==========================================
  // TELEGRAM WEBHOOK (CONSOLE INBOUND)
  // ==========================================
  app.post('/webhooks/telegram', async (req, res) => {
    try {
      const update = req.body;
      const message = update.message;

      if (message && message.text) {
        const senderId = message.from?.id;
        const text = message.text;

        const response = await operatorConsole.handleCommand({
          senderId,
          commandText: text,
          channel: 'telegram'
        });

        // Send reply back to Telegram
        if (response.reply && senderId) {
          await telegramChannel.sendMessage({
            recipient: senderId,
            text: response.reply
          });
        }
      }

      // Always acknowledge Telegram with 200 OK
      res.status(200).json({ ok: true });
    } catch (err) {
      logger.error('TELEGRAM_WEBHOOK_ERROR', { error: err.message });
      res.status(200).json({ ok: false, error: err.message });
    }
  });

  // ==========================================
  // WHATSAPP CLOUD API WEBHOOK (CONSOLE INBOUND)
  // ==========================================
  app.get('/webhooks/whatsapp', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === config.whatsapp.verifyToken) {
      logger.info('WHATSAPP_WEBHOOK_VERIFIED');
      return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
  });

  app.post('/webhooks/whatsapp', async (req, res) => {
    try {
      const entry = req.body?.entry?.[0];
      const change = entry?.changes?.[0]?.value;
      const msg = change?.messages?.[0];

      if (msg && msg.type === 'text' && msg.text?.body) {
        const senderPhone = msg.from;
        const text = msg.text.body;

        const response = await operatorConsole.handleCommand({
          senderId: senderPhone,
          commandText: text,
          channel: 'whatsapp'
        });

        if (response.reply && senderPhone) {
          await whatsappChannel.sendMessage({
            recipient: senderPhone,
            text: response.reply
          });
        }
      }

      res.status(200).json({ ok: true });
    } catch (err) {
      logger.error('WHATSAPP_WEBHOOK_ERROR', { error: err.message });
      res.status(200).json({ ok: false, error: err.message });
    }
  });

  // ==========================================
  // AFRICA'S TALKING VOICE WEBHOOKS
  // ==========================================

  // Answer URL: Hit by Africa's Talking when operator answers the call
  app.post('/webhooks/voice/answer', (req, res) => {
    const { sessionId, isActive, callerNumber } = req.body;
    logger.info('VOICE_ANSWER_WEBHOOK_RECEIVED', { sessionId, isActive, callerNumber });

    if (isActive === '0') {
      res.set('Content-Type', 'text/xml');
      return res.send(VoiceXmlBuilder.buildHangup());
    }

    const dtmfCallbackUrl = `${config.appBaseUrl}/webhooks/voice/dtmf`;
    const sessionData = africasTalkingProvider.activeSessions.get(sessionId) || {};
    const spokenText = sessionData.spokenText || 'A high urgency escalation requires your attention.';

    const xml = africasTalkingProvider.buildCallAnswerResponse({
      spokenText,
      dtmfCallbackUrl
    });

    res.set('Content-Type', 'text/xml');
    res.send(xml);
  });

  // DTMF URL: Hit by Africa's Talking when operator presses a touch-tone key
  app.post('/webhooks/voice/dtmf', async (req, res) => {
    const { sessionId, dtmfDigits, isActive } = req.body;
    logger.info('VOICE_DTMF_WEBHOOK_RECEIVED', { sessionId, dtmfDigits, isActive });

    try {
      const result = await africasTalkingProvider.processDtmfInput({
        sessionId,
        dtmfDigits,
        isActive
      });

      res.set('Content-Type', 'text/xml');
      res.send(result.xmlResponse);
    } catch (err) {
      logger.error('VOICE_DTMF_PROCESSING_FAILED', { error: err.message, sessionId });
      res.set('Content-Type', 'text/xml');
      res.send(VoiceXmlBuilder.buildSayOnly('An error occurred. Please check Telegram. Goodbye.'));
    }
  });

  // Call Status Events URL: Completed, Busy, Failed, etc.
  app.post('/webhooks/voice/call-status', async (req, res) => {
    try {
      await africasTalkingProvider.handleCallStatusWebhook(req.body);
      res.status(200).json({ ok: true });
    } catch (err) {
      logger.error('VOICE_STATUS_WEBHOOK_ERROR', { error: err.message });
      res.status(200).json({ ok: false, error: err.message });
    }
  });

  // ==========================================
  // AUDIT LOG INSPECTION (READ-ONLY)
  // ==========================================
  app.get('/api/audit-logs', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const limit = parseInt(req.query.limit, 10) || 50;
      const logs = await getRecentAuditLogs(limit);
      res.json({ success: true, count: logs.length, logs });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  // ==========================================
  // OPERATIONAL SENTINEL, DIGEST & BACKUP ENDPOINTS
  // ==========================================
  app.post('/api/digest/trigger', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const result = await dailyDigest.dispatchDailyDigest();
      res.json({ success: true, result });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.post('/api/audit-check/run', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const lookbackMinutes = parseInt(req.body?.lookbackMinutes, 10) || 1440;
      const report = await auditChecker.runAuditCheck({ lookbackMinutes, raiseEscalations: true });
      res.json({ success: true, report });
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  app.post('/api/backup/run', operatorHttpAuthMiddleware, async (req, res) => {
    try {
      const label = req.body?.label || 'operator_api';
      const result = await databaseBackupEngine.createBackup(label);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
  });

  return app;
}

module.exports = {
  createServer
};
