import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const context = vm.createContext({});
const moduleCache = new Map();
async function loadModule(moduleUrl) {
  if (moduleCache.has(moduleUrl.href)) return moduleCache.get(moduleUrl.href);
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = new vm.SourceTextModule(outputText, {
    context,
    identifier: moduleUrl.href,
  });
  moduleCache.set(moduleUrl.href, module);
  await module.link((specifier) =>
    loadModule(new URL(`${specifier}.ts`, moduleUrl))
  );
  await module.evaluate();
  return module;
}
const maskModule = await loadModule(new URL('../src/modules/sheet-mask.ts', import.meta.url));
const {
  insetSheetMask,
  resizeSheetMask,
  segmentLargestForeground,
  LEATHER_EDGE_CLEARANCE_MM,
} = maskModule.namespace;

function createMarkedHideImage(markerColor, leaveOutlineGap = false) {
  const width = 12;
  const height = 12;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels.set([35, 90, 175, 255], index * 4);
  }
  for (let y = 1; y <= 10; y += 1) {
    for (let x = 1; x <= 10; x += 1) {
      pixels.set([145, 100, 60, 255], (y * width + x) * 4);
    }
  }
  for (let x = 4; x <= 7; x += 1) {
    if (!leaveOutlineGap || x !== 5) {
      pixels.set([...markerColor, 255], (4 * width + x) * 4);
    }
    pixels.set([...markerColor, 255], (7 * width + x) * 4);
  }
  for (let y = 4; y <= 7; y += 1) {
    pixels.set([...markerColor, 255], (y * width + 4) * 4);
    pixels.set([...markerColor, 255], (y * width + 7) * 4);
  }
  return { pixels, width, height };
}

test('foreground segmentation selects the largest region and crops it to a top-down binary mask', () => {
  const width = 5;
  const height = 4;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels.set([238, 238, 238, 255], index * 4);
  }
  for (const [x, y] of [[1, 0], [2, 0], [1, 1], [4, 0]]) {
    pixels.set([80, 60, 40, 255], (y * width + x) * 4);
  }

  const source = segmentLargestForeground(pixels, width, height, 18);
  assert.equal(source.width, 2);
  assert.equal(source.height, 2);
  assert.deepEqual(Array.from(source.data), [1, 1, 1, 0]);
});

test('foreground segmentation detects a hide against a contrasting colored background', () => {
  const width = 7;
  const height = 6;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels.set([35, 90, 175, 255], index * 4);
  }
  for (const [x, y] of [[2, 2], [3, 2], [2, 3], [3, 3]]) {
    pixels.set([170, 125, 75, 255], (y * width + x) * 4);
  }

  const source = segmentLargestForeground(pixels, width, height);
  assert.equal(source.width, 2);
  assert.equal(source.height, 2);
  assert.deepEqual(Array.from(source.data), [1, 1, 1, 1]);
});

test('adaptive Lab threshold tolerates small background color variation', () => {
  const width = 11;
  const height = 9;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      pixels.set([
        230 + x * 2,
        234 + y,
        238,
        255,
      ], (y * width + x) * 4);
    }
  }
  for (let y = 3; y <= 5; y += 1) {
    for (let x = 4; x <= 6; x += 1) {
      pixels.set([125, 82, 50, 255], (y * width + x) * 4);
    }
  }

  const source = segmentLargestForeground(pixels, width, height);

  assert.equal(source.width, 3);
  assert.equal(source.height, 3);
  assert.deepEqual(Array.from(source.data), new Array(9).fill(1));
});

test('morphological cleanup closes a one-pixel hide-boundary gap', () => {
  const width = 9;
  const height = 9;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels.set([35, 90, 175, 255], index * 4);
  }
  for (let y = 2; y <= 6; y += 1) {
    for (let x = 2; x <= 6; x += 1) {
      pixels.set([145, 100, 60, 255], (y * width + x) * 4);
    }
  }
  pixels.set([35, 90, 175, 255], (2 * width + 4) * 4);

  const source = segmentLargestForeground(pixels, width, height);

  assert.equal(source.width, 5);
  assert.equal(source.height, 5);
  assert.deepEqual(Array.from(source.data), new Array(25).fill(1));
});

