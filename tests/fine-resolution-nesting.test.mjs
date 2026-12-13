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
    require: (specifier) => {
      assert(specifier in dependencies, `Unexpected import: ${specifier}`);
      return dependencies[specifier];
    },
    setTimeout,
  }), { filename: moduleUrl.href });
  return module.exports;
}

const geneticHelpers = compileCommonJs('../src/modules/grid-collision-genetic-helpers.ts');
const sheetMaskGeometry = compileCommonJs('../src/modules/sheet-mask-geometry.ts');
const sheetMask = compileCommonJs('../src/modules/sheet-mask.ts', {
  './sheet-mask-geometry': sheetMaskGeometry,
});
const nesting = compileCommonJs('../src/modules/fine-resolution-nesting.ts', {
  './json-rasterizer': {
    rasterizeJsonPiece(part, rotation) {
      const { width, height, grid } = part.fineRaster;
      return {
        w: width,
        h: height,
        grid: Uint32Array.from(grid),
        area: grid.reduce((total, pixel) => total + pixel, 0),
        rotation,
        rotationCenter: { x: 0, y: 0 },
        rawVertices: [],
        previewEntities: [],
      };
    },
  },
  './grid-collision-genetic-helpers': geneticHelpers,
  './sheet-mask': sheetMask,
});

function createConfig(widthMM, heightMM, sheetMaskSource) {
  return {
    CURRENT_SCALE: 0.1,
    paddingMM: 3,
    widthPX: Math.ceil(widthMM * 0.1),
    heightPX: Math.ceil(heightMM * 0.1),
    sheetWidthMM: widthMM,
    sheetHeightMM: heightMM,
    sheetMaskSource,
  };
}

function createPart(uid, width = 2, height = 1) {
  return {
    uid,
    fineRaster: {
      width,
      height,
      grid: new Array(width * height).fill(1),
    },
  };
}

test('fine-resolution refinement preserves configured part spacing at 3 mm per pixel', async () => {
  const result = await nesting.refineNestingAtFineResolution({
    chromosome: [
      { part: createPart('first'), rotation: 0 },
      { part: createPart('second'), rotation: 0 },
    ],
    coarsePlacements: [],
    configProps: createConfig(18, 6),
    sheetEdgeClearanceMM: 0,
    partSpacingMM: 3,
  });

  assert.equal(result.totalPlaced, 2);
  const first = result.parts[0];
  const second = result.parts[1];
  const gapMM = (second.x - first.x - first.w) / 0.1;
  assert.ok(gapMM >= 3, `Expected at least 3 mm spacing, got ${gapMM} mm`);
});

test('fine-resolution refinement uses the high-resolution mask and nearby coarse placement hints', async () => {
  const mask = new Uint8Array(10 * 10);
  for (let y = 0; y < 10; y += 1) {
    for (let x = 4; x < 10; x += 1) mask[y * 10 + x] = 1;
  }
  const result = await nesting.refineNestingAtFineResolution({
    chromosome: [{ part: createPart('masked'), rotation: 0 }],
    coarsePlacements: [{ x: 2, y: 0.6, placed: true }],
    configProps: {
      ...createConfig(30, 30, { data: mask, width: 10, height: 10 }),
      sheetMaskInsetMM: 3,
    },
    sheetEdgeClearanceMM: 0,
    partSpacingMM: 0,
  });

  assert.equal(result.totalPlaced, 1);
  assert.ok(Math.abs(result.parts[0].x / 0.1 - 15) < 1e-8);
  assert.ok(Math.abs(result.parts[0].y / 0.1 - 3) < 1e-8);
});
