/**
 * SVG -> PNG on the server, so autonomous posts get a real image (Instagram cannot use SVG).
 * Uses `sharp`. If sharp is missing or fails, returns null and callers fall back to the default asset.
 */
const { logger } = require('../../utils/logger');

async function svgToPngBase64(svg, { width = 1080, height = 1080 } = {}) {
  try {
    const sharp = require('sharp');
    const buf = await sharp(Buffer.from(svg), { density: 144 })
      .resize(width, height, { fit: 'cover' })
      .png()
      .toBuffer();
    return buf.toString('base64');
  } catch (err) {
    logger.warn('RASTERIZE_FAILED', { error: err.message });
    return null;
  }
}

module.exports = { svgToPngBase64 };
