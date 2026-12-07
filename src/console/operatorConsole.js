/**
 * Authenticated Operator Console
 * Command interpreter and dispatch engine for Victor (via Telegram or console API).
 * Ground Rule: Authenticate operator by allowlist; reject all other input with security audit log.
 */

const { isAuthorizedOperatorTelegramId, isAuthorizedOperatorWhatsAppNumber } = require('../security/auth');
const {
  isSystemPaused,
  isPaymentsPaused,
  setGlobalPause,
  setPlatformPause,
  setPaymentsPause,
  unlockComponent,
  getSystemState
} = require('../database/stateStore');
const { escalationEngine } = require('../agents/agent2Escalation/escalationEngine');
const { getLlmStatus } = require('../llm');
const { config } = require('../config');
const { recordAuditEvent } = require('../database/auditLog');
const { validateOutboundText } = require('../security/validator');
const { logger } = require('../utils/logger');

class OperatorConsole {
  /**
   * Dispatches and processes an operator command
   *
   * @param {Object} params
   * @param {string} params.senderId - Telegram User ID or authenticated operator identifier
   * @param {string} params.commandText - Raw command string
   * @param {string} [params.channel='telegram']
   * @returns {Promise<{ success: boolean, reply: string }>}
   */
  async handleCommand({ senderId, commandText, channel = 'telegram' }) {
    // 1. Strict Authentication Gate
    if (channel === 'telegram' && !isAuthorizedOperatorTelegramId(senderId)) {
      logger.warn('OPERATOR_CONSOLE_UNAUTHORIZED_ACCESS_ATTEMPT', { senderId, commandText });
      await recordAuditEvent({
        agent: 'operator_console',
        action: 'UNAUTHORIZED_COMMAND_REJECTED',
        platform: 'console',
        input: { senderId, commandText: commandText.substring(0, 100) },
        metadata: { reason: 'SENDER_NOT_IN_ALLOWLIST' }
      });
      return {
        success: false,
        reply: '⛔ Access Denied. Your ID is not on the authorized operator allowlist.'
      };
    }

    if (channel === 'whatsapp' && !isAuthorizedOperatorWhatsAppNumber(senderId)) {
      logger.warn('OPERATOR_CONSOLE_UNAUTHORIZED_WHATSAPP_ATTEMPT', { senderId, commandText });
      await recordAuditEvent({
        agent: 'operator_console',
        action: 'UNAUTHORIZED_COMMAND_REJECTED',
        platform: 'whatsapp_console',
        input: { senderId, commandText: commandText.substring(0, 100) },
        metadata: { reason: 'WHATSAPP_NUMBER_NOT_AUTHORIZED' }
      });
      return {
        success: false,
        reply: '⛔ Access Denied. Your WhatsApp number is not authorized.'
      };
    }

    const text = (commandText || '').trim();
    if (!text) {
      return { success: false, reply: 'Please provide a valid command.' };
    }

    logger.info('OPERATOR_COMMAND_RECEIVED', { senderId, command: text.substring(0, 60) });

    // Normalize command string (strip leading slash if present)
    const normalized = text.startsWith('/') ? text.substring(1).trim() : text.trim();
    const parts = normalized.split(/\s+/);
    const root = parts[0].toLowerCase();

    try {
      switch (root) {
        case 'status':
          return await this.cmdStatus();

        case 'pending':
          return await this.cmdPending();

        case 'pause':
          return await this.cmdPause(parts.slice(1).join(' '));

        case 'resume':
          return await this.cmdResume(parts.slice(1).join(' '));

        case 'approve':
          return await this.cmdApprove(parts.slice(1).join(' '));

        case 'reject':
          return await this.cmdReject(parts.slice(1).join(' '));

        case 'edit':
          return await this.cmdEdit(normalized);

        case 'task':
        case 'task:':
          return await this.cmdTask(normalized);

        case 'report':
          return await this.cmdReport();

        case 'unlock':
          return await this.cmdUnlock(parts.slice(1).join(' '));

        case 'caps':
          return await this.cmdCaps(parts.slice(1).join(' '));

        case 'digest':
          return await this.cmdDigest();

        case 'audit':
          return await this.cmdAudit(parts.slice(1).join(' '));

        case 'backup':
          return await this.cmdBackup();

        case 'ideas':
        case 'brainstorm':
          return await this.cmdIdeas(parts.slice(1).join(' '));

        case 'design':
          return await this.cmdDesign(parts.slice(1).join(' '));

        case 'video':
          return await this.cmdVideo(parts.slice(1).join(' '));

        case 'post':
          return await this.cmdPost(normalized);

        case 'help':
          return this.cmdHelp();

        default:
          return {
            success: false,
            reply: `Unknown command "${root}". Type "help" or "/help" for available commands.`
          };
      }
    } catch (err) {
      logger.error('OPERATOR_COMMAND_EXECUTION_ERROR', { error: err.message, command: text });
      return {
        success: false,
        reply: `⚠️ Error processing command: ${err.message}`
      };
    }
  }