test('foreground segmentation excludes a closed uniform #ED1C24 outline', () => {
  for (const markerColor of [
    [237, 28, 36],
    [245, 35, 42],
    [255, 0, 0],
    [255, 0, 255],
    [0, 255, 255],
    [0, 0, 0],
  ]) {
    const { pixels, width, height } = createMarkedHideImage(markerColor);
    const source = segmentLargestForeground(pixels, width, height);

    const shouldExclude = markerColor[0] === 237 ||
      markerColor[0] === 245;
    assert.equal(
      source.excludedRegionCount,
      shouldExclude ? 1 : 0,
      `marker ${JSON.stringify(markerColor)}`
    );
    assert.equal(source.data[1 * 10 + 1], 1);
    assert.equal(source.data[4 * 10 + 4], shouldExclude ? 0 : 1);
  }
});

test('foreground segmentation preserves enclosed areas outlined by mixed hide pigments', () => {
  const { pixels, width, height } = createMarkedHideImage([237, 28, 36]);
  const outline = [
    [4, 4], [5, 4], [6, 4], [7, 4],
    [4, 5], [7, 5],
    [4, 6], [7, 6],
    [4, 7], [5, 7], [6, 7], [7, 7],
  ];
  for (let index = 0; index < outline.length; index += 2) {
    const [x, y] = outline[index];
    pixels.set([180, 55, 45, 255], (y * width + x) * 4);
  }

  const source = segmentLargestForeground(pixels, width, height);
  assert.equal(source.excludedRegionCount, 0);
  assert.equal(source.data[4 * 10 + 4], 1);
  assert.equal(source.data[3 * 10 + 3], 1);
});

test('foreground segmentation leaves areas behind open outlines included', () => {
  const { pixels, width, height } = createMarkedHideImage([237, 28, 36], true);
  const source = segmentLargestForeground(pixels, width, height);

  assert.equal(source.excludedRegionCount, 0);
  assert.equal(source.data[4 * 10 + 4], 1);
});

test('mask resizing preserves the normalized hide boundary', () => {
  const resized = resizeSheetMask({
    data: new Uint8Array([1, 0, 0, 1]),
    width: 2,
    height: 2,
  }, 4, 4);

  assert.deepEqual(Array.from(resized), [
    1, 1, 0, 0,
    1, 1, 0, 0,
    0, 0, 1, 1,
    0, 0, 1, 1,
  ]);
});

test('mask inset keeps a conservative Euclidean clearance from the hide boundary', () => {
  const mask = new Uint8Array(12 * 12).fill(1);
  const inset = insetSheetMask(mask, 12, 12, 2);

  assert.equal(inset[6 * 12], 0);
  assert.equal(inset[6 * 12 + 1], 0);
  assert.equal(inset[6 * 12 + 2], 1);
  assert.equal(inset[6 * 12 + 6], 1);
  assert.equal(mask[6 * 12], 1);
});

test('configured leather edge clearance excludes the outer mask row at nesting resolution', () => {
  const width = 40;
  const height = 40;
  const pixelsPerMM = 256 / 6000;
  const mask = new Uint8Array(width * height).fill(1);
  const inset = insetSheetMask(
    mask,
    width,
    height,
    LEATHER_EDGE_CLEARANCE_MM * pixelsPerMM
  );

  assert.equal(inset[20 * width], 0);
  assert.equal(inset[20 * width + 1], 1);
});

test('mask inset also respects concave silhouette edges', () => {
  const width = 12;
  const height = 12;
  const mask = new Uint8Array(width * height).fill(1);
  for (let y = 0; y < 6; y += 1) mask[y * width + 5] = 0;
  const inset = insetSheetMask(mask, width, height, 2);

  assert.equal(inset[3 * width + 7], 0);
  assert.equal(inset[3 * width + 9], 1);
});

test('foreground segmentation returns null if the image contains only background', () => {
  assert.equal(
    segmentLargestForeground(new Uint8ClampedArray([255, 255, 255, 255]), 1, 1),
    null
  );
});
