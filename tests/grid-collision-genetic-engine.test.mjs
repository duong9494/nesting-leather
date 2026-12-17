import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const engineUrl = new URL('../src/modules/grid-collision-genetic-engine.ts', import.meta.url);
const engineContext = vm.createContext({ setTimeout });
const calls = {
  rasterizations: [],
  preparedParts: [],
  sheetMasks: [],
  nestAttempts: [],
  nestingOptions: [],
  previews: [],
  refinements: [],
  beamSearches: [],
  onRefine: null,
};
const { outputText } = ts.transpileModule(readFileSync(engineUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const engineModule = new vm.SourceTextModule(outputText, {
  context: engineContext,
  identifier: engineUrl.href,
});

await engineModule.link((specifier) => {
  if (specifier === './json-rasterizer') {
    return new vm.SyntheticModule(['rasterizeJsonPiece'], function initializeRasterizerMock() {
      this.setExport('rasterizeJsonPiece', (part, rotation) => {
        calls.rasterizations.push({ uid: part.uid, rotation });
        return {
          uid: part.uid,
          grid: {},
          w: part.rasterWidth ?? (rotation === 90 || rotation === 270 ? 8 : 12),
          h: part.rasterHeight ?? (rotation === 90 || rotation === 270 ? 12 : 8),
          area: 48,
          rotation,
          rotationCenter: { x: 0, y: 0 },
          paddingPX: 0,
          rawVertices: [],
          previewEntities: [],
        };
      });
    }, { context: engineContext });
  }

  if (specifier === './webgpu-buffer-pool') {
    return new vm.SyntheticModule([
      'initWebGPU',
      'resetPartUploadCache',
      'preparePartBuffers',
      'beginSheetOnGPU',
      'readSheetPlacements',
    ], function initializePoolMock() {
      this.setExport('initWebGPU', async () => ({ device: {}, pipelines: {} }));
      this.setExport('resetPartUploadCache', () => {});
      this.setExport('preparePartBuffers', async (_device, _pipelines, parts) => {
        calls.preparedParts = parts;
      });
      this.setExport('beginSheetOnGPU', (
        _device,
        _placementCount,
        _outputOffset,
        sheetMask,
        width,
        height
      ) => {
        calls.sheetMasks.push({ sheetMask, width, height });
      });
      this.setExport('readSheetPlacements', async (_device, count) =>
        Array.from({ length: count }, (_, index) => ({
          placed: true,
          x: index * 16,
          y: 32,
        }))
      );
    }, { context: engineContext });
  }

  if (specifier === './webgpu-genetic-engine') {
    return new vm.SyntheticModule([
      'collectActivePartWordCoordinates',
      'createPartBitRows',
      'nestOnePart',
    ], function initializeGeneticEngineMock() {
      this.setExport('collectActivePartWordCoordinates', () => []);
      this.setExport('createPartBitRows', () => []);
      this.setExport('nestOnePart', (...args) => {
        calls.nestAttempts.push({
          uid: args[2].uid,
          rotation: args[2].rotation,
        });
        calls.nestingOptions.push(args[7]);
      });
    }, { context: engineContext });
  }

  if (specifier === './grid-collision-genetic-helpers') {
    const helpersUrl = new URL('../src/modules/grid-collision-genetic-helpers.ts', import.meta.url);
    const { outputText: helpersOutput } = ts.transpileModule(
      readFileSync(helpersUrl, 'utf8'),
      {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      }
    );
    return new vm.SourceTextModule(helpersOutput, {
      context: engineContext,
      identifier: helpersUrl.href,
    });
  }

  if (specifier === './fine-resolution-nesting') {
    return new vm.SyntheticModule(['refineNestingAtFineResolution'], function initializeFineRefinerMock() {
      this.setExport('refineNestingAtFineResolution', async (options) => {
        calls.refinements.push(options);
        return calls.onRefine?.(options) || null;
        return null;
      });
    }, { context: engineContext });
  }

  if (specifier === './bounded-placement-beam') {
    return new vm.SyntheticModule(['runBoundedPlacementBeam'], function initializeBeamSearchMock() {
      this.setExport('runBoundedPlacementBeam', async (options) => {
        calls.beamSearches.push(options);
        return null;
      });
    }, { context: engineContext });
  }

  throw new Error(`Unexpected dependency: ${specifier}`);
});

await engineModule.evaluate();
const { runGridCollisionNesting } = engineModule.namespace;

function resetCalls() {
  calls.rasterizations.length = 0;
  calls.preparedParts.length = 0;
  calls.sheetMasks.length = 0;
  calls.nestAttempts.length = 0;
  calls.nestingOptions.length = 0;
  calls.previews.length = 0;
  calls.refinements.length = 0;
  calls.beamSearches.length = 0;
  calls.onRefine = null;
}

function createConfig(GA = {}) {
  return {
    CURRENT_SCALE: 1,
    paddingMM: 2,
    widthPX: 100,
    heightPX: 100,
    GA,
  };
}

test('Grid Collision exits before initializing GPU when cancelled', async () => {
  resetCalls();
  const result = await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }],
    configProps: {},
    signal: AbortSignal.abort(),
  });

  assert.equal(result.parts.length, 0);
  assert.equal(result.bestGen, 1);
  assert.equal(calls.rasterizations.length, 0);
});