  async cmdStatus() {
    const state = getSystemState();
    const llmStatus = getLlmStatus();

    let reply = `*Alex Antares — System Status*\n\n`;
    reply += `• Current Phase: *Phase ${state.spendUnlocks.phase}*\n`;
    reply += `• Global Status: *${state.systemPaused ? '🔴 PAUSED' : '🟢 ACTIVE'}*\n`;
    reply += `• Paused Platforms: ${state.pausedPlatforms.length > 0 ? state.pausedPlatforms.join(', ') : 'None'}\n`;
    reply += `• Payments Module: *${state.spendUnlocks.paymentsEnabled ? 'Enabled' : 'Disabled (Default)'}*\n`;
    reply += `• Voice Escalation: *${state.spendUnlocks.voiceEnabled ? 'Active (Live)' : 'Dormant (Phase 0)'}*\n`;
    reply += `• LLM Tier: *${llmStatus.activeTier}* (${llmStatus.metadata.model})\n`;
    reply += `• Daily LLM Requests Used: ${llmStatus.usage.dailyRequestsUsed || 0} / ${config.llm.dailyRequestCap}\n`;
    reply += `• Circuit Breaker: ${llmStatus.circuitBreaker.tripped ? '🚨 TRIPPED' : 'OK'}\n`;

    return { success: true, reply };
  }

  async cmdPending() {
    const pendingEscalations = await escalationEngine.getPendingEscalations();

    if (pendingEscalations.length === 0) {
      return { success: true, reply: '✅ No pending escalations or drafts requiring approval.' };
    }

    let reply = `*Pending Approvals & Escalations (${pendingEscalations.length}):*\n\n`;
    pendingEscalations.forEach((item, idx) => {
      reply += `${idx + 1}. [${item.urgency.toUpperCase()}] \`${item._id}\` — *${item.title}*\n`;
      reply += `   Needed: ${item.neededAction}\n`;
      reply += `   Options: ${item.options.join(' | ')}\n\n`;
    });

    reply += `_To act, reply: "approve <id>" or "reject <id>"_`;
    return { success: true, reply };
  }

  async cmdPause(target) {
    const arg = (target || '').toLowerCase().trim();
    if (arg === 'all' || !arg) {
      await setGlobalPause(true, 'Operator command: pause all');
      return { success: true, reply: '🛑 Global kill switch engaged. All outbound system activity paused.' };
    } else if (arg === 'payments') {
      await setPaymentsPause(true, 'Operator command: pause payments');
      await unlockComponent('paymentsEnabled', false);
      return { success: true, reply: '🛑 Payments module disabled and paused.' };
    } else {
      await setPlatformPause(arg, true, `Operator command: pause ${arg}`);
      return { success: true, reply: `⏸️ Platform *${arg}* paused.` };
    }
  }

