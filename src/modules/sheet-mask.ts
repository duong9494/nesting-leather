export interface BinarySheetMaskSource {
  data: Uint8Array;
  width: number;
  height: number;
  excludedRegionCount?: number;
}

export const LEATHER_EDGE_CLEARANCE_MM = 3;
const MAX_MARKER_COLOR_VARIATION = 48;
const MARKER_COLOR = [0xed, 0x1c, 0x24] as const;
const MARKER_COLOR_TOLERANCE = 48;
const LAB_DELTA = 6 / 29;
const SRGB_TO_LINEAR = Float64Array.from({ length: 256 }, (_, value) => {
  const normalized = value / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
});

function labTransfer(value: number): number {
  return value > LAB_DELTA ** 3
    ? Math.cbrt(value)
    : value / (3 * LAB_DELTA ** 2) + 4 / 29;
}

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

function isDefectMarker(pixels: Uint8ClampedArray, offset: number): boolean {
  const red = pixels[offset];
  const green = pixels[offset + 1];
  const blue = pixels[offset + 2];
  const redDifference = red - MARKER_COLOR[0];
  const greenDifference = green - MARKER_COLOR[1];
  const blueDifference = blue - MARKER_COLOR[2];
  return redDifference * redDifference +
    greenDifference * greenDifference +
    blueDifference * blueDifference <= MARKER_COLOR_TOLERANCE ** 2;
}