test('Grid Collision stops when cancelled during fine-resolution refinement', async () => {
  resetCalls();
  const controller = new AbortController();
  calls.onRefine = () => controller.abort();
  const result = await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }],
    configProps: createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 }),
    signal: controller.signal,
    onGenerationPreview(preview) {
      calls.previews.push(preview);
    },
  });

  assert.deepEqual(Array.from(result.parts), []);
  assert.equal(result.bestGen, 1);
  assert.equal(calls.previews.length, 1);
  assert.equal(calls.refinements.length, 1);
});

test('Grid Collision evaluates rotation sets and reports the best layout preview', async () => {
  resetCalls();
  const baseParts = [
    { uid: 'first', name: 'First', area: 48, previewEntities: ['source-preview'] },
    { uid: 'second', name: 'Second', area: 48 },
  ];
  const result = await runGridCollisionNesting({
    baseParts,
    configProps: createConfig({ GENERATIONS: 2, POPULATION_SIZE: 1 }),
    signal: new AbortController().signal,
    rotationAngleSets: [[0], [90]],
    sheetEdgeClearanceMM: 7,
    preservePartOrder: true,
    onGenerationPreview(preview) {
      calls.previews.push(preview);
    },
  });

  assert.equal(calls.rasterizations.length, 4);
  assert.equal(calls.preparedParts.length, 2);
  assert.equal(calls.sheetMasks.length, 4);
  assert.deepEqual(
    calls.nestAttempts.map(({ rotation }) => rotation),
    [0, 0, 0, 0, 90, 90, 90, 90]
  );
  assert.deepEqual(Array.from(result.parts, (part) => part.uid), ['first', 'second']);
  assert.deepEqual(Array.from(result.parts, (part) => part.rotation), [0, 0]);
  assert.equal(result.parts[0].x, 0);
  assert.equal(result.parts[0].y, 32);
  assert.equal(result.parts[0].geometryPreRotated, true);
  assert.equal(result.parts[0].sourcePreviewEntities[0], 'source-preview');
  assert.equal(calls.nestingOptions[0].sheetPaddingPX, 7);
  assert.equal(result.bestGen, 1);
  assert.deepEqual(calls.previews.map((preview) => Array.from(preview.rotationAngles)), [[0], [90]]);
  assert.equal(calls.previews[0].parts.length, 2);
});

test('Grid Collision randomizes free-rotation genes from the full supplied angle set', async () => {
  resetCalls();
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part' }],
    configProps: createConfig({ GENERATIONS: 1, POPULATION_SIZE: 2 }),
    signal: new AbortController().signal,
    rotationAngles: Array.from({ length: 72 }, (_, index) => index * 5),
    randomizeRotations: true,
    preservePartOrder: true,
  });

  assert(calls.rasterizations.length > 0);
  assert(calls.rasterizations.length < 72);
  assert.equal(calls.nestAttempts[0].rotation, 0);
  assert(calls.nestAttempts[1].rotation >= 0);
  assert.equal(calls.nestAttempts[1].rotation % 5, 0);
});

