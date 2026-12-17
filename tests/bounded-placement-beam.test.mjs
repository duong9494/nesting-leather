import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function compileCommonJs(path, dependencies = {}) {
  const moduleUrl = new URL(path, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  const module = { exports };
  vm.runInContext(outputText, vm.createContext({
    exports,
    module,
    setTimeout,
    require: (specifier) => {
      assert(specifier in dependencies, `Unexpected import: ${specifier}`);
      return dependencies[specifier];
    },
  }), { filename: moduleUrl.href });
  return module.exports;
}

const geneticHelpers = compileCommonJs('../src/modules/grid-collision-genetic-helpers.ts');
const beam = compileCommonJs('../src/modules/bounded-placement-beam.ts', {
  './grid-collision-genetic-helpers': geneticHelpers,
});

function createPart(uid, width, height, occupiedPixels) {
  const grid = new Uint32Array(width * height);
  for (const [x, y] of occupiedPixels) grid[y * width + x] = 1;
  return {
    uid,
    w: width,
    h: height,
    area: occupiedPixels.length,
    grid,
    rotation: 0,
    rawVertices: [],
    previewEntities: [],
  };
}

test('bounded beam retains an alternate placement that completes a masked layout', async () => {
  const sheetMask = Uint8Array.from([
    1, 1, 1,
    1, 1, 0,
  ]);
  const first = createPart('horizontal', 2, 1, [[0, 0], [1, 0]]);
  const second = createPart('vertical', 1, 2, [[0, 0], [0, 1]]);

  const result = await beam.runBoundedPlacementBeam({
    entries: [
      { part: first, rasterizedPart: first },
      { part: second, rasterizedPart: second },
    ],
    width: 3,
    height: 2,
    sheetPaddingPX: 0,
    partClearancePX: 0,
    sheetMask,
  });

  assert.equal(result.totalPlaced, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.parts.map(({ uid, x, y }) => ({ uid, x, y })))),
    [
      { uid: 'horizontal', x: 1, y: 0 },
      { uid: 'vertical', x: 0, y: 0 },
    ]
  );
});

test('bounded beam enforces part clearance between placed shapes', async () => {
  const first = createPart('first', 1, 1, [[0, 0]]);
  const second = createPart('second', 1, 1, [[0, 0]]);

  const result = await beam.runBoundedPlacementBeam({
    entries: [
      { part: first, rasterizedPart: first },
      { part: second, rasterizedPart: second },
    ],
    width: 3,
    height: 1,
    sheetPaddingPX: 0,
    partClearancePX: 1,
  });

  assert.equal(result.totalPlaced, 2);
  assert.equal(Math.abs(result.parts[0].x - result.parts[1].x), 2);
});

test('bounded beam checks mask and occupancy across 32-bit word boundaries', async () => {
  const first = createPart(
    'wide',
    31,
    1,
    Array.from({ length: 31 }, (_, x) => [x, 0])
  );
  const second = createPart('edge', 4, 1, [[0, 0], [1, 0], [2, 0], [3, 0]]);
  const sheetMask = new Uint8Array(35).fill(1);

  const result = await beam.runBoundedPlacementBeam({
    entries: [
      { part: first, rasterizedPart: first },
      { part: second, rasterizedPart: second },
    ],
    width: 35,
    height: 1,
    sheetPaddingPX: 0,
    partClearancePX: 0,
    sheetMask,
  });

  assert.equal(result.totalPlaced, 2);
  assert.equal(result.parts[0].x, 0);
  assert.equal(result.parts[1].x, 31);
});

test('bounded beam returns null when cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  const part = createPart('part', 1, 1, [[0, 0]]);
  const result = await beam.runBoundedPlacementBeam({
    entries: [{ part, rasterizedPart: part }],
    width: 1,
    height: 1,
    sheetPaddingPX: 0,
    partClearancePX: 0,
    signal: controller.signal,
  });

  assert.equal(result, null);
});
