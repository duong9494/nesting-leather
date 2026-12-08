import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/webgpu-geometry-data.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const moduleExports = {};
const context = vm.createContext({ exports: moduleExports });
vm.runInContext(outputText, context, { filename: moduleUrl.href });

test('packs normalized vertices and bounds into the shader geometry layout', () => {
  const data = moduleExports.createGeometryUploadData([{
    w: 10,
    h: 8,
    rawVertices: [{ x: 4, y: 3 }, { x: 14, y: 3 }, { x: 9, y: 11 }],
  }]);

  assert.deepEqual(Array.from(data), [
    1,
    5, 3, 10, 8,
    0, 0, 10, 0, 5, 8,
  ]);
});

test('keeps metadata offsets correct across multiple parts', () => {
  const data = moduleExports.createGeometryUploadData([
    { w: 2, h: 2, rawVertices: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }] },
    { w: 1, h: 1, rawVertices: [{ x: 5, y: 6 }, { x: 6, y: 6 }, { x: 6, y: 7 }] },
  ]);

  assert.deepEqual(Array.from(data), [
    2,
    9, 3, 2, 2,
    15, 3, 1, 1,
    0, 0, 2, 0, 2, 2,
    0, 0, 1, 0, 1, 1,
  ]);
});

test('writes empty geometry metadata for missing or underspecified vertices', () => {
  const data = moduleExports.createGeometryUploadData([
    null,
    { w: 1, h: 1, rawVertices: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  ]);

  assert.deepEqual(Array.from(data), [
    2,
    9, 0, 0, 0,
    9, 0, 0, 0,
  ]);
});
