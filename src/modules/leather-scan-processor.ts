import type { CV, Mat, MatVector } from '@techstark/opencv-js';

export type LeatherReferenceMode =
  | 'corner-markers'
  | 'a4'
  | 'square-reference'
  | 'color-swatch';
export type LeatherForegroundPolarity = 'dark' | 'light';
export const SQUARE_REFERENCE_SIZE_MM = 150;

interface LeatherColorSamplePoint {
  x: number;
  y: number;
}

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
  | { referenceMode: 'square-reference' }
  | {
      referenceMode: 'color-swatch';
      samplePoint: LeatherColorSamplePoint;
    }
);

export interface LeatherScanOutput {
  mask: Uint8Array;
  maskWidth: number;
  maskHeight: number;
  maskOffsetX: number;
  maskOffsetY: number;
  widthMM: number;
  heightMM: number;
  pixelsPerMM?: number;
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

export type LeatherCameraAlignmentState =
  | 'searching'
  | 'too-small'
  | 'adjusting'
  | 'aligned'
  | 'error';

export interface LeatherCameraAlignment {
  state: LeatherCameraAlignmentState;
  message: string;
  corners: Point[] | null;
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
  if (options.referenceMode === 'color-swatch' &&
      (!Number.isFinite(options.samplePoint.x) || options.samplePoint.x < 0 ||
       options.samplePoint.x > 1 || !Number.isFinite(options.samplePoint.y) ||
       options.samplePoint.y < 0 || options.samplePoint.y > 1)) {
    throw new RangeError('Select a point inside the 15 × 15 cm color reference.');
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

function findCornerMarkerReference(
  cv: CV,
  source: Mat,
  gray: Mat
): Point[] | null {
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
    return findCornerMarkers(cv, contours, source.cols, source.rows);
  } finally {
    binary.delete();
    contours.delete();
    hierarchy.delete();
  }
}

export function evaluateCornerMarkerAlignment(
  corners: readonly { x: number; y: number }[] | null,
  imageWidth: number,
  imageHeight: number
): LeatherCameraAlignment {
  if (!corners || corners.length !== 4) {
    return {
      state: 'searching',
      message: 'Keep all four ArUco border markers visible in the camera view.',
      corners: null,
    };
  }

  const points = corners.map(({ x, y }) => ({ x, y }));
  const polygonArea = Math.abs(points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point.x * next.y - next.x * point.y;
  }, 0)) / 2;
  if (polygonArea < imageWidth * imageHeight * 0.12) {
    return {
      state: 'too-small',
      message: 'Move the camera closer so the four-marker frame fills more of the view.',
      corners: points,
    };
  }

  const distance = (first: Point, second: Point): number =>
    Math.hypot(second.x - first.x, second.y - first.y);
  const edgeLengths = points.map((point, index) =>
    distance(point, points[(index + 1) % points.length])
  );
  const oppositeEdgeRatio = Math.max(
    Math.max(edgeLengths[0], edgeLengths[2]) / Math.max(1, Math.min(edgeLengths[0], edgeLengths[2])),
    Math.max(edgeLengths[1], edgeLengths[3]) / Math.max(1, Math.min(edgeLengths[1], edgeLengths[3]))
  );
  const angleErrors = points.map((point, index) => {
    const previous = points[(index + points.length - 1) % points.length];
    const next = points[(index + 1) % points.length];
    const first = { x: previous.x - point.x, y: previous.y - point.y };
    const second = { x: next.x - point.x, y: next.y - point.y };
    const denominator = Math.hypot(first.x, first.y) * Math.hypot(second.x, second.y);
    if (!(denominator > 0)) return 90;
    const cosine = Math.max(-1, Math.min(1,
      (first.x * second.x + first.y * second.y) / denominator
    ));
    return Math.abs(90 - Math.acos(cosine) * 180 / Math.PI);
  });
  const maximumAngleError = Math.max(...angleErrors);
  if (oppositeEdgeRatio <= 1.12 && maximumAngleError <= 8) {
    return {
      state: 'aligned',
      message: 'Camera is nearly perpendicular to the marker plane. Keep this position to capture.',
      corners: points,
    };
  }
  if (oppositeEdgeRatio <= 1.28 && maximumAngleError <= 18) {
    return {
      state: 'adjusting',
      message: 'Almost aligned. Adjust the camera angle until the marker frame looks rectangular.',
      corners: points,
    };
  }
  return {
    state: 'adjusting',
    message: 'Camera is tilted relative to the marker plane. Adjust its angle and distance.',
    corners: points,
  };
}

