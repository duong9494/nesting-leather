import type { CV, Mat, MatVector } from '@techstark/opencv-js';

export type LeatherReferenceMode = 'corner-markers' | 'a4';
export type LeatherForegroundPolarity = 'dark' | 'light';

interface LeatherScanOptionsBase {
  foregroundPolarity: LeatherForegroundPolarity;
}

export type LeatherScanOptions = LeatherScanOptionsBase & (
  | {
      referenceMode: 'corner-markers';
      referenceWidthMM: number;
      referenceHeightMM: number;
    }
  | {
      referenceMode: 'a4';
    }
);

export interface LeatherScanOutput {
  mask: Uint8Array;
  maskWidth: number;
  maskHeight: number;
  widthMM: number;
  heightMM: number;
  pixelsPerMM: number;
  areaMM2: number;
  previewPixels: Uint8ClampedArray;
  previewWidth: number;
  previewHeight: number;
  referenceMode: LeatherReferenceMode;
}

interface Point {
  x: number;
  y: number;
}

interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ReferenceDetection {
  corners: Point[];
  mode: LeatherReferenceMode;
  widthMM: number;
  heightMM: number;
}

interface SquareMarkerCandidate {
  bounds: Rectangle;
  area: number;
  center: Point;
}

function assertValidOptions(options: LeatherScanOptions): void {
  if (options.referenceMode === 'corner-markers' &&
      (!Number.isFinite(options.referenceWidthMM) || options.referenceWidthMM <= 0 ||
       !Number.isFinite(options.referenceHeightMM) || options.referenceHeightMM <= 0)) {
    throw new RangeError('Reference dimensions must be positive finite values.');
  }
}

function getContourPoints(cv: CV, contour: Mat, epsilonFactor: number): Point[] {
  const perimeter = cv.arcLength(contour, true);
  if (!(perimeter > 0)) return [];

  const approximation = new cv.Mat();
  try {
    cv.approxPolyDP(contour, approximation, perimeter * epsilonFactor, true);
    const points: Point[] = [];
    for (let index = 0; index < approximation.total(); index += 1) {
      const offset = index * 2;
      points.push({
        x: approximation.data32S[offset],
        y: approximation.data32S[offset + 1],
      });
    }
    return points;
  } finally {
    approximation.delete();
  }
}

function orderCorners(points: Point[]): Point[] | null {
  if (points.length !== 4) return null;
  const bySum = [...points].sort((first, second) =>
    first.x + first.y - second.x - second.y
  );
  const byDifference = [...points].sort((first, second) =>
    first.x - first.y - second.x + second.y
  );
  const ordered = [
    bySum[0],
    byDifference[3],
    bySum[3],
    byDifference[0],
  ];
  if (new Set(ordered).size !== 4) return null;
  const uniqueCoordinates = new Set(ordered.map((point) => `${point.x}:${point.y}`));
  return uniqueCoordinates.size === 4 ? ordered : null;
}

function getRectangle(cv: CV, contour: Mat): Rectangle {
  const bounds = cv.boundingRect(contour);
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  };
}

