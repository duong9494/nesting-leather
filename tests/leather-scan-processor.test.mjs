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
  assert.equal(result.pixelsPerMM, undefined);
  assert.ok(result.widthMM > 150 && result.widthMM < 450);
  assert.ok(result.heightMM > 150 && result.heightMM < 500);
  assert.ok(result.areaMM2 > 0);
  assert.equal(result.mask.length, result.maskWidth * result.maskHeight);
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
