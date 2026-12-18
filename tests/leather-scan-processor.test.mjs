import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const processorUrl = new URL('../src/modules/leather-scan-processor.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(processorUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const processorModule = { exports: {} };
vm.runInContext(outputText, vm.createContext({
  exports: processorModule.exports,
  module: processorModule,
}), { filename: processorUrl.href });

const cvModule = require('@techstark/opencv-js');
const cvReady = await new Promise((resolve) =>
  cvModule.then((runtime) => resolve({ runtime }))
);
const cv = cvReady.runtime;
const {
  evaluateCornerMarkerAlignment,
  inspectCornerMarkerAlignment,
  processLeatherImage,
} = processorModule.exports;

function createSyntheticHideImage() {
  const width = 500;
  const height = 700;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = 245;
    pixels[offset + 1] = 245;
    pixels[offset + 2] = 245;
    pixels[offset + 3] = 255;
  }

  const fillRect = (left, top, rectWidth, rectHeight, value) => {
    for (let y = top; y < top + rectHeight; y += 1) {
      for (let x = left; x < left + rectWidth; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = value;
        pixels[offset + 1] = value;
        pixels[offset + 2] = value;
      }
    }
  };
  const drawArUcoTag = (left, top, size) => {
    fillRect(left, top, size, size, 0);
    const border = 6;
    const innerSize = size - border * 2;
    fillRect(left + border, top + border, innerSize, innerSize, 245);
    const bits = [
      [1, 0, 0, 1],
      [0, 1, 1, 0],
      [1, 1, 0, 0],
      [0, 0, 1, 1],
    ];
    for (let row = 0; row < bits.length; row += 1) {
      for (let column = 0; column < bits[row].length; column += 1) {
        if (!bits[row][column]) continue;
        const x1 = left + border + Math.floor(column * innerSize / 4);
        const x2 = left + border + Math.floor((column + 1) * innerSize / 4);
        const y1 = top + border + Math.floor(row * innerSize / 4);
        const y2 = top + border + Math.floor((row + 1) * innerSize / 4);
        fillRect(x1, y1, x2 - x1, y2 - y1, 0);
      }
    }
  };
  for (const [x, y] of [[25, 25], [440, 25], [440, 640], [25, 640]]) {
    drawArUcoTag(x, y, 35);
  }

  const polygon = [
    [120, 180],
    [240, 150],
    [350, 205],
    [375, 340],
    [310, 480],
    [170, 450],
    [105, 330],
  ];
  for (let y = 150; y <= 480; y += 1) {
    for (let x = 100; x <= 380; x += 1) {
      let inside = false;
      for (let index = 0, previous = polygon.length - 1;
        index < polygon.length;
        previous = index, index += 1) {
        const [currentX, currentY] = polygon[index];
        const [previousX, previousY] = polygon[previous];
        const crosses = (currentY > y) !== (previousY > y) &&
          x < ((previousX - currentX) * (y - currentY)) /
            (previousY - currentY) + currentX;
        if (crosses) inside = !inside;
      }
      if (inside) {
        const offset = (y * width + x) * 4;
        pixels[offset] = 95;
        pixels[offset + 1] = 48;
        pixels[offset + 2] = 22;
      }
    }
  }
  return { pixels, width, height };
}

function createSyntheticA4Image() {
  const width = 600;
  const height = 700;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = 245;
    pixels[offset + 1] = 245;
    pixels[offset + 2] = 245;
    pixels[offset + 3] = 255;
  }
  const fillRect = (left, top, rectWidth, rectHeight, value) => {
    for (let y = top; y < top + rectHeight; y += 1) {
      for (let x = left; x < left + rectWidth; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = value;
        pixels[offset + 1] = value;
        pixels[offset + 2] = value;
      }
    }
  };
  fillRect(40, 30, 520, 640, 30);
  fillRect(150, 120, 300, 420, 245);
  return { pixels, width, height };
}

function createSyntheticColorReferenceImage(swatchColor = [20, 190, 55]) {
  const width = 500;
  const height = 700;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = 245;
    pixels[offset + 1] = 245;
    pixels[offset + 2] = 245;
    pixels[offset + 3] = 255;
  }

  const fillRect = (left, top, rectWidth, rectHeight, color) => {
    for (let y = top; y < top + rectHeight; y += 1) {
      for (let x = left; x < left + rectWidth; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
      }
    }
  };
  fillRect(40, 40, 100, 100, swatchColor);
  fillRect(175, 200, 220, 280, [90, 45, 20]);
  return { pixels, width, height };
}

function createSyntheticNearFrameHideImage() {
  const width = 500;
  const height = 700;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels[offset] = 220;
    pixels[offset + 1] = 220;
    pixels[offset + 2] = 220;
    pixels[offset + 3] = 255;
  }
  const fillRect = (left, top, rectWidth, rectHeight, value) => {
    for (let y = top; y < top + rectHeight; y += 1) {
      for (let x = left; x < left + rectWidth; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = value;
        pixels[offset + 1] = value;
        pixels[offset + 2] = value;
      }
    }
  };
  fillRect(5, 5, width - 10, height - 10, 25);
  fillRect(175, 275, 150, 150, 245);
  return { pixels, width, height };
}