test('Grid Collision early stopping still evaluates 72-angle sets within the generation budget', async () => {
  resetCalls();
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part' }],
    configProps: createConfig({ GENERATIONS: 20, POPULATION_SIZE: 2 }),
    signal: new AbortController().signal,
    rotationAngles: Array.from({ length: 72 }, (_, index) => index * 5),
    randomizeRotations: true,
    onGenerationPreview(preview) {
      calls.previews.push(preview);
    },
  });

  assert(calls.previews.length > 0);
  assert(calls.previews.length <= 20);
  assert(calls.previews.every((preview) => preview.rotationAngles.length === 72));
});

test('Grid Collision refines unique finalists after all coarse generations', async () => {
  resetCalls();
  calls.onRefine = () => ({
    parts: [{ uid: 'fine-result' }],
    fitnessScore: 100000,
    totalPlaced: 1,
  });
  const result = await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }],
    configProps: createConfig({ GENERATIONS: 4, POPULATION_SIZE: 1 }),
    signal: new AbortController().signal,
    rotationAngles: [0],
    preservePartOrder: true,
    onGenerationPreview(preview) {
      calls.previews.push(preview);
    },
  });

  assert.equal(calls.previews.length, 4);
  assert.equal(calls.refinements.length, 1);
  assert.equal(typeof calls.refinements[0].rasterizedPartCache.get, 'function');
  assert.equal(result.parts[0].uid, 'fine-result');
});

test('Grid Collision keeps a complete coarse layout when fine refinement is partial', async () => {
  resetCalls();
  calls.onRefine = () => ({
    parts: [{ uid: 'partial-fine-result' }],
    fitnessScore: 100000,
    totalPlaced: 1,
  });
  const result = await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }, { uid: 'part-2' }],
    configProps: createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 }),
    signal: new AbortController().signal,
    rotationAngles: [0],
    preservePartOrder: true,
  });

  assert.equal(result.parts.length, 2);
  assert.deepEqual(Array.from(result.parts, (part) => part.uid), ['part-1', 'part-2']);
});

test('Grid Collision limits final fine refinement to three candidates per rotation set', async () => {
  resetCalls();
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }],
    configProps: createConfig({ GENERATIONS: 10, POPULATION_SIZE: 1 }),
    signal: new AbortController().signal,
    rotationAngles: [0, 90, 180, 270],
    randomizeRotations: true,
    preservePartOrder: true,
  });

  assert.ok(calls.refinements.length > 0);
  assert.ok(calls.refinements.length <= 3);
});

test('Grid Collision groups named parts and applies alternating rotation pattern', async () => {
  resetCalls();
  const baseParts = [
    { uid: 'a-first', name: 'A' },
    { uid: 'b-only', name: 'B' },
    { uid: 'a-second', name: 'A' },
  ];
  await runGridCollisionNesting({
    baseParts,
    configProps: createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 }),
    signal: new AbortController().signal,
    rotationAngles: [0, 180],
    alternatingRotation: true,
    groupByPartName: true,
    preservePartOrder: true,
  });

  assert.deepEqual(
    calls.nestAttempts.map(({ uid }) => uid),
    ['a-first', 'a-second', 'b-only', 'a-first', 'a-second', 'b-only']
  );
  assert.deepEqual(
    calls.nestAttempts.map(({ rotation }) => rotation),
    [0, 180, 0, 180, 0, 180]
  );
});

test('Grid Collision applies the configured part spacing in raster pixels', async () => {
  resetCalls();
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }, { uid: 'part-2' }],
    configProps: createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 }),
    signal: new AbortController().signal,
    partSpacingMM: 1.5,
  });

  assert.equal(calls.nestingOptions[0].partClearancePX, 2);
});

