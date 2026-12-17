import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/leather-defect-mask.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const moduleExports = {};
vm.runInContext(outputText, vm.createContext({
  exports: moduleExports,
  module: { exports: moduleExports },
}), { filename: moduleUrl.href });

test('defect polygons remove covered hide pixels without mutating the source mask', () => {
  const { excludeDefectRegionsFromMask } = moduleExports;
  const source = new Uint8Array(25).fill(1);
  const region = [[
    { x: 1, y: 1 },
    { x: 4, y: 1 },
    { x: 4, y: 4 },
    { x: 1, y: 4 },
  ]];

  const result = excludeDefectRegionsFromMask(source, 5, 5, region);

  assert.equal(result.reduce((sum, pixel) => sum + pixel, 0), 16);
  assert.equal(result[2 * 5 + 2], 0);
  assert.equal(result[0], 1);
  assert.equal(source.every((pixel) => pixel === 1), true);
});

test('defect polygons are clipped to valid mask dimensions', () => {
  const { excludeDefectRegionsFromMask } = moduleExports;
  const source = new Uint8Array(9).fill(1);
  const region = [[
    { x: -2, y: -2 },
    { x: 2, y: -2 },
    { x: 2, y: 2 },
    { x: -2, y: 2 },
  ]];

  const result = excludeDefectRegionsFromMask(source, 3, 3, region);

  assert.equal(result[0], 0);
  assert.equal(result[1], 0);
  assert.equal(result[3], 0);
  assert.equal(result[4], 0);
  assert.equal(result[8], 1);
});

test('scanline filling preserves concave polygon boundaries', () => {
  const { excludeDefectRegionsFromMask } = moduleExports;
  const source = new Uint8Array(36).fill(1);
  const region = [[
    { x: 1, y: 1 },
    { x: 5, y: 1 },
    { x: 5, y: 3 },
    { x: 3, y: 3 },
    { x: 3, y: 5 },
    { x: 1, y: 5 },
  ]];

  const result = excludeDefectRegionsFromMask(source, 6, 6, region);

  assert.equal(result.reduce((sum, pixel) => sum + pixel, 0), 24);
  assert.equal(result[1 * 6 + 4], 0);
  assert.equal(result[4 * 6 + 1], 0);
  assert.equal(result[4 * 6 + 4], 1);
});

test('defect mask operation rejects inconsistent dimensions', () => {
  const { excludeDefectRegionsFromMask } = moduleExports;

  assert.throws(
    () => excludeDefectRegionsFromMask(new Uint8Array(3), 2, 2, []),
    /Leather mask dimensions are invalid/
  );
});

test('defect mask operation rejects non-finite polygon points', () => {
  const { excludeDefectRegionsFromMask } = moduleExports;

  assert.throws(
    () => excludeDefectRegionsFromMask(new Uint8Array(9).fill(1), 3, 3, [[
      { x: 0, y: 0 },
      { x: Number.NaN, y: 1 },
      { x: 2, y: 2 },
    ]]),
    /Defect polygon coordinates must be finite/
  );
});
