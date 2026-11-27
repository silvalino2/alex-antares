/**
 * Daily Operations Digest Engine
 * Fires at 08:00 in Victor's timezone (Africa/Lagos) or on-demand via console.
 * Summarizes posts, drafts, interactions, leads, open escalations, LLM usage, spend, and audit health.
 */

const { getDatabase } = require('../database/connection');
const { config } = require('../config');
const { contactMemory } = require('../memory/contactMemory');
const { contentLibrary } = require('../memory/contentLibrary');
const { spendRequestManager } = require('../payments/spendRequestManager');
const { auditChecker } = require('./auditChecker');
const { telegramChannel } = require('../agents/agent2Escalation/channels/telegramChannel');
const { jobQueue } = require('../database/jobQueue');
const { recordAuditEvent } = require('../database/auditLog');
const { logger } = require('../utils/logger');

// Lazy-resolve escalationEngine to avoid circular dependency
function getEscalationEngine() {
  return require('../agents/agent2Escalation/escalationEngine').escalationEngine;
}

const AUDIT_COLLECTION = 'audit_log';
const JOBS_COLLECTION = 'scheduled_jobs';

class DailyDigest {
  constructor() {
    this._registerQueueHandler();
  }

  _registerQueueHandler() {
    jobQueue.registerHandler('DAILY_DIGEST_TRIGGER', async (payload) => {
      await this.dispatchDailyDigest(payload);
    });
  }