export function inspectCornerMarkerAlignment(
  cv: CV,
  rgbaPixels: Uint8ClampedArray,
  imageWidth: number,
  imageHeight: number
): LeatherCameraAlignment {
  if (!Number.isSafeInteger(imageWidth) || imageWidth <= 0 ||
      !Number.isSafeInteger(imageHeight) || imageHeight <= 0 ||
      rgbaPixels.length !== imageWidth * imageHeight * 4) {
    throw new RangeError('The camera frame dimensions are invalid.');
  }
  const source = new cv.Mat(imageHeight, imageWidth, cv.CV_8UC4);
  source.data.set(rgbaPixels);
  const gray = new cv.Mat();
  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    const corners = findCornerMarkerReference(cv, source, gray);
    return evaluateCornerMarkerAlignment(corners, imageWidth, imageHeight);
  } finally {
    gray.delete();
    source.delete();
  }
}

function findA4Reference(
  cv: CV,
  contours: MatVector,
  sourceWidth: number,
  sourceHeight: number
): Point[] | null {
  const imageArea = sourceWidth * sourceHeight;
  const candidates: Array<{ area: number; corners: Point[]; aspectRatio: number }> = [];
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
      if (aspectRatio < 1.1 || aspectRatio > 1.85) continue;
      candidates.push({ area, corners, aspectRatio });
    } finally {
      contour.delete();
    }
  }

  candidates.sort((first, second) => {
    const firstAspectError = Math.abs(first.aspectRatio - 297 / 210);
    const secondAspectError = Math.abs(second.aspectRatio - 297 / 210);
    if (Math.abs(firstAspectError - secondAspectError) > 0.08) {
      return firstAspectError - secondAspectError;
    }
    return second.area - first.area;
  });
  return candidates[0]?.corners || null;
}

function findColorSwatchReference(
  cv: CV,
  source: Mat,
  samplePoint: LeatherColorSamplePoint
): Point[] | null {
  const rgb = new cv.Mat();
  const hsv = new cv.Mat();
  const threshold = new cv.Mat();
  const hueWrap = new cv.Mat();
  const lowerBound = new cv.Mat(source.rows, source.cols, cv.CV_8UC3);
  const upperBound = new cv.Mat(source.rows, source.cols, cv.CV_8UC3);
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(7, 7));
  const cleaned = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.cvtColor(source, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const sampleX = Math.min(source.cols - 1, Math.round(samplePoint.x * (source.cols - 1)));
    const sampleY = Math.min(source.rows - 1, Math.round(samplePoint.y * (source.rows - 1)));
    const sampleOffset = (sampleY * source.cols + sampleX) * 3;
    const hue = hsv.data[sampleOffset];
    const saturation = hsv.data[sampleOffset + 1];
    const value = hsv.data[sampleOffset + 2];
    if (value < 20) {
      throw new Error('The selected point is too dark to sample. Click inside the 15 × 15 cm reference.');
    }

    const hueTolerance = 12;
    const neutralSample = saturation < 45;
    const lowerSaturation = neutralSample ? 0 : Math.max(35, saturation - 70);
    const upperSaturation = neutralSample
      ? Math.min(110, saturation + 65)
      : Math.min(255, saturation + 70);
    const valueTolerance = neutralSample ? 35 : 80;
    const lowerValue = Math.max(0, value - valueTolerance);
    const upperValue = Math.min(255, value + valueTolerance);
    const lowHue = hue - hueTolerance;
    const highHue = hue + hueTolerance;
    const applyHueRange = (minimumHue: number, maximumHue: number, output: Mat): void => {
      lowerBound.setTo(new cv.Scalar(minimumHue, lowerSaturation, lowerValue, 0));
      upperBound.setTo(new cv.Scalar(maximumHue, upperSaturation, upperValue, 0));
      cv.inRange(hsv, lowerBound, upperBound, output);
    };
    if (neutralSample) {
      applyHueRange(0, 179, threshold);
    } else if (lowHue < 0) {
      applyHueRange(0, highHue, threshold);
      applyHueRange(180 + lowHue, 179, hueWrap);
      cv.bitwise_or(threshold, hueWrap, threshold);
    } else if (highHue > 179) {
      applyHueRange(lowHue, 179, threshold);
      applyHueRange(0, highHue - 180, hueWrap);
      cv.bitwise_or(threshold, hueWrap, threshold);
    } else {
      applyHueRange(lowHue, highHue, threshold);
    }

    cv.morphologyEx(threshold, cleaned, cv.MORPH_CLOSE, kernel);
    cv.morphologyEx(cleaned, cleaned, cv.MORPH_OPEN, kernel);
    cv.findContours(
      cleaned,
      contours,
      hierarchy,
      cv.RETR_EXTERNAL,
      cv.CHAIN_APPROX_SIMPLE
    );

    const sample = new cv.Point(sampleX, sampleY);
    const minimumArea = source.cols * source.rows * 0.0005;
    const maximumArea = source.cols * source.rows * 0.4;
    let bestArea = 0;
    let selectedCorners: Point[] | null = null;
    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index);
      try {
        const area = cv.contourArea(contour);
        if (area < minimumArea || area > maximumArea ||
            cv.pointPolygonTest(contour, sample, false) < 0) continue;

        const corners = orderCorners(getContourPoints(cv, contour, 0.025));
        if (!corners) continue;
        const bounds = getRectangle(cv, contour);
        const aspectRatio = bounds.width / Math.max(bounds.height, 1);
        if (aspectRatio < 0.5 || aspectRatio > 2) continue;
        if (area > bestArea) {
          bestArea = area;
          selectedCorners = corners;
        }
      } finally {
        contour.delete();
      }
    }
    return selectedCorners;
  } finally {
    rgb.delete();
    hsv.delete();
    threshold.delete();
    hueWrap.delete();
    lowerBound.delete();
    upperBound.delete();
    kernel.delete();
    cleaned.delete();
    contours.delete();
    hierarchy.delete();
  }
}