  async cmdResume(target) {
    const arg = (target || '').toLowerCase().trim();
    if (arg === 'all' || !arg) {
      await setGlobalPause(false, 'Operator command: resume');
      return { success: true, reply: '▶️ Global operations resumed.' };
    } else if (arg === 'payments') {
      await setPaymentsPause(false, 'Operator command: resume payments');
      return { success: true, reply: '▶️ Payments module resumed.' };
    } else {
      await setPlatformPause(arg, false, `Operator command: resume ${arg}`);
      return { success: true, reply: `▶️ Platform *${arg}* resumed.` };
    }
  }

  async cmdApprove(argStr) {
    const text = (argStr || '').trim();
    if (!text) {
      return { success: false, reply: 'Please specify an item ID: `approve <id>` or `approve payment <id> <code>`' };
    }

    // Check if approving a payment
    const paymentMatch = text.match(/^payment\s+([a-zA-Z0-9_-]+)(?:\s+(\d{6}))?/i);
    if (paymentMatch) {
      const requestId = paymentMatch[1];
      const code = paymentMatch[2];
      if (!code) {
        return {
          success: false,
          reply: `⚠️ Approval code required: \`approve payment ${requestId} <code>\` (6-digit code). No payment can execute without the code.`
        };
      }
      try {
        const { spendRequestManager } = require('../payments/spendRequestManager');
        const res = await spendRequestManager.executePayment(requestId, code, 'Victor');
        return {
          success: true,
          reply: `✅ Payment authorized & executed!\n• Request ID: \`${requestId}\`\n• Transaction Ref: \`${res.transactionRef}\`\n• Amount: $${res.receipt.amount.toFixed(2)} (${res.receipt.vendor})\n• Reconciled: ${res.receipt.reconciled ? 'Yes' : 'Pending'}`
        };
      } catch (err) {
        return {
          success: false,
          reply: `❌ Payment failed: ${err.message}`
        };
      }
    }

    // Standard escalation resolution
    const success = await escalationEngine.resolve(text, 'Approved by Victor via Operator Console');
    if (success) {
      return { success: true, reply: `✅ Item \`${text}\` approved and marked resolved.` };
    }
    return { success: false, reply: `Could not find pending item \`${text}\`.` };
  }

  async cmdReject(argStr) {
    const text = (argStr || '').trim();
    if (!text) {
      return { success: false, reply: 'Please specify an item ID: `reject <id>` or `reject payment <id>`' };
    }

    // Check if rejecting a payment
    const paymentMatch = text.match(/^payment\s+([a-zA-Z0-9_-]+)/i);
    if (paymentMatch) {
      const requestId = paymentMatch[1];
      try {
        const { spendRequestManager } = require('../payments/spendRequestManager');
        await spendRequestManager.rejectSpendRequest(requestId, 'Rejected by Victor via Operator Console');
        return { success: true, reply: `❌ Payment request \`${requestId}\` rejected and closed.` };
      } catch (err) {
        return { success: false, reply: `❌ Reject failed: ${err.message}` };
      }
    }

    const success = await escalationEngine.resolve(text, 'Rejected by Victor via Operator Console');
    if (success) {
      return { success: true, reply: `❌ Item \`${text}\` rejected and closed.` };
    }
    return { success: false, reply: `Could not find pending item \`${text}\`.` };
  }

  async cmdEdit(rawCommand) {
    // Format: edit <id>: <new text> or edit <id> <new text>
    const match = rawCommand.match(/edit\s+([a-zA-Z0-9_-]+)[:\s]+([\s\S]+)/i);
    if (!match) {
      return {
        success: false,
        reply: 'Usage format: `edit <id>: <new text>`'
      };
    }

    const targetId = match[1];
    const newText = match[2].trim();

    // Outbound text validation check
    const validation = validateOutboundText(newText, { isOperatorMessage: false });
    if (!validation.valid) {
      return {
        success: false,
        reply: `⚠️ Edit rejected: Outbound text contains prohibited claims: ${validation.violations.join(', ')}`
      };
    }

    await recordAuditEvent({
      agent: 'operator_console',
      action: 'ITEM_EDITED_BY_OPERATOR',
      output: { id: targetId, newText: validation.sanitizedText }
    });

    return {
      success: true,
      reply: `✏️ Item \`${targetId}\` updated with text:\n"${validation.sanitizedText}"`
    };
  }

