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
  LEATHER_EDGE_CLEARANCE_MM,
} = maskModule.namespace;

test('mask resizing preserves the normalized mobile-provided boundary', () => {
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

test('mask inset respects concave silhouette edges', () => {
  const width = 12;
  const height = 12;
  const mask = new Uint8Array(width * height).fill(1);
  for (let y = 0; y < 6; y += 1) mask[y * width + 5] = 0;
  const inset = insetSheetMask(mask, width, height, 2);

  assert.equal(inset[3 * width + 7], 0);
  assert.equal(inset[3 * width + 9], 1);
});

test('mask resizing rejects invalid dimensions', () => {
  assert.throws(() => resizeSheetMask({
    data: new Uint8Array([1]),
    width: 0,
    height: 1,
  }, 2, 2), /source sheet mask dimensions are invalid/);
  assert.throws(() => resizeSheetMask({
    data: new Uint8Array([1]),
    width: 1,
    height: 1,
  }, 0, 2), /target sheet mask dimensions are invalid/);
});

test('mask resizing accepts dimensions matching pixel-per-millimeter calibration', () => {
  const resized = resizeSheetMask({
    data: new Uint8Array(40 * 20).fill(1),
    width: 40,
    height: 20,
    widthMM: 20,
    heightMM: 10,
    pixelsPerMM: 2,
  }, 20, 10);

  assert.equal(resized.length, 20 * 10);
  assert.ok(resized.every((pixel) => pixel === 1));
});

test('mask resizing does not assume one pixel per millimeter without a calibration scale', () => {
  const resized = resizeSheetMask({
    data: new Uint8Array(20 * 10).fill(1),
    width: 20,
    height: 10,
    widthMM: 40,
    heightMM: 10,
  }, 20, 10);

  assert.equal(resized.length, 20 * 10);
  assert.ok(resized.every((pixel) => pixel === 1));
});

test('mask resizing rejects an invalid pixel-per-millimeter scale', () => {
  assert.throws(() => resizeSheetMask({
    data: new Uint8Array([1]),
    width: 1,
    height: 1,
    pixelsPerMM: 0,
  }, 1, 1), /pixel scale is invalid/);
});

test('mask resizing validates calibrated source dimensions', () => {
  assert.throws(() => resizeSheetMask({
    data: new Uint8Array(20 * 10),
    width: 20,
    height: 10,
    widthMM: 40,
    heightMM: 10,
    pixelsPerMM: 1,
  }, 40, 10), /does not match its millimeter calibration/);
});
