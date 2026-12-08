import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/webgpu-sheet-mask.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const maskModule = new vm.SourceTextModule(outputText, {
  context: vm.createContext({}),
  identifier: moduleUrl.href,
});
await maskModule.link(() => {
  throw new Error('The WebGPU mask helper should not import runtime modules.');
});
await maskModule.evaluate();
const { createWebGpuSheetMaskWords } = maskModule.namespace;

test('packs valid hide pixels into sheet-row bitsets across 32-bit boundaries', () => {
  const mask = new Uint8Array(35 * 2);
  for (const x of [0, 31, 32, 34]) mask[x] = 1;
  mask[35 + 34] = 1;

  const words = createWebGpuSheetMaskWords(mask, 35, 2, 2);

  assert.deepEqual(Array.from(words), [0x80000001, 5, 0, 4]);
});

test('rejects masks whose dimensions do not match the sheet bitset', () => {
  assert.throws(
    () => createWebGpuSheetMaskWords(new Uint8Array(3), 2, 2, 1),
    /dimensions are invalid/
  );
});