function addPerspective(image) {
  const source = new cv.Mat(image.height, image.width, cv.CV_8UC4);
  source.data.set(image.pixels);
  const sourceCorners = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0, 0,
    image.width - 1, 0,
    image.width - 1, image.height - 1,
    0, image.height - 1,
  ]);
  const destinationCorners = cv.matFromArray(4, 1, cv.CV_32FC2, [
    80, 10,
    430, 150,
    490, 650,
    10, 550,
  ]);
  const transform = cv.getPerspectiveTransform(sourceCorners, destinationCorners);
  const warped = new cv.Mat();
  try {
    cv.warpPerspective(
      source,
      warped,
      transform,
      new cv.Size(image.width, image.height),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(245, 245, 245, 255)
    );
    return {
      pixels: new Uint8ClampedArray(warped.data),
      width: warped.cols,
      height: warped.rows,
    };
  } finally {
    source.delete();
    sourceCorners.delete();
    destinationCorners.delete();
    transform.delete();
    warped.delete();
  }
}

function rotateImage(image, angleDegrees) {
  const source = new cv.Mat(image.height, image.width, cv.CV_8UC4);
  source.data.set(image.pixels);
  const outputWidth = 900;
  const outputHeight = 900;
  const center = new cv.Point(image.width / 2, image.height / 2);
  const transform = cv.getRotationMatrix2D(center, angleDegrees, 1);
  const matrix = transform.data64F;
  matrix[2] += outputWidth / 2 - center.x;
  matrix[5] += outputHeight / 2 - center.y;
  const rotated = new cv.Mat();
  try {
    cv.warpAffine(
      source,
      rotated,
      transform,
      new cv.Size(outputWidth, outputHeight),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(182, 170, 158, 255)
    );
    return {
      pixels: new Uint8ClampedArray(rotated.data),
      width: rotated.cols,
      height: rotated.rows,
    };
  } finally {
    source.delete();
    transform.delete();
    rotated.delete();
  }
}

function createSyntheticNeutralReferenceImage() {
  const width = 500;
  const height = 700;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const inHide = x >= 30 && x < 470 && y >= 20 && y < 680;
      const shade = inHide ? 35 : 170;
      pixels[offset] = inHide ? shade : shade + 12;
      pixels[offset + 1] = shade;
      pixels[offset + 2] = inHide ? shade : shade - 12;
      pixels[offset + 3] = 255;
    }
  }
  for (let y = 260; y < 360; y += 1) {
    for (let x = 200; x < 300; x += 1) {
      const offset = (y * width + x) * 4;
      pixels[offset] = 245;
      pixels[offset + 1] = 245;
      pixels[offset + 2] = 245;
    }
  }
  return { pixels, width, height };
}

test('live ArUco alignment accepts a square marker frame and requests larger markers when needed', () => {
  const image = createSyntheticHideImage();
  const alignment = inspectCornerMarkerAlignment(
    cv,
    image.pixels,
    image.width,
    image.height
  );
  assert.equal(alignment.state, 'aligned');
  assert.equal(alignment.corners.length, 4);

  const tooSmall = evaluateCornerMarkerAlignment(
    [
      { x: 10, y: 10 },
      { x: 110, y: 10 },
      { x: 110, y: 110 },
      { x: 10, y: 110 },
    ],
    500,
    500
  );
  assert.equal(tooSmall.state, 'too-small');

  const tilted = evaluateCornerMarkerAlignment(
    [
      { x: 50, y: 50 },
      { x: 450, y: 50 },
      { x: 350, y: 350 },
      { x: 150, y: 350 },
    ],
    500,
    500
  );
  assert.equal(tilted.state, 'adjusting');
});

test('OpenCV detects ArUco outer borders despite internal code cells', () => {
  const image = createSyntheticHideImage();
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'corner-markers',
      referenceWidthMM: 210,
      referenceHeightMM: 300,
      foregroundPolarity: 'dark',
    }
  );

  assert.ok(result.maskWidth > 0);
  assert.ok(result.maskHeight > 0);
  assert.ok(result.maskOffsetX >= 0);
  assert.ok(result.maskOffsetY >= 0);
  assert.ok(result.maskOffsetX + result.maskWidth <= result.previewWidth);
  assert.ok(result.maskOffsetY + result.maskHeight <= result.previewHeight);
  assert.ok(result.widthMM > 0 && result.widthMM < 210);
  assert.ok(result.heightMM > 0 && result.heightMM < 300);
  assert.ok(result.areaMM2 > 0);
  assert.equal(result.mask.length, result.maskWidth * result.maskHeight);
  assert.equal(result.mask.some((pixel) => pixel === 1), true);
  assert.equal(result.mask.some((pixel) => pixel === 0), true);
  assert.equal(result.previewPixels.length, result.previewWidth * result.previewHeight * 4);
});

