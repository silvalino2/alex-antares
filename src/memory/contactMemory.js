/**
 * Layer 2: Contact & Lead Memory
 * Ground Rule: Extract ONLY what the person actually said. Never infer sensitive attributes.
 * Compliance: Opt-out honored across ALL platforms; GDPR/NDPR export and delete on request.
 *
 * DOCUMENTATION OF PERSONAL DATA (PII) STORED:
 * - contactId: Platform-specific handle or unique ID (PII)
 * - name: Name provided by contact (PII)
 * - role: Job title stated by contact (e.g., "Reservations Manager")
 * - business: Hospitality business name stated by contact
 * - country: Contact country (used for geo-gating and timezone adaptation)
 * - timezone: Contact timezone (used for audience-adaptive send scheduling)
 * - statedNeeds: Verbatim requirements explicitly stated by contact
 * - objections: Verbatim concerns stated by contact
 * - optOut: Global opt-out flag (honored across all platforms)
 */

const { getDatabase } = require('../database/connection');
const { recordAuditEvent } = require('../database/auditLog');
const { logger } = require('../utils/logger');

const CONTACTS_COLLECTION = 'contacts';

const LEAD_STAGES = {
  NEW_INQUIRY: 'new_inquiry',
  QUALIFIED: 'qualified',
  PROPOSAL_SENT: 'proposal_sent',
  CLOSED_WON: 'closed_won',
  CLOSED_LOST: 'closed_lost',
  OPTED_OUT: 'opted_out'
};

class ContactMemory {
  /**
   * Upserts or creates a contact record
   */
  async upsertContact(contactId, updates = {}) {
    if (!contactId) throw new Error('contactId is required');

    const db = getDatabase();
    const col = db.collection(CONTACTS_COLLECTION);

    const existing = await col.findOne({ contactId });

    if (existing) {
      const merged = {
        ...existing,
        ...updates,
        statedNeeds: updates.statedNeeds
          ? Array.from(new Set([...(existing.statedNeeds || []), ...updates.statedNeeds]))
          : existing.statedNeeds || [],
        objections: updates.objections
          ? Array.from(new Set([...(existing.objections || []), ...updates.objections]))
          : existing.objections || [],
        updatedAt: new Date().toISOString()
      };

      await col.updateOne({ contactId }, { $set: merged });
      logger.debug('CONTACT_RECORD_UPDATED', { contactId, stage: merged.leadStage });
      return merged;
    } else {
      const newContact = {
        contactId,
        name: updates.name || null,
        role: updates.role || null,
        business: updates.business || null,
        country: updates.country || null,
        timezone: updates.timezone || 'UTC',
        platform: updates.platform || 'unknown',
        leadStage: updates.leadStage || LEAD_STAGES.NEW_INQUIRY,
        statedNeeds: updates.statedNeeds || [],
        objections: updates.objections || [],
        optOut: Boolean(updates.optOut),
        firstSeenAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      await col.insertOne(newContact);
      logger.info('NEW_CONTACT_RECORDED', { contactId, platform: newContact.platform });
      return newContact;
    }
  }

  /**
   * Retrieves a contact by ID
   */
  async getContact(contactId) {
    if (!contactId) return null;
    const db = getDatabase();
    const col = db.collection(CONTACTS_COLLECTION);
    return await col.findOne({ contactId });
  }

  /**
   * Updates only the lead stage of a contact
   */
  async setLeadStage(contactId, newStage, reason = 'Interaction progression') {
    if (!Object.values(LEAD_STAGES).includes(newStage)) {
      throw new Error(`Invalid lead stage: "${newStage}"`);
    }

    const db = getDatabase();
    const col = db.collection(CONTACTS_COLLECTION);
    const existing = await col.findOne({ contactId });

    if (!existing) {
      await this.upsertContact(contactId, { leadStage: newStage });
    } else {
      await col.updateOne(
        { contactId },
        {
          $set: {
            leadStage: newStage,
            updatedAt: new Date().toISOString()
          }
        }
      );
    }

    await recordAuditEvent({
      agent: 'agent_1_social',
      action: 'LEAD_STAGE_UPDATED',
      contactId,
      output: { newStage, reason }
    });

    logger.info('LEAD_STAGE_CHANGED', { contactId, newStage, reason });
  }

  /**
   * Records an explicit opt-out. Marks contact as optOut: true across all systems.
   */
  async recordOptOut(contactId, reason = 'User requested opt-out') {
    const result = await this.upsertContact(contactId, {
      optOut: true,
      leadStage: LEAD_STAGES.OPTED_OUT,
      optOutReason: reason,
      optedOutAt: new Date().toISOString()
    });

    await recordAuditEvent({
      agent: 'agent_1_social',
      action: 'CONTACT_OPT_OUT_RECORDED',
      contactId,
      metadata: { reason }
    });

    logger.info('CONTACT_OPT_OUT_RECORDED', { contactId, reason });
    return result;
  }

  async setOptOut(contactId, reason = 'User requested opt-out') {
    return this.recordOptOut(contactId, reason);
  }

  /**
   * Checks whether a contact is globally opted out
   */
  async isOptedOut(contactId) {
    const contact = await this.getContact(contactId);
    return Boolean(contact && contact.optOut);
  }

  /**
   * Exports all personal data for a contact (GDPR/NDPR Right of Access)
   */
  async exportContactData(contactId) {
    const contact = await this.getContact(contactId);
    if (!contact) return null;

    return {
      exportedAt: new Date().toISOString(),
      piiClassification: 'CONFIDENTIAL',
      profile: contact
    };
  }

  /**
   * Permanently deletes a contact profile (GDPR/NDPR Right to Erasure)
   */
  async deleteContactData(contactId) {
    const db = getDatabase();
    const col = db.collection(CONTACTS_COLLECTION);
    const result = await col.deleteOne({ contactId });

    await recordAuditEvent({
      agent: 'system',
      action: 'CONTACT_DATA_PERMANENTLY_DELETED',
      contactId,
      metadata: { reason: 'GDPR_NDPR_ERASURE_REQUEST' }
    });

    logger.info('CONTACT_DATA_ERASED', { contactId });
    return result;
  }

  /**
   * Summarizes all active leads across pipeline stages
   */
  async getPipelineSummary() {
    const db = getDatabase();
    const col = db.collection(CONTACTS_COLLECTION);
    const cursor = await col.find({});
    const contacts = await cursor.toArray();
    const summary = {
      total: contacts.length,
      new_inquiry: 0,
      qualified: 0,
      proposal_sent: 0,
      closed_won: 0,
      closed_lost: 0,
      opted_out: 0
    };
    for (const c of contacts) {
      if (c.optOut) {
        summary.opted_out++;
      } else {
        const stage = c.leadStage || 'new_inquiry';
        summary[stage] = (summary[stage] || 0) + 1;
      }
    }
    return summary;
  }
}

const contactMemory = new ContactMemory();

module.exports = {
  ContactMemory,
  contactMemory,
  LEAD_STAGES,
  CONTACTS_COLLECTION
};
