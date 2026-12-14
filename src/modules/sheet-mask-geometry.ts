import type { BinarySheetMaskSource } from './sheet-mask';

function squaredDistanceTransform1D(values: Float64Array): Float64Array {
  const distances = new Float64Array(values.length);
  const sites = new Int32Array(values.length);
  const boundaries = new Float64Array(values.length + 1);
  let lastSite = 0;
  sites[0] = 0;
  boundaries[0] = Number.NEGATIVE_INFINITY;
  boundaries[1] = Number.POSITIVE_INFINITY;

  for (let index = 1; index < values.length; index += 1) {
    let boundary = (
      values[index] + index * index -
      values[sites[lastSite]] - sites[lastSite] * sites[lastSite]
    ) / (2 * (index - sites[lastSite]));
    while (boundary <= boundaries[lastSite]) {
      lastSite -= 1;
      boundary = (
        values[index] + index * index -
        values[sites[lastSite]] - sites[lastSite] * sites[lastSite]
      ) / (2 * (index - sites[lastSite]));
    }
    lastSite += 1;
    sites[lastSite] = index;
    boundaries[lastSite] = boundary;
    boundaries[lastSite + 1] = Number.POSITIVE_INFINITY;
  }

  lastSite = 0;
  for (let index = 0; index < values.length; index += 1) {
    while (boundaries[lastSite + 1] < index) lastSite += 1;
    const distance = index - sites[lastSite];
    distances[index] = distance * distance + values[sites[lastSite]];
  }
  return distances;
}

export function insetSheetMask(
  mask: Uint8Array,
  width: number,
  height: number,
  clearancePixels: number
): Uint8Array {
  if (!Number.isSafeInteger(width) || width <= 0 ||
      !Number.isSafeInteger(height) || height <= 0 ||
      mask.length !== width * height) {
    throw new RangeError('The sheet mask dimensions are invalid.');
  }
  if (!Number.isFinite(clearancePixels) || clearancePixels < 0) {
    throw new RangeError('The sheet mask clearance must be a non-negative number.');
  }
  if (clearancePixels === 0) return mask.slice();

  const paddedWidth = width + 2;
  const paddedHeight = height + 2;
  const paddedDistances = new Float64Array(paddedWidth * paddedHeight);
  const infinity = 1e20;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (mask[y * width + x]) {
        paddedDistances[(y + 1) * paddedWidth + x + 1] = infinity;
      }
    }
  }

  const verticalDistances = new Float64Array(paddedDistances.length);
  const column = new Float64Array(paddedHeight);
  for (let x = 0; x < paddedWidth; x += 1) {
    for (let y = 0; y < paddedHeight; y += 1) {
      column[y] = paddedDistances[y * paddedWidth + x];
    }
    const distances = squaredDistanceTransform1D(column);
    for (let y = 0; y < paddedHeight; y += 1) {
      verticalDistances[y * paddedWidth + x] = distances[y];
    }
  }

  const insetMask = new Uint8Array(mask.length);
  const row = new Float64Array(paddedWidth);
  const requiredDistance = clearancePixels + Math.SQRT1_2;
  const requiredDistanceSquared = requiredDistance * requiredDistance;
  for (let y = 0; y < paddedHeight; y += 1) {
    const rowOffset = y * paddedWidth;
    row.set(verticalDistances.subarray(rowOffset, rowOffset + paddedWidth));
    const distances = squaredDistanceTransform1D(row);
    if (y === 0 || y === paddedHeight - 1) continue;
    for (let x = 1; x < paddedWidth - 1; x += 1) {
      const sourceIndex = (y - 1) * width + x - 1;
      if (mask[sourceIndex] && distances[x] > requiredDistanceSquared) {
        insetMask[sourceIndex] = 1;
      }
    }
  }
  return insetMask;
}

export function resizeSheetMask(
  source: BinarySheetMaskSource,
  width: number,
  height: number
): Uint8Array {
  if (!Number.isSafeInteger(source.width) || source.width <= 0 ||
      !Number.isSafeInteger(source.height) || source.height <= 0 ||
      source.data.length !== source.width * source.height) {
    throw new RangeError('The source sheet mask dimensions are invalid.');
  }
  if (!Number.isSafeInteger(width) || width <= 0 ||
      !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError('The target sheet mask dimensions are invalid.');
  }
  if (source.widthMM !== undefined &&
      (!Number.isFinite(source.widthMM) || source.widthMM <= 0)) {
    throw new RangeError('The source leather boundary width is invalid.');
  }
  if (source.heightMM !== undefined &&
      (!Number.isFinite(source.heightMM) || source.heightMM <= 0)) {
    throw new RangeError('The source leather boundary height is invalid.');
  }
  if (source.pixelsPerMM !== undefined &&
      (!Number.isFinite(source.pixelsPerMM) || source.pixelsPerMM <= 0)) {
    throw new RangeError('The source leather boundary pixel scale is invalid.');
  }
  if (source.widthMM !== undefined && source.pixelsPerMM !== undefined &&
      source.width !== Math.ceil(source.widthMM * source.pixelsPerMM)) {
    throw new RangeError(
      'The source leather boundary width does not match its millimeter calibration.'
    );
  }
  if (source.heightMM !== undefined && source.pixelsPerMM !== undefined &&
      source.height !== Math.ceil(source.heightMM * source.pixelsPerMM)) {
    throw new RangeError(
      'The source leather boundary height does not match its millimeter calibration.'
    );
  }

  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / height));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / width));
      mask[y * width + x] = source.data[sourceY * source.width + sourceX] ? 1 : 0;
    }
  }
  return mask;
}
