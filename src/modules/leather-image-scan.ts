import type { CV } from '@techstark/opencv-js';
import {
  processLeatherImage,
  type LeatherScanOptions,
  type LeatherScanOutput,
} from './leather-scan-processor';
import { loadOpenCv } from './opencv-runtime';

export type LeatherImageScanResult = Omit<LeatherScanOutput, 'previewPixels'> & {
  preview: Blob;
};

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Could not create the leather outline preview.'));
        return;
      }
      resolve(blob);
    }, 'image/jpeg', 0.9);
  });
}

export async function scanLeatherImage(
  file: File,
  options: LeatherScanOptions,
  onProgress?: (message: string) => void
): Promise<LeatherImageScanResult> {
  onProgress?.('Loading local OpenCV...');
  const { cv } = await loadOpenCv();
  onProgress?.('OpenCV ready. Decoding the selected image...');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bitmap = await createImageBitmap(file);
  }
  const sourceCanvas = document.createElement('canvas');
  const maxImageEdge = 3200;
  const resizeRatio = Math.min(
    1,
    maxImageEdge / Math.max(bitmap.width, bitmap.height)
  );
  const sourceWidth = Math.max(1, Math.round(bitmap.width * resizeRatio));
  const sourceHeight = Math.max(1, Math.round(bitmap.height * resizeRatio));
  sourceCanvas.width = sourceWidth;
  sourceCanvas.height = sourceHeight;
  const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true });

  try {
    if (!sourceContext) {
      throw new Error('Could not create an image-processing canvas.');
    }
    sourceContext.drawImage(bitmap, 0, 0, sourceWidth, sourceHeight);
    const imageData = sourceContext.getImageData(0, 0, sourceWidth, sourceHeight);
    onProgress?.('Detecting the reference and leather outline...');
    const output = processLeatherImage(
      cv,
      imageData.data,
      sourceWidth,
      sourceHeight,
      options
    );

    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = output.previewWidth;
    previewCanvas.height = output.previewHeight;
    const previewContext = previewCanvas.getContext('2d');
    if (!previewContext) {
      throw new Error('Could not create an outline preview canvas.');
    }
    const previewImageData = previewContext.createImageData(
      output.previewWidth,
      output.previewHeight
    );
    previewImageData.data.set(output.previewPixels);
    previewContext.putImageData(previewImageData, 0, 0);
    onProgress?.('Preparing the contour preview...');
    const preview = await canvasToBlob(previewCanvas);

    const { previewPixels: _previewPixels, ...scanOutput } = output;
    return { ...scanOutput, preview };
  } finally {
    bitmap.close();
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
  }
}