function findCornerMarkers(
  cv: CV,
  contours: MatVector,
  sourceWidth: number,
  sourceHeight: number
): Point[] | null {
  const imageArea = sourceWidth * sourceHeight;
  const minimumArea = Math.max(100, imageArea * 0.00005);
  const maximumArea = imageArea * 0.15;
  const diagonal = Math.hypot(sourceWidth, sourceHeight);
  const minimumCenterDistance = Math.max(8, diagonal * 0.02);
  const candidates: SquareMarkerCandidate[] = [];

  for (let index = 0; index < contours.size(); index += 1) {
    const contour = contours.get(index);
    try {
      const rectangle = getRectangle(cv, contour);
      const area = cv.contourArea(contour);
      const aspectRatio = rectangle.width / Math.max(rectangle.height, 1);
      if (area <= minimumArea || area >= maximumArea ||
          aspectRatio < 0.6 || aspectRatio > 1.4) continue;

      const vertices = getContourPoints(cv, contour, 0.02);
      if (vertices.length !== 4) continue;

      candidates.push({
        bounds: rectangle,
        area,
        center: {
          x: rectangle.x + rectangle.width / 2,
          y: rectangle.y + rectangle.height / 2,
        },
      });
    } finally {
      contour.delete();
    }
  }

  const outerMarkers = candidates.filter((candidate) =>
    !candidates.some((other) =>
      other !== candidate &&
      other.area > candidate.area * 1.5 &&
      other.bounds.x <= candidate.bounds.x &&
      other.bounds.y <= candidate.bounds.y &&
      other.bounds.x + other.bounds.width >= candidate.bounds.x + candidate.bounds.width &&
      other.bounds.y + other.bounds.height >= candidate.bounds.y + candidate.bounds.height
    )
  );
  const centers: Point[] = [];
  for (const candidate of outerMarkers) {
    if (centers.some((existing) =>
      Math.hypot(existing.x - candidate.center.x, existing.y - candidate.center.y) <
        minimumCenterDistance
    )) continue;
    centers.push(candidate.center);
  }

  if (centers.length < 4) return null;
  const bySum = [...centers].sort((first, second) =>
    first.x + first.y - second.x - second.y
  );
  const byDifference = [...centers].sort((first, second) =>
    first.x - first.y - second.x + second.y
  );
  const corners = [
    bySum[0],
    byDifference[byDifference.length - 1],
    bySum[bySum.length - 1],
    byDifference[0],
  ];
  return new Set(corners.map((point) => `${point.x}:${point.y}`)).size === 4
    ? corners
    : null;
}

function findA4Reference(
  cv: CV,
  contours: MatVector,
  sourceWidth: number,
  sourceHeight: number
): Point[] | null {
  const imageArea = sourceWidth * sourceHeight;
  const candidates: Array<{ area: number; corners: Point[] }> = [];
  for (let index = 0; index < contours.size(); index += 1) {
    const contour = contours.get(index);
    try {
      const area = cv.contourArea(contour);
      if (area < imageArea * 0.005 || area > imageArea * 0.7) continue;
      const corners = orderCorners(getContourPoints(cv, contour, 0.03));
      if (!corners) continue;

      const horizontal = (
        Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) +
        Math.hypot(corners[2].x - corners[3].x, corners[2].y - corners[3].y)
      ) / 2;
      const vertical = (
        Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y) +
        Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y)
      ) / 2;
      if (horizontal <= 0 || vertical <= 0) continue;
      const aspectRatio = Math.max(horizontal, vertical) / Math.min(horizontal, vertical);
      if (aspectRatio < 1.25 || aspectRatio > 1.55) continue;
      candidates.push({ area, corners });
    } finally {
      contour.delete();
    }
  }

  candidates.sort((first, second) => second.area - first.area);
  return candidates[0]?.corners || null;
}

function detectReference(
  cv: CV,
  source: Mat,
  gray: Mat,
  options: LeatherScanOptions
): ReferenceDetection | null {
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.threshold(
      gray,
      binary,
      0,
      255,
      cv.THRESH_BINARY_INV | cv.THRESH_OTSU
    );
    cv.findContours(
      binary,
      contours,
      hierarchy,
      cv.RETR_LIST,
      cv.CHAIN_APPROX_SIMPLE
    );

    if (options.referenceMode === 'corner-markers') {
      const corners = findCornerMarkers(cv, contours, source.cols, source.rows);
      return corners
        ? {
            corners,
            mode: 'corner-markers',
            widthMM: options.referenceWidthMM,
            heightMM: options.referenceHeightMM,
          }
        : null;
    }

    const corners = findA4Reference(cv, contours, source.cols, source.rows);
    if (!corners) return null;
    const horizontal = Math.hypot(
      corners[1].x - corners[0].x,
      corners[1].y - corners[0].y
    );
    const vertical = Math.hypot(
      corners[3].x - corners[0].x,
      corners[3].y - corners[0].y
    );
    return {
      corners,
      mode: 'a4',
      widthMM: horizontal >= vertical ? 297 : 210,
      heightMM: horizontal >= vertical ? 210 : 297,
    };
  } finally {
    binary.delete();
    contours.delete();
    hierarchy.delete();
  }
}

