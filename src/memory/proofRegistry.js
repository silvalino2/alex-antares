/**
 * Proof Registry Module
 * Ground Rule 5: Never fabricate clients, testimonials, case studies, metrics,
 * results, or screenshots. Every claim any agent makes about Antares' results
 * MUST map to a registry entry. No entry, no claim.
 * Context: Antares currently has no clients, testimonials, or case studies.
 */

const { getDatabase } = require('../database/connection');
const { recordAuditEvent } = require('../database/auditLog');
const { logger } = require('../utils/logger');

const PROOF_COLLECTION = 'proof_registry';

class ProofRegistry {
  /**
   * Registers a verified proof asset (must be evidenced and approved by Victor)
   *
   * @param {Object} params
   * @param {string} params.proofId - Unique ID
   * @param {string} params.claim - Exact verified factual statement
   * @param {string} params.category - 'sandbox_demo' | 'system_walkthrough' | 'build_in_public' | 'client_result'
   * @param {string} params.evidenceUrl - Link to verifiable public asset (demo video, interactive sandbox)
   * @param {boolean} params.permissionFlag - Written consent if third-party
   * @param {string} [params.verifiedBy='Victor']
   */
  async registerProof({ proofId, claim, category, evidenceUrl, permissionFlag, verifiedBy = 'Victor' }) {
    if (!proofId || !claim || !evidenceUrl) {
      throw new Error('proofId, claim, and evidenceUrl are mandatory for proof registry');
    }

    if (!permissionFlag) {
      throw new Error('permissionFlag must be true to register an evidenced claim');
    }

    const db = getDatabase();
    const col = db.collection(PROOF_COLLECTION);

    const doc = {
      proofId,
      claim,
      category,
      evidenceUrl,
      permissionFlag: Boolean(permissionFlag),
      verifiedBy,
      verifiedAt: new Date().toISOString()
    };

    await col.insertOne(doc);
    logger.info('PROOF_REGISTRY_ASSET_REGISTERED', { proofId, category });

    await recordAuditEvent({
      agent: 'operator_console',
      action: 'PROOF_ASSET_REGISTERED',
      output: { proofId, claim, category }
    });

    return doc;
  }

  /**
   * Retrieves all verified, permission-flagged proof assets
   */
  async getVerifiedProofAssets(category = null) {
    const db = getDatabase();
    const col = db.collection(PROOF_COLLECTION);

    const query = { permissionFlag: true };
    if (category) {
      query.category = category;
    }

    const cursor = await col.find(query);
    return await cursor.toArray();
  }

  /**
   * Validates whether a proposed post or outbound copy makes unverified claims.
   * If text asserts specific client case studies or metrics that have no backing proof, it fails validation.
   *
   * @param {string} copyText
   * @returns {Promise<{ valid: boolean, violations: string[] }>}
   */
  async validateCopyAgainstProof(copyText) {
    if (!copyText || typeof copyText !== 'string') {
      return { valid: true, violations: [] };
    }

    const violations = [];

    // Suspicious fabrication patterns: claims of historical client metrics or specific client names
    const suspiciousClaimPatterns = [
      /we helped (our client|a hotel|a resort) (generate|make|recover) \$[0-9]+/i,
      /our clients (have seen|averaged|reported) [0-9]+% (increase|growth|boost)/i,
      /case study:\s*how [A-Za-z0-9 ]+ (made|scaled|recovered)/i,
      /testimonial:\s*"/i,
      /client review:\s*"/i
    ];

    for (const pattern of suspiciousClaimPatterns) {
      if (pattern.test(copyText)) {
        // Check if there is an active verified entry supporting this
        const verifiedAssets = await this.getVerifiedProofAssets();
        const hasMatchingProof = verifiedAssets.some(asset => copyText.includes(asset.claim));

        if (!hasMatchingProof) {
          violations.push(
            `UNVERIFIED_CLAIM_REJECTED: Matches fabricated result pattern "${pattern.source}". No verified proof_registry entry found.`
          );
          logger.warn('PROOF_VALIDATION_BLOCKED_UNVERIFIED_CLAIM', { pattern: pattern.source });
        }
      }
    }

    return {
      valid: violations.length === 0,
      violations
    };
  }

  /**
   * Formats approved proof assets into prompt context for Agent 1
   */
  async getProofPromptContext() {
    const assets = await this.getVerifiedProofAssets();
    if (assets.length === 0) {
      return (
        '=== PROOF REGISTRY ===\n' +
        'STATUS: Antares currently has no historical clients, testimonials, or case studies.\n' +
        'CRITICAL RULE: DO NOT FABRICATE any past clients, case studies, or testimonial quotes.\n' +
        'You may only reference public sandbox demos or build-in-public walkthroughs.\n' +
        '=== END PROOF REGISTRY ===\n'
      );
    }

    let text = '=== VERIFIED PROOF ASSETS (PERMITTED CLAIMS) ===\n';
    assets.forEach(a => {
      text += `[Ref: ${a.proofId}] Claim: "${a.claim}" (Evidence: ${a.evidenceUrl})\n`;
    });
    text += '=== END PROOF ASSETS ===\n';
    return text;
  }
}

const proofRegistry = new ProofRegistry();

module.exports = {
  ProofRegistry,
  proofRegistry,
  PROOF_COLLECTION
};