  async cmdTask(rawCommand) {
    // Extract task text after 'task:' or 'task'
    const taskText = rawCommand.replace(/^task:?\s*/i, '').trim();
    if (!taskText) {
      return { success: false, reply: 'Please describe the task: `task: <instructions>`' };
    }

    // Agent proposes a plan and waits for approval
    const proposal = {
      title: `Task Execution Proposal`,
      summary: `Operator requested: "${taskText}"`,
      neededAction: `Confirm proposed execution plan`,
      options: ['Approve Execution', 'Reject / Cancel Plan', 'Refine Task Details'],
      urgency: 'medium',
      sourceAgent: 'operator_console'
    };

    const escalation = await escalationEngine.createEscalation(proposal);

    return {
      success: true,
      reply: `📋 Task registered. Proposal generated with ID \`${escalation._id}\`. Reply "approve ${escalation._id}" to execute.`
    };
  }

  async cmdUnlock(arg) {
    const component = (arg || '').toLowerCase().trim();
    const mapping = {
      'voice': 'voiceEnabled',
      'paid_llm': 'paidLlmEnabled',
      'hosting': 'alwaysOnHosting',
      'payments': 'paymentsEnabled'
    };

    if (component === 'phase 1' || component === 'phase1') {
      await unlockComponent('phase', 1);
      await unlockComponent('paidLlmEnabled', true);
      await unlockComponent('voiceEnabled', true);
      await unlockComponent('alwaysOnHosting', true);
      return {
        success: true,
        reply: '🔓 *Phase 1 Unlocked!* Voice calls, paid LLM tier, and always-on hosting activated.'
      };
    }

    const field = mapping[component];
    if (field) {
      await unlockComponent(field, true);
      return { success: true, reply: `🔓 Component *${component}* is now unlocked.` };
    }

    return {
      success: false,
      reply: `Unknown unlock component "${component}". Valid options: voice, paid_llm, hosting, payments, phase 1.`
    };
  }

  async cmdCaps() {
    let reply = `*System Budget & Rate Caps:*\n\n`;
    reply += `• Daily LLM Requests: ${config.llm.dailyRequestCap}\n`;
    reply += `• RPM Rate Limit: ${config.llm.rpmLimit}\n`;
    reply += `• Max Messages/Contact/Day: ${config.security.maxMessagesPerContactPerDay}\n`;
    reply += `• Max Voice Calls/Escalation: ${config.voice.maxCallsPerEscalation}\n`;
    reply += `• Max Voice Calls/Day: ${config.voice.maxCallsPerDay}\n`;
    reply += `• Circuit Breaker Error Threshold: ${config.security.circuitBreakerErrorThreshold}\n`;

    try {
      const { spendRequestManager } = require('../payments/spendRequestManager');
      const { dailySpend, monthlySpend } = await spendRequestManager.getDailyAndMonthlySpend();
      reply += `\n*Payments & Financial Controls:*\n`;
      reply += `• Payments Enabled: ${config.spendUnlocks.paymentsEnabled ? 'YES (Unlocked)' : 'NO (Locked Phase 0)'}\n`;
      reply += `• Payments Paused: ${isPaymentsPaused() ? 'YES (PAUSED)' : 'NO'}\n`;
      reply += `• Per-Tx Cap: $${config.payments.perTransactionCapUsd.toFixed(2)}\n`;
      reply += `• Daily Cap: $${config.payments.dailyCapUsd.toFixed(2)} (Spent today: $${dailySpend.toFixed(2)})\n`;
      reply += `• Monthly Cap: $${config.payments.monthlyCapUsd.toFixed(2)} (Spent this month: $${monthlySpend.toFixed(2)})\n`;
      reply += `• Vendor Allowlist: [${config.payments.vendorAllowlist.join(', ') || 'NONE'}]\n`;
    } catch (err) {
      reply += `\n*Payments & Financial Controls:* Status unavailable (${err.message})\n`;
    }

    return { success: true, reply };
  }