function warpToReference(
  cv: CV,
  source: Mat,
  reference: ReferenceDetection
): { image: Mat; pixelsPerMM: number } {
  const maxOutputEdge = 4800;
  const maxOutputPixels = 16_000_000;
  const maxPixelsPerMM = 2;
  const pixelsPerMM = 2 ** Math.floor(Math.log2(Math.min(
    maxPixelsPerMM,
    maxOutputEdge / Math.max(reference.widthMM, reference.heightMM)
  )));
  const targetWidth = Math.max(2, Math.round(reference.widthMM * pixelsPerMM));
  const targetHeight = Math.max(2, Math.round(reference.heightMM * pixelsPerMM));
  const sourcePoints = cv.matFromArray(
    4,
    1,
    cv.CV_32FC2,
    reference.corners.flatMap((point) => [point.x, point.y])
  );
  const destinationPoints = cv.matFromArray(
    4,
    1,
    cv.CV_32FC2,
    [
      0, 0,
      targetWidth - 1, 0,
      targetWidth - 1, targetHeight - 1,
      0, targetHeight - 1,
    ]
  );
  const transform = cv.getPerspectiveTransform(sourcePoints, destinationPoints);
  const sourceCorners = cv.matFromArray(
    4,
    1,
    cv.CV_32FC2,
    [
      0, 0,
      source.cols - 1, 0,
      source.cols - 1, source.rows - 1,
      0, source.rows - 1,
    ]
  );
  const projectedCorners = new cv.Mat();
  const zero = new cv.Mat(3, 3, cv.CV_64F, new cv.Scalar(0, 0, 0, 0));
  const translatedTransform = new cv.Mat();
  const image = new cv.Mat();
  let offsetTransform: Mat | null = null;
  try {
    cv.perspectiveTransform(sourceCorners, projectedCorners, transform);
    const projected = projectedCorners.data32F;
    const xCoordinates = [projected[0], projected[2], projected[4], projected[6]];
    const yCoordinates = [projected[1], projected[3], projected[5], projected[7]];
    const minX = Math.floor(Math.min(...xCoordinates));
    const minY = Math.floor(Math.min(...yCoordinates));
    const maxX = Math.ceil(Math.max(...xCoordinates));
    const maxY = Math.ceil(Math.max(...yCoordinates));
    const outputWidth = maxX - minX + 1;
    const outputHeight = maxY - minY + 1;
    if (!Number.isSafeInteger(outputWidth) || !Number.isSafeInteger(outputHeight) ||
        outputWidth <= 0 || outputHeight <= 0 ||
        outputWidth > maxOutputEdge || outputHeight > maxOutputEdge ||
        outputWidth * outputHeight > maxOutputPixels) {
      throw new Error(
          'The calibration reference is too small or skewed in this photo. Make sure it spans enough of the image and is fully visible.'
      );
    }

    offsetTransform = cv.matFromArray(
      3,
      3,
      cv.CV_64F,
      [
        1, 0, -minX,
        0, 1, -minY,
        0, 0, 1,
      ]
    );
    cv.gemm(offsetTransform, transform, 1, zero, 0, translatedTransform);
    cv.warpPerspective(
      source,
      image,
      translatedTransform,
      new cv.Size(outputWidth, outputHeight),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(255, 255, 255, 255)
    );
    return { image, pixelsPerMM };
  } catch (error) {
    image.delete();
    throw error;
  } finally {
    sourcePoints.delete();
    destinationPoints.delete();
    transform.delete();
    sourceCorners.delete();
    projectedCorners.delete();
    zero.delete();
    translatedTransform.delete();
    offsetTransform?.delete();
  }
}

