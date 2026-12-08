import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadGeometryCleaner() {
  const moduleUrl = new URL('../src/modules/geometry-cleaner.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const moduleExports = {};
  const module = { exports: moduleExports };
  vm.runInNewContext(outputText, { exports: moduleExports, module }, {
    filename: moduleUrl.href,
  });
  return module.exports.cleanPolygonVertices;
}

test('removes adjacent and closing vertices within the configured tolerance', async () => {
  const cleanPolygonVertices = await loadGeometryCleaner();
  const vertices = [
    { x: 0, y: 0 },
    { x: 0.01, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 2 },
    { x: 0.01, y: 0.01 },
  ];

  assert.deepEqual(
    JSON.parse(JSON.stringify(cleanPolygonVertices(vertices, 0.05))),
    [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }]
  );
});

test('returns no polygon when fewer than three vertices are provided', async () => {
  const cleanPolygonVertices = await loadGeometryCleaner();

  assert.equal(cleanPolygonVertices(null).length, 0);
  assert.equal(cleanPolygonVertices([{ x: 0, y: 0 }, { x: 1, y: 1 }]).length, 0);
});