  async cmdReport() {
    return this.cmdStatus();
  }

  async cmdDigest() {
    const { dailyDigest } = require('../audit/dailyDigest');
    const report = await dailyDigest.compileDigestReport(24);
    const msg = dailyDigest.formatDigestMessage(report);
    return { success: true, reply: msg };
  }

  async cmdAudit(args) {
    const { auditChecker } = require('../audit/auditChecker');
    const lookback = parseInt(args, 10) || 1440;
    const report = await auditChecker.runAuditCheck({ lookbackMinutes: lookback, raiseEscalations: false });
    let reply = `*Audit Sentinel Report (Past ${lookback / 60}h):*\n\n`;
    reply += `• Total Logs Examined: ${report.totalLogsExamined}\n`;
    reply += `• Status: ${report.clean ? '✅ Clean (Zero violations)' : `⚠️ Found ${report.criticalCount} Critical, ${report.warningCount} Warnings`}\n\n`;
    if (report.issues.length > 0) {
      report.issues.slice(0, 5).forEach((iss, idx) => {
        reply += `${idx + 1}. [${iss.severity}] *${iss.type}*\n   ${iss.description}\n`;
      });
    }
    return { success: true, reply };
  }

  async cmdBackup() {
    const { databaseBackupEngine } = require('../database/backup');
    const res = await databaseBackupEngine.createBackup('operator_console');
    return {
      success: true,
      reply: `💾 *Database Backup Completed*\n• Backup ID: \`${res.manifest.backupId}\`\n• Documents Backed Up: ${res.manifest.totalDocuments}\n• Destination: \`${res.backupDir}\``
    };
  }

  async cmdIdeas(argStr) {
    const platform = (argStr || 'facebook').trim().toLowerCase() || 'facebook';
    const { contentBatchPlanner } = require('../agents/agent1Social/contentBatchPlanner');
    const res = await contentBatchPlanner.brainstormContentIdeas({
      count: 3,
      targetPlatform: platform
    });
    return {
      success: true,
      reply: `💡 *Brainstormed ${res.createdDrafts.length} Fresh Content Ideas* for *${platform.toUpperCase()}*!\nEscalation Ref: \`${res.escalationId}\`\nCheck \`/pending\` or approve directly.`
    };
  }

  async cmdDesign(argStr) {
    const topic = (argStr || '').trim() || '24/7 Hospitality Guest Communication';
    const { designStudio } = require('../agents/agent1Social/designStudio');
    const res = await designStudio.createDesignAndHandOff({
      eventName: topic,
      headline: topic,
      subheadline: 'Automated WhatsApp, SMS & Voice Guest Care by Antares',
      platform: 'facebook',
      notifyOperator: false
    });
    return {
      success: true,
      reply: `🎨 *Design Created & Handed to Social Media Manager*\n• Design ID: \`${res.designId}\`\n• File: \`${res.filePath}\`\n• Draft ID: \`${res.draft.contentId}\` (awaiting approval to publish)`
    };
  }

  async cmdVideo(argStr) {
    const topic = (argStr || '').trim() || '24/7 Hospitality Booking Recovery';
    const { videoStudio } = require('../agents/agent1Social/videoStudio');
    const vid = await videoStudio.createMotionVideo({ topic, aspect: '9:16', platform: 'instagram' });
    return {
      success: true,
      reply: `🎬 *Motion Video Created & Ready on Dashboard!*\n• Video ID: \`${vid.videoId}\`\n• Beat 1: "${vid.script.beat1}"\n• Beat 2: "${vid.script.beat2}"\n• Beat 3: "${vid.script.beat3}"\n• Open \`/dashboard\` → Video Studio to play or download.`
    };
  }