test('Grid Collision runs bounded placement search on its best coarse chromosome', async () => {
  resetCalls();
  const configProps = createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 });
  configProps.sheetMask = new Uint8Array(configProps.widthPX * configProps.heightPX).fill(1);
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }, { uid: 'part-2' }],
    configProps,
    signal: new AbortController().signal,
    partSpacingMM: 1.5,
    sheetEdgeClearanceMM: 3,
  });

  assert.equal(calls.beamSearches.length, 1);
  assert.equal(calls.beamSearches[0].entries.length, 2);
  assert.equal(calls.beamSearches[0].sheetMask, configProps.sheetMask);
  assert.equal(calls.beamSearches[0].sheetPaddingPX, 3);
  assert.equal(calls.beamSearches[0].partClearancePX, 2);
});

test('Grid Collision stops after six generations without a better layout', async () => {
  resetCalls();
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }, { uid: 'part-2' }],
    configProps: createConfig({ GENERATIONS: 30, POPULATION_SIZE: 2 }),
    signal: new AbortController().signal,
    rotationAngles: [0],
    onGenerationPreview: (preview) => calls.previews.push(preview),
  });

  assert.equal(calls.previews.length, 7);
});

test('Grid Collision forwards the leather mask dimensions to the shared GPU sheet', async () => {
  resetCalls();
  const sheetMask = new Uint8Array(100 * 100).fill(1);
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }],
    configProps: {
      ...createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 }),
      sheetMask,
    },
    signal: new AbortController().signal,
  });

  assert.equal(calls.sheetMasks[0].sheetMask, sheetMask);
  assert.equal(calls.sheetMasks[0].width, 100);
  assert.equal(calls.sheetMasks[0].height, 100);
  assert.equal(calls.sheetMasks.length, 2);
  assert.equal(calls.nestingOptions[0].sheetPaddingPX, 2);
  assert.equal(calls.nestAttempts[0].rotation, 0);
  assert.equal(calls.preparedParts.length, 1);
  assert.ok([8, 12].includes(calls.preparedParts[0].w));
});

test('Grid Collision interleaves size bands so small parts spread between larger ones', async () => {
  resetCalls();
  const contextMath = vm.runInContext('Math', engineContext);
  const originalRandom = contextMath.random;
  contextMath.random = () => 0;
  try {
    await runGridCollisionNesting({
      baseParts: [
        { uid: 'large-a', rasterWidth: 30, rasterHeight: 20 },
        { uid: 'large-b', rasterWidth: 28, rasterHeight: 18 },
        { uid: 'medium-a', rasterWidth: 15, rasterHeight: 10 },
        { uid: 'medium-b', rasterWidth: 12, rasterHeight: 9 },
        { uid: 'small-a', rasterWidth: 5, rasterHeight: 4 },
        { uid: 'small-b', rasterWidth: 4, rasterHeight: 3 },
      ],
      configProps: createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 }),
      signal: new AbortController().signal,
      rotationAngles: [0],
    });
  } finally {
    contextMath.random = originalRandom;
  }

  assert.deepEqual(
    calls.nestAttempts.map(({ uid }) => uid),
    [
      'large-b', 'medium-b', 'small-b', 'large-a', 'medium-a', 'small-a',
      'large-b', 'medium-b', 'small-b', 'large-a', 'medium-a', 'small-a',
    ]
  );
});

test('Grid Collision uses raster collision, mask validation, and fused reduction for both sheet types', () => {
  const shaderUrl = new URL('../src/modules/nesting-shader.wgsl', import.meta.url);
  const shader = readFileSync(shaderUrl, 'utf8');

  assert.match(shader, /fn sheet_mask_conflicts\(/);
  assert.match(shader, /fn collides_with_sheet\(/);
  assert.match(shader, /fn mark_sheet_pixel_with_clearance\(/);
  assert.match(shader, /row_priority \* \(config\.sheet_w \+ 1u\)/);
  assert.match(shader, /atomicLoad\(&sheet_grid\[row \+ sheet_word_x\]\) & required_low/);
  assert.match(shader, /fn reduce_and_draw_main\(/);
  assert.doesNotMatch(shader, /geometry_pair_conflicts|broadphase/);
});