function excludeUniformRedOutlinedRegions(
  mask: Uint8Array,
  width: number,
  height: number,
  pixels: Uint8ClampedArray,
  imageWidth: number,
  originX: number,
  originY: number,
  queue: Uint32Array
): number {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const imageIndex = (originY + y) * imageWidth + originX + x;
      if (mask[index] && isDefectMarker(pixels, imageIndex * 4)) {
        mask[index] = 2;
      }
    }
  }

  let excludedRegionCount = 0;
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index] !== 1) continue;
    let head = 0;
    let tail = 0;
    let touchesHideBoundary = false;
    let markerSampleCount = 0;
    let markerRed = 0;
    let markerGreen = 0;
    let markerBlue = 0;
    let markerRedSquared = 0;
    let markerGreenSquared = 0;
    let markerBlueSquared = 0;
    mask[index] = 3;
    queue[tail++] = index;
    const visitNeighbor = (neighbor: number): void => {
      if (neighbor < 0) return;
      if (mask[neighbor] === 1) {
        mask[neighbor] = 3;
        queue[tail++] = neighbor;
        return;
      }
      if (mask[neighbor] === 0) {
        touchesHideBoundary = true;
        return;
      }
      if (mask[neighbor] !== 2 && mask[neighbor] !== 5) return;

      const markerX = neighbor % width;
      const markerY = Math.floor(neighbor / width);
      const pixelOffset = ((originY + markerY) * imageWidth + originX + markerX) * 4;
      const red = pixels[pixelOffset];
      const green = pixels[pixelOffset + 1];
      const blue = pixels[pixelOffset + 2];
      markerRed += red;
      markerGreen += green;
      markerBlue += blue;
      markerRedSquared += red * red;
      markerGreenSquared += green * green;
      markerBlueSquared += blue * blue;
      markerSampleCount += 1;
    };
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        touchesHideBoundary = true;
      }
      const left = x > 0 ? current - 1 : -1;
      const right = x + 1 < width ? current + 1 : -1;
      const above = y > 0 ? current - width : -1;
      const below = y + 1 < height ? current + width : -1;
      visitNeighbor(left);
      visitNeighbor(right);
      visitNeighbor(above);
      visitNeighbor(below);
    }

    const markerColorVariation = markerSampleCount > 0
      ? Math.sqrt(
        Math.max(0, markerRedSquared / markerSampleCount - (markerRed / markerSampleCount) ** 2) +
        Math.max(0, markerGreenSquared / markerSampleCount - (markerGreen / markerSampleCount) ** 2) +
        Math.max(0, markerBlueSquared / markerSampleCount - (markerBlue / markerSampleCount) ** 2)
      )
      : Infinity;
    const isUniformClosedOutline = !touchesHideBoundary &&
      markerColorVariation <= MAX_MARKER_COLOR_VARIATION;

    const componentSize = tail;
    for (let componentIndex = 0; componentIndex < componentSize; componentIndex += 1) {
      const componentPixel = queue[componentIndex];
      mask[componentPixel] = isUniformClosedOutline ? 0 : 4;
      if (!isUniformClosedOutline) continue;
      const x = componentPixel % width;
      const y = Math.floor(componentPixel / width);
      const left = x > 0 ? componentPixel - 1 : -1;
      const right = x + 1 < width ? componentPixel + 1 : -1;
      const above = y > 0 ? componentPixel - width : -1;
      const below = y + 1 < height ? componentPixel + width : -1;
      if (left >= 0 && mask[left] === 2) {
        mask[left] = 5;
        queue[tail++] = left;
      }
      if (right >= 0 && mask[right] === 2) {
        mask[right] = 5;
        queue[tail++] = right;
      }
      if (above >= 0 && mask[above] === 2) {
        mask[above] = 5;
        queue[tail++] = above;
      }
      if (below >= 0 && mask[below] === 2) {
        mask[below] = 5;
        queue[tail++] = below;
      }
    }

    if (isUniformClosedOutline) {
      const meanRed = markerRed / markerSampleCount;
      const meanGreen = markerGreen / markerSampleCount;
      const meanBlue = markerBlue / markerSampleCount;
      const maxLineColorDistanceSquared = (MAX_MARKER_COLOR_VARIATION * 2) ** 2;
      const extendLineTo = (neighbor: number): void => {
        if (neighbor < 0 || mask[neighbor] !== 2) return;
        const markerX = neighbor % width;
        const markerY = Math.floor(neighbor / width);
        const pixelOffset = ((originY + markerY) * imageWidth + originX + markerX) * 4;
        const redDifference = pixels[pixelOffset] - meanRed;
        const greenDifference = pixels[pixelOffset + 1] - meanGreen;
        const blueDifference = pixels[pixelOffset + 2] - meanBlue;
        if (
          redDifference * redDifference +
          greenDifference * greenDifference +
          blueDifference * blueDifference <= maxLineColorDistanceSquared
        ) {
          mask[neighbor] = 5;
          queue[tail++] = neighbor;
        }
      };
      for (let markerIndex = componentSize; markerIndex < tail; markerIndex += 1) {
        const current = queue[markerIndex];
        const x = current % width;
        const y = Math.floor(current / width);
        extendLineTo(x > 0 ? current - 1 : -1);
        extendLineTo(x + 1 < width ? current + 1 : -1);
        extendLineTo(y > 0 ? current - width : -1);
        extendLineTo(y + 1 < height ? current + width : -1);
      }
    }
    if (isUniformClosedOutline) excludedRegionCount += 1;
  }

  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index] === 2 || mask[index] === 4) mask[index] = 1;
    else if (mask[index] === 5) mask[index] = 0;
  }
  return excludedRegionCount;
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

function rgbToLab(red: number, green: number, blue: number, output: Float64Array): void {
  const linearRed = SRGB_TO_LINEAR[red];
  const linearGreen = SRGB_TO_LINEAR[green];
  const linearBlue = SRGB_TO_LINEAR[blue];
  const x = (linearRed * 0.4124564 + linearGreen * 0.3575761 + linearBlue * 0.1804375) / 0.95047;
  const y = linearRed * 0.2126729 + linearGreen * 0.7151522 + linearBlue * 0.072175;
  const z = (linearRed * 0.0193339 + linearGreen * 0.119192 + linearBlue * 0.9503041) / 1.08883;
  const fx = labTransfer(x);
  const fy = labTransfer(y);
  const fz = labTransfer(z);
  output[0] = 116 * fy - 16;
  output[1] = 500 * (fx - fy);
  output[2] = 200 * (fy - fz);
}

