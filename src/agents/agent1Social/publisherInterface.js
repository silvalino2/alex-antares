/**
 * Social Media Publisher Interface
 * Ground Rule: Isolate every capability behind an adapter interface so it can be stubbed or swapped.
 * Ground Rule: No scraping, no unofficial endpoints. Use official APIs only.
 */

class SocialPublisher {
  /**
   * Publishes content to the target social media platform
   * @param {Object} params
   * @param {string} params.contentId - Unique content identifier in content_library
   * @param {string} params.text - Final post body text (sanitized and validated)
   * @param {string} [params.mediaUrl] - Public HTTPS URL for media attachment
   * @param {string} [params.linkUrl] - Optional external link URL
   * @param {Object} [params.platformSpecific] - Platform-specific parameters
   * @returns {Promise<{ success: boolean, postId: string, postUrl: string, publishedAt: string, simulated: boolean }>}
   */
  async publishPost(params) {
    throw new Error('publishPost() must be implemented by platform publisher subclass');
  }

  /**
   * Returns verified official API capabilities, review requirements, and quotas
   */
  getCapabilities() {
    throw new Error('getCapabilities() must be implemented by platform publisher subclass');
  }
}

module.exports = {
  SocialPublisher
};