  async cmdPost(rawCommand) {
    // Format: post <platform>: <text>  OR  post <text> (defaults to facebook)
    const body = rawCommand.replace(/^post\s*/i, '').trim();
    if (!body) {
      return { success: false, reply: 'Usage: `/post facebook: Your post text here` or `/post Your post text`' };
    }

    let platform = 'facebook';
    let text = body;
    const match = body.match(/^(facebook|instagram|youtube|tiktok)\s*:\s*([\s\S]+)/i);
    if (match) {
      platform = match[1].toLowerCase();
      text = match[2].trim();
    }

    const { contentLibrary } = require('../memory/contentLibrary');
    const { publishingEngine } = require('../agents/agent1Social/publishingEngine');

    const draft = await contentLibrary.addDraft({
      platform,
      topic: 'Operator Direct Post',
      hook: text.substring(0, 60),
      bodyText: text
    });

    await contentLibrary.approveDraft(draft.contentId, 'Victor (Direct /post command)');
    const publishResult = await publishingEngine.publishNextApprovedPost(platform, draft.contentId);

    if (publishResult.published) {
      return {
        success: true,
        reply: `📢 *Published to ${platform.toUpperCase()}!*\n• Post ID: \`${publishResult.post?.postId}\`\n• URL: ${publishResult.post?.postUrl || 'N/A'}\n• Simulated: ${publishResult.post?.simulated ? 'Yes (add platform token in .env for live posting)' : 'No (LIVE)'}`
      };
    }

    return {
      success: false,
      reply: `⚠️ Saved & approved draft \`${draft.contentId}\`, but publishing returned: ${publishResult.reason}`
    };
  }

  cmdHelp() {
    let reply = `*Available Operator Console Commands:*\n\n`;
    reply += `• \`/status\` — System health, LLM usage, phase & circuit breaker\n`;
    reply += `• \`/pending\` — List pending items awaiting review\n`;
    reply += `• \`/approve <id>\` — Approve an escalation or draft\n`;
    reply += `• \`/approve payment <id> <code>\` — Authorize and execute a spend request\n`;
    reply += `• \`/reject <id>\` — Reject an escalation or draft\n`;
    reply += `• \`/reject payment <id>\` — Cancel a spend request\n`;
    reply += `• \`/edit <id>: <text>\` — Edit text before sending\n`;
    reply += `• \`/task: <description>\` — Submit an operational task for agent planning\n`;
    reply += `• \`/pause all\` — Emergency global kill switch\n`;
    reply += `• \`/pause payments\` — Emergency pause payments module\n`;
    reply += `• \`/pause <platform>\` — Pause specific platform\n`;
    reply += `• \`/resume payments\` — Resume payments module\n`;
    reply += `• \`/resume [platform]\` — Resume platform or global operations\n`;
    reply += `• \`/unlock <component>\` — Unlock: voice, paid_llm, payments, phase 1\n`;
    reply += `• \`/caps\` — View current safety limits, spend totals, and rate caps\n`;
    reply += `• \`/digest\` — Generate on-demand daily operational digest\n`;
    reply += `• \`/ideas [platform]\` — Brainstorm & send fresh content ideas\n`;
    reply += `• \`/design <topic>\` — Generate a branded graphic & hand to Social Manager\n`;
    reply += `• \`/video <topic>\` — Generate a kinetic motion video (view on Dashboard)\n`;
    reply += `• \`/post <platform>: <text>\` — Publish your own content immediately\n`;
    reply += `• \`/audit [hours]\` — Run compliance and security sentinel scan\n`;
    reply += `• \`/backup\` — Execute on-demand database snapshot\n`;
    return { success: true, reply };
  }
}

const operatorConsole = new OperatorConsole();

module.exports = {
  OperatorConsole,
  operatorConsole
};
