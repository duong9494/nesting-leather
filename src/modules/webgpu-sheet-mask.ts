export function createWebGpuSheetMaskWords(
  mask: Uint8Array,
  width: number,
  height: number,
  wordStride: number
): Uint32Array {
  if (!Number.isSafeInteger(width) || width <= 0 ||
      !Number.isSafeInteger(height) || height <= 0 ||
      mask.length !== width * height ||
      !Number.isSafeInteger(wordStride) || wordStride < Math.ceil(width / 32)) {
    throw new RangeError('The WebGPU sheet mask dimensions are invalid.');
  }

  const words = new Uint32Array(wordStride * height);
  for (let y = 0; y < height; y += 1) {
    const maskRow = y * width;
    const wordRow = y * wordStride;
    for (let x = 0; x < width; x += 1) {
      if (mask[maskRow + x]) {
        words[wordRow + (x >>> 5)] |= 1 << (x & 31);
      }
    }
  }
  return words;
}