function findSquareReference(
  cv: CV,
  contours: MatVector,
  sourceWidth: number,
  sourceHeight: number
): Point[] | null {
  const imageArea = sourceWidth * sourceHeight;
  const epsilonFactors = [0.015, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08];

  for (let index = 0; index < contours.size(); index += 1) {
    const contour = contours.get(index);
    try {
      const area = cv.contourArea(contour);
      if (area < imageArea * 0.001 || area > imageArea * 0.6) continue;

      for (const epsilonFactor of epsilonFactors) {
        const corners = orderCorners(getContourPoints(cv, contour, epsilonFactor));
        if (!corners) continue;

        const sideLengths = corners.map((point, cornerIndex) => {
          const next = corners[(cornerIndex + 1) % corners.length];
          return Math.hypot(next.x - point.x, next.y - point.y);
        });
        const firstSide = (sideLengths[0] + sideLengths[2]) / 2;
        const secondSide = (sideLengths[1] + sideLengths[3]) / 2;
        if (firstSide <= 0 || secondSide <= 0) continue;

        const aspectRatio = Math.max(firstSide, secondSide) /
          Math.min(firstSide, secondSide);
        if (aspectRatio >= 1 && aspectRatio <= 1.38) return corners;
      }
    } finally {
      contour.delete();
    }
  }
  return null;
}