test('OpenCV detects a 15 cm square reference geometrically without a color sample', () => {
  const image = createSyntheticColorReferenceImage();
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'square-reference',
      foregroundPolarity: 'dark',
    }
  );

  assert.equal(result.referenceMode, 'square-reference');
  assert.equal(result.pixelsPerMM, 2);
  assert.ok(result.widthMM > 150 && result.widthMM < 450);
  assert.ok(result.heightMM > 150 && result.heightMM < 500);
  assert.ok(result.areaMM2 > 0);
  assert.equal(result.mask.length, result.maskWidth * result.maskHeight);
});

test('square-reference calibration corrects perspective across the leather outline', () => {
  const image = createSyntheticColorReferenceImage();
  const options = {
    referenceMode: 'square-reference',
    foregroundPolarity: 'dark',
  };
  const flatResult = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    options
  );
  const perspectiveImage = addPerspective(image);
  const perspectiveResult = processLeatherImage(
    cv,
    perspectiveImage.pixels,
    perspectiveImage.width,
    perspectiveImage.height,
    options
  );

  assert.ok(Math.abs(perspectiveResult.widthMM - flatResult.widthMM) < 6);
  assert.ok(Math.abs(perspectiveResult.heightMM - flatResult.heightMM) < 6);
});

test('square reference inside a hide preserves the complete hide outline when warped', () => {
  const image = createSyntheticNeutralReferenceImage();
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'square-reference',
      foregroundPolarity: 'dark',
    }
  );

  assert.ok(result.widthMM > 600 && result.widthMM < 750);
  assert.ok(result.heightMM > 900 && result.heightMM < 1100);
  assert.ok(result.maskWidth > 1000);
  assert.ok(result.maskHeight > 1500);
  let redOutlinePixels = 0;
  for (let index = 0; index < result.previewPixels.length; index += 4) {
    if (result.previewPixels[index] > 200 &&
        result.previewPixels[index + 1] < 80 &&
        result.previewPixels[index + 2] < 80) {
      redOutlinePixels += 1;
    }
  }
  assert.ok(redOutlinePixels > 0);
});

test('square-reference aligns a rotated hide with the vertical grid axis', () => {
  const image = rotateImage(createSyntheticNeutralReferenceImage(), 70);
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'square-reference',
      foregroundPolarity: 'dark',
    }
  );

  assert.ok(result.maskWidth < result.maskHeight);
  assert.ok(result.widthMM < result.heightMM);
  assert.ok(Math.abs(result.maskWidth - result.widthMM * result.pixelsPerMM) < 3);
  assert.ok(Math.abs(result.maskHeight - result.heightMM * result.pixelsPerMM) < 3);
});

test('square-reference detects a hide that nearly fills the image frame', () => {
  const image = createSyntheticNearFrameHideImage();
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'square-reference',
      foregroundPolarity: 'dark',
    }
  );

  assert.ok(result.widthMM > 450);
  assert.ok(result.heightMM > 650);
});

test('OpenCV color threshold handles a reference whose hue wraps around zero', () => {
  const image = createSyntheticColorReferenceImage([220, 20, 30]);
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'color-swatch',
      samplePoint: { x: 0.18, y: 0.13 },
      foregroundPolarity: 'dark',
    }
  );

  assert.equal(result.referenceMode, 'color-swatch');
  assert.ok(result.areaMM2 > 0);
});

test('OpenCV calibrates from a neutral white square inside a dark leather hide', () => {
  const image = createSyntheticNeutralReferenceImage();
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'color-swatch',
      samplePoint: { x: 0.5, y: 0.44 },
      foregroundPolarity: 'dark',
    }
  );

  assert.equal(result.referenceMode, 'color-swatch');
  assert.ok(result.widthMM > 600 && result.widthMM < 750);
  assert.ok(result.heightMM > 900 && result.heightMM < 1100);
  assert.ok(result.areaMM2 > 0);
});

test('OpenCV corrects perspective and calibrates against an A4 reference', () => {
  const image = createSyntheticA4Image();
  const result = processLeatherImage(
    cv,
    image.pixels,
    image.width,
    image.height,
    {
      referenceMode: 'a4',
      foregroundPolarity: 'dark',
    }
  );

  assert.equal(result.referenceMode, 'a4');
  assert.ok(result.widthMM > 297);
  assert.ok(result.heightMM > 297);
  assert.ok(result.previewWidth > 420);
  assert.ok(result.areaMM2 > 0);
  const centerX = Math.floor(result.maskWidth / 2);
  for (let y = 1; y < result.maskHeight - 1; y += 1) {
    assert.equal(result.mask[y * result.maskWidth + centerX], 1);
  }
});

test('OpenCV reports missing calibration markers rather than guessing scale', () => {
  const width = 120;
  const height = 160;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);

  assert.throws(
    () => processLeatherImage(
      cv,
      pixels,
      width,
      height,
      {
        referenceMode: 'corner-markers',
        referenceWidthMM: 210,
        referenceHeightMM: 297,
        foregroundPolarity: 'dark',
      }
    ),
    /Could not detect four ArUco square borders/
  );
});