  /**
   * Calculates the next 08:00 AM timestamp in Africa/Lagos timezone (UTC+1)
   */
  calculateNext8AmLagos(fromDate = new Date()) {
    const now = new Date(fromDate);
    // Africa/Lagos is UTC+1 all year (no daylight saving time)
    // 08:00 Lagos = 07:00 UTC
    const targetUtc = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      7, 0, 0, 0
    ));

    // If 07:00 UTC has already passed today, advance to tomorrow
    if (targetUtc.getTime() <= now.getTime()) {
      targetUtc.setUTCDate(targetUtc.getUTCDate() + 1);
    }

    return targetUtc;
  }

  /**
   * Compiles the full operational dataset for the last 24 hours
   */
  async compileDigestReport(lookbackHours = 24) {
    const db = getDatabase();
    const cutoff = new Date(Date.now() - lookbackHours * 3600 * 1000).toISOString();

    // 1. Audit logs for published posts & handled interactions
    const auditCol = db.collection(AUDIT_COLLECTION);
    const recentAudit = await (await auditCol.find({ timestamp: { $gte: cutoff } })).toArray();

    const postsPublished = recentAudit.filter(a => a.action === 'CONTENT_PUBLISHED' || a.action === 'POST_PUBLISHED');
    const commentReplies = recentAudit.filter(a => a.action === 'COMMENT_REPLY_SENT');
    const dmReplies = recentAudit.filter(a => a.action === 'DM_REPLY_SENT');

    // 2. Content Library stock & drafts
    const stock = await contentLibrary.checkLowStockAndAlert();
    const contentCol = db.collection('content_library');
    const pendingDrafts = await (await contentCol.find({ status: 'pending_approval' })).toArray();

    // 3. Lead pipeline breakdown
    const leadsPipeline = await contactMemory.getPipelineSummary();

    // 4. Open Escalations
    const escalationEngine = getEscalationEngine();
    const pendingEscalations = await escalationEngine.getPendingEscalations();

    // 5. Spend & Financials
    const { dailySpend, monthlySpend } = await spendRequestManager.getDailyAndMonthlySpend();
    const pendingSpendRequests = await spendRequestManager.listPendingRequests();

    // 6. Audit Sentinel scan (without duplicate escalations)
    const auditReport = await auditChecker.runAuditCheck({
      lookbackMinutes: lookbackHours * 60,
      raiseEscalations: false
    });

    return {
      generatedAt: new Date().toISOString(),
      timezone: 'Africa/Lagos (UTC+1)',
      lookbackHours,
      postsPublishedCount: postsPublished.length,
      commentRepliesCount: commentReplies.length,
      dmRepliesCount: dmReplies.length,
      contentApprovedCount: stock.approvedCount,
      isContentLow: stock.lowStock,
      pendingDraftsCount: pendingDrafts.length,
      leadsPipeline,
      openEscalationsCount: pendingEscalations.length,
      openEscalations: pendingEscalations.map(e => ({ id: e._id, title: e.title, urgency: e.urgency })),
      spend: {
        dailySpend,
        monthlySpend,
        pendingRequestsCount: pendingSpendRequests.length
      },
      audit: {
        clean: auditReport.clean,
        criticalCount: auditReport.criticalCount,
        warningCount: auditReport.warningCount,
        issues: auditReport.issues
      }
    };
  }

  /**
   * Formats the digest report into a clean, readable Markdown message for Victor
   */
  formatDigestMessage(report) {
    let msg = `☀️ *Alex Antares — Daily Operational Digest*\n`;
    msg += `_Generated at 08:00 Africa/Lagos (${new Date(report.generatedAt).toISOString().substring(0, 10)})_\n\n`;

    // 1. Social & Publishing
    msg += `📢 *Social & Content:*\n`;
    msg += `• Posts Published (24h): *${report.postsPublishedCount}*\n`;
    msg += `• Pending Drafts for Review: *${report.pendingDraftsCount}*\n`;
    msg += `• Approved Inventory: *${report.contentApprovedCount}* posts ${report.isContentLow ? '⚠️ *(LOW STOCK < 3)*' : '✅'}\n\n`;

    // 2. Inbound Interactions & Leads
    msg += `💬 *Inbound & Lead Pipeline:*\n`;
    msg += `• Interactions Handled: *${report.commentRepliesCount}* comments, *${report.dmRepliesCount}* DMs\n`;
    msg += `• Total Pipeline Leads: *${report.leadsPipeline.total}*\n`;
    msg += `  - Inquiries: ${report.leadsPipeline.new_inquiry} | Qualified: ${report.leadsPipeline.qualified}\n`;
    msg += `  - Proposals Sent: ${report.leadsPipeline.proposal_sent} | Won: ${report.leadsPipeline.closed_won}\n`;
    msg += `  - Opted Out: ${report.leadsPipeline.opted_out}\n\n`;

    // 3. Escalations
    msg += `🚨 *Escalations & Alerts:*\n`;
    msg += `• Open Escalations: *${report.openEscalationsCount}*\n`;
    if (report.openEscalations.length > 0) {
      report.openEscalations.slice(0, 3).forEach(e => {
        msg += `  - [${e.urgency.toUpperCase()}] \`${e.id}\`: ${e.title}\n`;
      });
      if (report.openEscalations.length > 3) {
        msg += `  - _...and ${report.openEscalations.length - 3} more. Type /pending to view._\n`;
      }
    }
    msg += `\n`;

    // 4. Financials & Spend Caps
    msg += `💳 *Finances & Spend Unlocks:*\n`;
    msg += `• Active Phase: *Phase ${config.spendUnlocks.phase}* ($0 spend free tier)\n`;
    msg += `• Spent Today: *$${report.spend.dailySpend.toFixed(2)}* / Max $${config.payments.dailyCapUsd.toFixed(2)}\n`;
    msg += `• Spent This Month: *$${report.spend.monthlySpend.toFixed(2)}* / Max $${config.payments.monthlyCapUsd.toFixed(2)}\n`;
    msg += `• Pending Spend Requests: *${report.spend.pendingRequestsCount}*\n\n`;

    // 5. Compliance & Audit Sentinel
    msg += `🛡️ *Audit & Safety Sentinel:*\n`;
    if (report.audit.clean) {
      msg += `• Status: ✅ Clean — Zero policy, "AI"-word, or privacy violations.\n`;
    } else {
      msg += `• Status: ⚠️ *${report.audit.criticalCount} Critical, ${report.audit.warningCount} Warnings*\n`;
      report.audit.issues.slice(0, 2).forEach(iss => {
        msg += `  - [${iss.severity}] ${iss.type}: ${iss.description.substring(0, 60)}...\n`;
      });
    }

    msg += `\n_To manage system, send /status, /pending, or /caps._`;
    return msg;
  }

  /**
   * Compiles and dispatches the daily digest to Victor via Telegram
   */
  async dispatchDailyDigest(options = {}) {
    try {
      const report = await this.compileDigestReport(options.lookbackHours || 24);
      const formattedMessage = this.formatDigestMessage(report);

      const targetChatId = options.chatId || (config.operator.telegramAllowedIds[0] || null);

      if (targetChatId) {
        await telegramChannel.sendMessage({
          recipient: targetChatId,
          text: formattedMessage
        });
        logger.info('DAILY_DIGEST_DISPATCHED_TELEGRAM', { targetChatId });
      } else {
        logger.warn('DAILY_DIGEST_NO_TARGET_CHAT_CONFIGURED', {
          preview: formattedMessage.substring(0, 100)
        });
      }

      await recordAuditEvent({
        agent: 'agent_2_escalation',
        action: 'DAILY_DIGEST_DISPATCHED',
        platform: 'console',
        output: {
          postsPublishedCount: report.postsPublishedCount,
          leadsCount: report.leadsPipeline.total,
          openEscalationsCount: report.openEscalationsCount
        }
      });

      // Schedule next daily digest at 08:00 AM Lagos
      const nextRun = this.calculateNext8AmLagos();
      await jobQueue.enqueue('DAILY_DIGEST_TRIGGER', {}, { runAt: nextRun });
      logger.info('NEXT_DAILY_DIGEST_SCHEDULED', { runAt: nextRun.toISOString() });

      return {
        success: true,
        report,
        formattedMessage,
        nextRunAt: nextRun.toISOString()
      };
    } catch (err) {
      logger.error('DAILY_DIGEST_DISPATCH_FAILED', { error: err.message });
      throw err;
    }
  }
}

const dailyDigest = new DailyDigest();

module.exports = {
  dailyDigest,
  DailyDigest
};
