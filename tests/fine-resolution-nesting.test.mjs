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
const sheetMaskGeometry = compileCommonJs('../src/modules/sheet-mask-geometry.ts');
const sheetMask = compileCommonJs('../src/modules/sheet-mask.ts', {
  './sheet-mask-geometry': sheetMaskGeometry,
});

function createHarness(placements) {
  const calls = {
    init: [],
    preparedParts: null,
    preparedMaskHeight: null,
    sheet: null,
    nested: [],
    reinit: [],
    rasterizations: [],
  };
  const gpu = {
    initWebGPU: async (width, height) => {
      calls.init.push([width, height]);
      return { device: {}, pipelines: {} };
    },
    preparePartBuffers: async (_device, _pipelines, parts, maskHeight) => {
      calls.preparedParts = parts;
      calls.preparedMaskHeight = maskHeight;
    },
    beginSheetOnGPU: (...args) => {
      calls.sheet = args;
    },
    readSheetPlacements: async () => placements,
    reinitSheetBuffer: (width, height) => calls.reinit.push([width, height]),
  };
  const webgpuNesting = {
    collectActivePartWordCoordinates: (_rows, _stride, _height) => new Uint32Array([0]),
    createPartBitRows: (part) => new Uint32Array(part.w * part.h),
    nestOnePart: (...args) => calls.nested.push(args),
  };
  const nesting = compileCommonJs('../src/modules/fine-resolution-nesting.ts', {
    './json-rasterizer': {
      rasterizeJsonPiece(part, rotation) {
        calls.rasterizations.push({ part, rotation });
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
    './webgpu-genetic-engine': webgpuNesting,
    './webgpu-buffer-pool': gpu,
    './sheet-mask': sheetMask,
  });
  return { calls, nesting };
}

function createConfig(widthMM, heightMM, sheetMaskSource) {
  return {
    CURRENT_SCALE: 1,
    paddingMM: 3,
    widthPX: Math.ceil(widthMM),
    heightPX: Math.ceil(heightMM),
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

test('fine-resolution refinement delegates placement and spacing to WebGPU', async () => {
  const harness = createHarness([
    { x: 0, y: 0, placed: true },
    { x: 3, y: 0, placed: true },
  ]);
  const result = await harness.nesting.refineNestingAtFineResolution({
    chromosome: [
      { part: createPart('first'), rotation: 0 },
      { part: createPart('second'), rotation: 0 },
    ],
    configProps: createConfig(18, 6),
    sheetEdgeClearanceMM: 0,
    partSpacingMM: 3,
  });

  assert.deepEqual(harness.calls.init, [[6, 2]]);
  assert.deepEqual(harness.calls.reinit, [[18, 6]]);
  assert.equal(harness.calls.nested.length, 2);
  assert.equal(harness.calls.nested[0][7].partClearancePX, 1);
  assert.equal(result.totalPlaced, 2);
  const first = result.parts[0];
  const second = result.parts[1];
  const gapMM = second.x - first.x - first.w;
  assert.ok(Math.abs(gapMM - 3) < 1e-8);
});

test('fine-resolution refinement uploads the inset high-resolution mask to WebGPU', async () => {
  const mask = new Uint8Array(10 * 10);
  for (let y = 0; y < 10; y += 1) {
    for (let x = 4; x < 10; x += 1) mask[y * 10 + x] = 1;
  }
  const harness = createHarness([{ x: 5, y: 1, placed: true }]);
  const result = await harness.nesting.refineNestingAtFineResolution({
    chromosome: [{ part: createPart('masked'), rotation: 0 }],
    configProps: {
      ...createConfig(30, 30, { data: mask, width: 10, height: 10 }),
      sheetMaskInsetMM: 3,
    },
    sheetEdgeClearanceMM: 0,
    partSpacingMM: 0,
  });

  assert.equal(result.totalPlaced, 1);
  assert.equal(harness.calls.preparedMaskHeight, 10);
  assert.equal(harness.calls.sheet[3].length, 10 * 10);
  assert.equal(harness.calls.sheet[3][0], 0);
  assert.equal(harness.calls.nested[0][7].sheetPaddingPX, 0);
});

test('fine-resolution raster variants are reused across finalist refinements', async () => {
  const harness = createHarness([
    { x: 0, y: 0, placed: true },
  ]);
  const part = createPart('cached');
  const rasterizedPartCache = new Map();
  const options = {
    chromosome: [{ part, rotation: 0 }],
    configProps: createConfig(18, 6),
    sheetEdgeClearanceMM: 0,
    partSpacingMM: 0,
    rasterizedPartCache,
  };

  await harness.nesting.refineNestingAtFineResolution(options);
  await harness.nesting.refineNestingAtFineResolution(options);

  assert.equal(harness.calls.rasterizations.length, 1);
});