function detectReference(
  cv: CV,
  source: Mat,
  gray: Mat,
  options: LeatherScanOptions
): ReferenceDetection | null {
  if (options.referenceMode === 'square-reference') {
    const canny = new cv.Mat();
    const cannyContours = new cv.MatVector();
    const cannyHierarchy = new cv.Mat();
    const enhanced = new cv.Mat();
    const blurred = new cv.Mat();
    const clahe = new cv.CLAHE(2, new cv.Size(8, 8));
    let corners: Point[] | null = null;
    try {
      try {
        clahe.apply(gray, enhanced);
        cv.GaussianBlur(enhanced, blurred, new cv.Size(5, 5), 0);
        cv.Canny(blurred, canny, 30, 150);
        cv.findContours(
          canny,
          cannyContours,
          cannyHierarchy,
          cv.RETR_LIST,
          cv.CHAIN_APPROX_SIMPLE
        );
        corners = findSquareReference(
          cv,
          cannyContours,
          source.cols,
          source.rows
        );
      } finally {
        canny.delete();
        cannyContours.delete();
        cannyHierarchy.delete();
      }

      if (!corners) {
        const binary = new cv.Mat();
        const contours = new cv.MatVector();
        const hierarchy = new cv.Mat();
        try {
          cv.threshold(
            blurred,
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
          corners = findSquareReference(
            cv,
            contours,
            source.cols,
            source.rows
          );
        } finally {
          binary.delete();
          contours.delete();
          hierarchy.delete();
        }
      }
    } finally {
      clahe.delete();
      enhanced.delete();
      blurred.delete();
    }

    return corners
      ? {
          corners,
          mode: 'square-reference',
          widthMM: SQUARE_REFERENCE_SIZE_MM,
          heightMM: SQUARE_REFERENCE_SIZE_MM,
        }
      : null;
  }

  if (options.referenceMode === 'color-swatch') {
    const corners = findColorSwatchReference(cv, source, options.samplePoint);
    return corners
      ? {
          corners,
          mode: 'color-swatch',
          widthMM: SQUARE_REFERENCE_SIZE_MM,
          heightMM: SQUARE_REFERENCE_SIZE_MM,
        }
      : null;
  }

  if (options.referenceMode === 'corner-markers') {
    const corners = findCornerMarkerReference(cv, source, gray);
    return corners
      ? {
          corners,
          mode: 'corner-markers',
          widthMM: options.referenceWidthMM,
          heightMM: options.referenceHeightMM,
        }
      : null;
  }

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

    let corners = findA4Reference(cv, contours, source.cols, source.rows);
    if (!corners) {
      const canny = new cv.Mat();
      const cannyContours = new cv.MatVector();
      const cannyHierarchy = new cv.Mat();
      try {
        cv.Canny(gray, canny, 30, 150);
        cv.findContours(
          canny,
          cannyContours,
          cannyHierarchy,
          cv.RETR_LIST,
          cv.CHAIN_APPROX_SIMPLE
        );
        corners = findA4Reference(cv, cannyContours, source.cols, source.rows);
      } finally {
        canny.delete();
        cannyContours.delete();
        cannyHierarchy.delete();
      }
    }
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

function getSquareReferenceScale(
  reference: ReferenceDetection
): { scaleXMMPerPixel: number; scaleYMMPerPixel: number } {
  const horizontalPixels = (
    Math.hypot(
      reference.corners[1].x - reference.corners[0].x,
      reference.corners[1].y - reference.corners[0].y
    ) +
    Math.hypot(
      reference.corners[2].x - reference.corners[3].x,
      reference.corners[2].y - reference.corners[3].y
    )
  ) / 2;
  const verticalPixels = (
    Math.hypot(
      reference.corners[2].x - reference.corners[1].x,
      reference.corners[2].y - reference.corners[1].y
    ) +
    Math.hypot(
      reference.corners[3].x - reference.corners[0].x,
      reference.corners[3].y - reference.corners[0].y
    )
  ) / 2;
  if (!(horizontalPixels > 10) || !(verticalPixels > 10)) {
    throw new Error('The detected square reference is too small to calibrate the image.');
  }

  return {
    scaleXMMPerPixel: reference.widthMM / horizontalPixels,
    scaleYMMPerPixel: reference.heightMM / verticalPixels,
  };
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
  let pixelsPerMM: number | undefined;
  let scaleXMMPerPixel = 0;
  let scaleYMMPerPixel = 0;
  let clahe: InstanceType<CV['CLAHE']> | null = null;
  const ownedMats: Array<{ delete(): void }> = [];

  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    const reference = detectReference(cv, source, gray, options);
    if (!reference) {
      throw new Error(options.referenceMode === 'corner-markers'
        ? 'Could not detect four ArUco square borders. Keep all four tags fully visible with clear contrast.'
        : options.referenceMode === 'a4'
          ? 'Could not detect an A4 reference card. Place a complete A4 card beside the hide in the same plane.'
          : options.referenceMode === 'square-reference'
            ? 'Could not detect the 15 × 15 cm square reference. Keep the complete square visible with clear edges.'
            : 'Could not detect the selected 15 × 15 cm color reference. Select a point inside its solid-colored area and keep the whole square visible.');
    }

    if (reference.mode === 'square-reference') {
      processingImage = source.clone();
      const scales = getSquareReferenceScale(reference);
      scaleXMMPerPixel = scales.scaleXMMPerPixel;
      scaleYMMPerPixel = scales.scaleYMMPerPixel;
    } else {
      const warped = warpToReference(cv, source, reference);
      processingImage = warped.image;
      pixelsPerMM = warped.pixelsPerMM;
      scaleXMMPerPixel = 1 / pixelsPerMM;
      scaleYMMPerPixel = 1 / pixelsPerMM;
    }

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
    const edgeMargin = 2;
    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index);
      try {
        const area = cv.contourArea(contour);
        const bounds = getRectangle(cv, contour);
        const touchesFrameEdge =
          bounds.x <= edgeMargin ||
          bounds.y <= edgeMargin ||
          bounds.x + bounds.width >= processingImage.cols - edgeMargin ||
          bounds.y + bounds.height >= processingImage.rows - edgeMargin;
        if (touchesFrameEdge) continue;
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
    const measurementPoints = reference.mode === 'square-reference'
      ? getContourPoints(cv, selectedContour, 0.005)
      : [];
    const measurementWidth = measurementPoints.length >= 3
      ? Math.max(...measurementPoints.map(({ x }) => x)) -
        Math.min(...measurementPoints.map(({ x }) => x))
      : bounds.width;
    const measurementHeight = measurementPoints.length >= 3
      ? Math.max(...measurementPoints.map(({ y }) => y)) -
        Math.min(...measurementPoints.map(({ y }) => y))
      : bounds.height;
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
      maskOffsetX: bounds.x,
      maskOffsetY: bounds.y,
      widthMM: measurementWidth * scaleXMMPerPixel,
      heightMM: measurementHeight * scaleYMMPerPixel,
      pixelsPerMM,
      areaMM2: largestArea * scaleXMMPerPixel * scaleYMMPerPixel,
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