export function processLeatherImage(
  cv: CV,
  rgbaPixels: Uint8ClampedArray,
  sourceWidth: number,
  sourceHeight: number,
  options: LeatherScanOptions
): LeatherScanOutput {
  assertValidOptions(options);
  if (!Number.isSafeInteger(sourceWidth) || sourceWidth <= 0 ||
      !Number.isSafeInteger(sourceHeight) || sourceHeight <= 0 ||
      rgbaPixels.length !== sourceWidth * sourceHeight * 4) {
    throw new RangeError('The selected image dimensions are invalid.');
  }

  const source = new cv.Mat(sourceHeight, sourceWidth, cv.CV_8UC4);
  source.data.set(rgbaPixels);
  const gray = new cv.Mat();
  let processingImage: Mat | null = null;
  let clahe: InstanceType<CV['CLAHE']> | null = null;
  const ownedMats: Array<{ delete(): void }> = [];

  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    const reference = detectReference(cv, source, gray, options);
    if (!reference) {
      throw new Error(options.referenceMode === 'corner-markers'
        ? 'Could not detect four ArUco square borders. Keep all four tags fully visible with clear contrast.'
        : 'Could not detect an A4 reference card. Place a complete A4 card beside the hide in the same plane.');
    }

    const warped = warpToReference(cv, source, reference);
    processingImage = warped.image;
    const pixelsPerMM = warped.pixelsPerMM;

    const processedGray = new cv.Mat();
    ownedMats.push(processedGray);
    cv.cvtColor(processingImage, processedGray, cv.COLOR_RGBA2GRAY);

    const enhanced = new cv.Mat();
    ownedMats.push(enhanced);
    clahe = new cv.CLAHE(2, new cv.Size(8, 8));
    clahe.apply(processedGray, enhanced);
    clahe.delete();
    clahe = null;

    const blurred = new cv.Mat();
    ownedMats.push(blurred);
    cv.GaussianBlur(enhanced, blurred, new cv.Size(5, 5), 0);

    const threshold = new cv.Mat();
    ownedMats.push(threshold);
    const thresholdMode = options.foregroundPolarity === 'dark'
      ? cv.THRESH_BINARY_INV
      : cv.THRESH_BINARY;
    cv.threshold(
      blurred,
      threshold,
      0,
      255,
      thresholdMode | cv.THRESH_OTSU
    );

    const kernel = cv.getStructuringElement(
      cv.MORPH_ELLIPSE,
      new cv.Size(7, 7)
    );
    ownedMats.push(kernel);
    const closed = new cv.Mat();
    ownedMats.push(closed);
    cv.morphologyEx(threshold, closed, cv.MORPH_CLOSE, kernel);

    const contours = new cv.MatVector();
    ownedMats.push(contours);
    const hierarchy = new cv.Mat();
    ownedMats.push(hierarchy);
    cv.findContours(
      closed,
      contours,
      hierarchy,
      cv.RETR_EXTERNAL,
      cv.CHAIN_APPROX_SIMPLE
    );

    let selectedIndex = -1;
    let largestArea = 0;
    const imageArea = processingImage.cols * processingImage.rows;
    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index);
      try {
        const area = cv.contourArea(contour);
        if (area > imageArea * 0.002 && area < imageArea * 0.95 &&
            area > largestArea) {
          largestArea = area;
          selectedIndex = index;
        }
      } finally {
        contour.delete();
      }
    }
    if (selectedIndex < 0) {
      throw new Error('No leather outline was found. Check the image contrast and foreground polarity.');
    }

    const selectedContour = contours.get(selectedIndex);
    ownedMats.push(selectedContour);
    const bounds = getRectangle(cv, selectedContour);
    const binaryMask = new cv.Mat(
      processingImage.rows,
      processingImage.cols,
      cv.CV_8UC1,
      new cv.Scalar(0)
    );
    ownedMats.push(binaryMask);
    cv.drawContours(
      binaryMask,
      contours,
      selectedIndex,
      new cv.Scalar(255),
      cv.FILLED
    );

    const croppedMask = binaryMask.roi(new cv.Rect(
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height
    ));
    ownedMats.push(croppedMask);
    const contiguousMask = croppedMask.clone();
    ownedMats.push(contiguousMask);
    const mask = Uint8Array.from(
      contiguousMask.data,
      (pixel) => pixel > 0 ? 1 : 0
    );

    const previewImage = processingImage.clone();
    ownedMats.push(previewImage);
    cv.drawContours(
      previewImage,
      contours,
      selectedIndex,
      new cv.Scalar(0, 255, 0, 255),
      3
    );
    const previewPixels = new Uint8ClampedArray(previewImage.data);

    return {
      mask,
      maskWidth: bounds.width,
      maskHeight: bounds.height,
      widthMM: bounds.width / pixelsPerMM,
      heightMM: bounds.height / pixelsPerMM,
      pixelsPerMM,
      areaMM2: largestArea / (pixelsPerMM * pixelsPerMM),
      previewPixels,
      previewWidth: previewImage.cols,
      previewHeight: previewImage.rows,
      referenceMode: reference.mode,
    };
  } finally {
    clahe?.delete();
    ownedMats.reverse().forEach((mat) => mat.delete());
    processingImage?.delete();
    gray.delete();
    source.delete();
  }
}
