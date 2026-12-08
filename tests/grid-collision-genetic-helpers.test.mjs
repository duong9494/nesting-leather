import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const helperUrl = new URL('../src/modules/grid-collision-genetic-helpers.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(helperUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const module = { exports: {} };
vm.runInContext(outputText, vm.createContext({
  exports: module.exports,
  module,
}), { filename: helperUrl.href });

test('mask-aware fitness prefers layouts that use less hide for the same pattern area', () => {
  const { calculateSheetMaskFitness, createSheetMaskAreaPrefix } = module.exports;
  const sheetMask = new Uint8Array(10 * 40).fill(1);
  const maskAreaByRow = createSheetMaskAreaPrefix(sheetMask, 10, 40);
  const part = { x: 0, y: 10, w: 10, h: 2, area: 20 };
  const compact = calculateSheetMaskFitness([part], maskAreaByRow);
  const taller = calculateSheetMaskFitness(
    [{ ...part, y: 30 }],
    maskAreaByRow
  );

  assert(compact > taller);
});
