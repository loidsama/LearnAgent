// Pure geometry helpers for screenshot cropping and clipboard images.
// Kept free of Electron imports so the behaviour can be unit tested.
export const MIN_CROP_EDGE = 8;
export const MAX_IMAGE_EDGE = 2048;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);

// A normalized selection (0..1) becomes an integer pixel rect inside the source image.
export function cropRect(normalized, size) {
  const { width: sourceWidth, height: sourceHeight } = size;
  if (!normalized) return { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
  const x0 = clamp(finite(normalized.x, 0), 0, 1);
  const y0 = clamp(finite(normalized.y, 0), 0, 1);
  const x1 = clamp(x0 + finite(normalized.width, 0), 0, 1);
  const y1 = clamp(y0 + finite(normalized.height, 0), 0, 1);
  const x = Math.round(x0 * sourceWidth);
  const y = Math.round(y0 * sourceHeight);
  const width = Math.min(sourceWidth - x, Math.round((x1 - x0) * sourceWidth));
  const height = Math.min(sourceHeight - y, Math.round((y1 - y0) * sourceHeight));
  if (width < MIN_CROP_EDGE || height < MIN_CROP_EDGE)
    throw new Error('裁切区域太小，请重新框选后再使用。');
  return { x, y, width, height };
}

// Returns the target size when an image needs downscaling, otherwise null.
export function fitWithin(size, max = MAX_IMAGE_EDGE) {
  const longest = Math.max(size.width, size.height);
  if (!Number.isFinite(longest) || longest <= max) return null;
  const scale = max / longest;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}