function median(values: number[]): number {
  values.sort((left, right) => left - right);
  return values[Math.floor(values.length / 2)];
}

function closeSinglePixelGaps(
  mask: Uint8Array,
  pixels: Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array {
  const closed = mask.slice();
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      if (mask[index] || isDefectMarker(pixels, index * 4)) continue;

      let foregroundNeighbors = 0;
      for (let neighborY = y - 1; neighborY <= y + 1; neighborY += 1) {
        for (let neighborX = x - 1; neighborX <= x + 1; neighborX += 1) {
          if ((neighborX !== x || neighborY !== y) &&
              mask[neighborY * width + neighborX]) {
            foregroundNeighbors += 1;
          }
        }
      }
      if (foregroundNeighbors >= 5) closed[index] = 1;
    }
  }
  return closed;
}

export function segmentLargestForeground(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  maxBackgroundDeltaE = 18
): BinarySheetMaskSource | null {
  if (!Number.isSafeInteger(width) || width <= 0 ||
      !Number.isSafeInteger(height) || height <= 0 ||
      pixels.length !== width * height * 4) {
    throw new RangeError('The image pixel dimensions are invalid.');
  }
  if (!Number.isFinite(maxBackgroundDeltaE) ||
      maxBackgroundDeltaE < 0 || maxBackgroundDeltaE > 100) {
    throw new RangeError('The maximum background Delta E must be between 0 and 100.');
  }

  const pixelCount = width * height;
  const borderL: number[] = [];
  const borderA: number[] = [];
  const borderB: number[] = [];
  const lab = new Float64Array(3);
  const addBorderPixel = (index: number): void => {
    const offset = index * 4;
    rgbToLab(pixels[offset], pixels[offset + 1], pixels[offset + 2], lab);
    borderL.push(lab[0]);
    borderA.push(lab[1]);
    borderB.push(lab[2]);
  };
  for (let x = 0; x < width; x += 1) {
    addBorderPixel(x);
    if (height > 1) addBorderPixel((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    addBorderPixel(y * width);
    if (width > 1) addBorderPixel(y * width + width - 1);
  }
  const backgroundL = median(borderL);
  const backgroundA = median(borderA);
  const backgroundB = median(borderB);
  const borderDistances = new Array<number>(borderL.length);
  for (let index = 0; index < borderL.length; index += 1) {
    borderDistances[index] = Math.hypot(
      borderL[index] - backgroundL,
      borderA[index] - backgroundA,
      borderB[index] - backgroundB
    );
  }
  const adaptiveTolerance = Math.min(
    maxBackgroundDeltaE,
    Math.max(4, median(borderDistances) * 3 + 2)
  );
  const maxBackgroundDistanceSquared = adaptiveTolerance * adaptiveTolerance;
  const isBackgroundCandidate = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    rgbToLab(pixels[offset], pixels[offset + 1], pixels[offset + 2], lab);
    const lightnessDifference = lab[0] - backgroundL;
    const aDifference = lab[1] - backgroundA;
    const bDifference = lab[2] - backgroundB;
    isBackgroundCandidate[index] =
      lightnessDifference * lightnessDifference +
      aDifference * aDifference +
      bDifference * bDifference <= maxBackgroundDistanceSquared ? 1 : 0;
  }

  const hideCandidates = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    hideCandidates[index] = isBackgroundCandidate[index] ? 0 : 1;
  }
  const closedHideCandidates = closeSinglePixelGaps(hideCandidates, pixels, width, height);
  for (let index = 0; index < pixelCount; index += 1) {
    isBackgroundCandidate[index] = closedHideCandidates[index] ? 0 : 1;
  }

  const background = new Uint8Array(pixelCount);
  const queue = new Uint32Array(pixelCount);
  let head = 0;
  let tail = 0;
  const enqueueBackground = (index: number): void => {
    if (!isBackgroundCandidate[index] || background[index]) return;
    background[index] = 1;
    queue[tail++] = index;
  };
  for (let x = 0; x < width; x += 1) {
    enqueueBackground(x);
    enqueueBackground((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueueBackground(y * width);
    enqueueBackground(y * width + width - 1);
  }
  while (head < tail) {
    const current = queue[head++];
    const x = current % width;
    const left = x > 0 ? current - 1 : -1;
    const right = x + 1 < width ? current + 1 : -1;
    const above = current >= width ? current - width : -1;
    const below = current + width < pixelCount ? current + width : -1;
    if (left >= 0) enqueueBackground(left);
    if (right >= 0) enqueueBackground(right);
    if (above >= 0) enqueueBackground(above);
    if (below >= 0) enqueueBackground(below);
  }

  for (let index = 0; index < pixelCount; index += 1) {
    isBackgroundCandidate[index] = background[index] ? 0 : 1;
  }

  const isForeground = isBackgroundCandidate;
  const visited = new Uint8Array(pixelCount);
  head = 0;
  tail = 0;
  let largestComponentStart = -1;
  let largestComponentSize = 0;
  for (let index = 0; index < pixelCount; index += 1) {
    if (!isForeground[index] || visited[index]) continue;
    head = 0;
    tail = 0;
    queue[tail++] = index;
    visited[index] = 1;
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const left = x > 0 ? current - 1 : -1;
      const right = x + 1 < width ? current + 1 : -1;
      const above = current >= width ? current - width : -1;
      const below = current + width < pixelCount ? current + width : -1;
      if (left >= 0 && isForeground[left] && !visited[left]) {
        visited[left] = 1;
        queue[tail++] = left;
      }
      if (right >= 0 && isForeground[right] && !visited[right]) {
        visited[right] = 1;
        queue[tail++] = right;
      }
      if (above >= 0 && isForeground[above] && !visited[above]) {
        visited[above] = 1;
        queue[tail++] = above;
      }
      if (below >= 0 && isForeground[below] && !visited[below]) {
        visited[below] = 1;
        queue[tail++] = below;
      }
    }
    if (tail > largestComponentSize) {
      largestComponentStart = index;
      largestComponentSize = tail;
    }
  }
  if (largestComponentStart < 0) return null;

  let minX = width, minY = height, maxX = -1, maxY = -1;
  visited.fill(0);
  head = 0;
  tail = 0;
  queue[tail++] = largestComponentStart;
  visited[largestComponentStart] = 1;
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = Math.floor(index / width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    const left = x > 0 ? index - 1 : -1;
    const right = x + 1 < width ? index + 1 : -1;
    const above = index >= width ? index - width : -1;
    const below = index + width < pixelCount ? index + width : -1;
    if (left >= 0 && isForeground[left] && !visited[left]) {
      visited[left] = 1;
      queue[tail++] = left;
    }
    if (right >= 0 && isForeground[right] && !visited[right]) {
      visited[right] = 1;
      queue[tail++] = right;
    }
    if (above >= 0 && isForeground[above] && !visited[above]) {
      visited[above] = 1;
      queue[tail++] = above;
    }
    if (below >= 0 && isForeground[below] && !visited[below]) {
      visited[below] = 1;
      queue[tail++] = below;
    }
  }
  const maskWidth = maxX - minX + 1;
  const maskHeight = maxY - minY + 1;
  const data = new Uint8Array(maskWidth * maskHeight);
  for (let componentIndex = 0; componentIndex < tail; componentIndex += 1) {
    const index = queue[componentIndex];
    const x = index % width;
    const y = Math.floor(index / width);
    data[(y - minY) * maskWidth + x - minX] = 1;
  }
  const excludedRegionCount = excludeUniformRedOutlinedRegions(
    data,
    maskWidth,
    maskHeight,
    pixels,
    width,
    minX,
    minY,
    queue
  );
  return { data, width: maskWidth, height: maskHeight, excludedRegionCount };
}
