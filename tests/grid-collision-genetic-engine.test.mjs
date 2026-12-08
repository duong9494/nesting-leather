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
  broadphasePartCounts: [],
  sheetMasks: [],
  nestAttempts: [],
  geometryOptions: [],
  previews: [],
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
          w: rotation === 90 || rotation === 270 ? 8 : 12,
          h: rotation === 90 || rotation === 270 ? 12 : 8,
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
      'preparePartBuffers',
      'uploadGeometryData',
      'beginSheetOnGPU',
      'readSheetPlacements',
    ], function initializePoolMock() {
      this.setExport('initWebGPU', async () => ({ device: {}, pipelines: {} }));
      this.setExport('preparePartBuffers', async (_device, _pipelines, parts) => {
        calls.preparedParts = parts;
      });
      this.setExport('uploadGeometryData', async () => {});
      this.setExport('beginSheetOnGPU', (
        _device,
        _placementCount,
        _outputOffset,
        partCount,
        sheetMask,
        width,
        height
      ) => {
        calls.broadphasePartCounts.push(partCount);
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
        calls.geometryOptions.push(args[7]);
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

  throw new Error(`Unexpected dependency: ${specifier}`);
});

await engineModule.evaluate();
const { runGridCollisionNesting } = engineModule.namespace;

function resetCalls() {
  calls.rasterizations.length = 0;
  calls.preparedParts.length = 0;
  calls.broadphasePartCounts.length = 0;
  calls.sheetMasks.length = 0;
  calls.nestAttempts.length = 0;
  calls.geometryOptions.length = 0;
  calls.previews.length = 0;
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
  assert.deepEqual(calls.broadphasePartCounts, [2, 2]);
  assert.deepEqual(calls.nestAttempts.map(({ rotation }) => rotation), [0, 0, 90, 90]);
  assert.deepEqual(Array.from(result.parts, (part) => part.uid), ['first', 'second']);
  assert.deepEqual(Array.from(result.parts, (part) => part.rotation), [0, 0]);
  assert.equal(result.parts[0].x, 0);
  assert.equal(result.parts[0].y, 2);
  assert.equal(result.parts[0].geometryPreRotated, true);
  assert.equal(result.parts[0].sourcePreviewEntities[0], 'source-preview');
  assert.equal(calls.geometryOptions[0].interlockingPreference, false);
  assert.equal(calls.geometryOptions[0].allowInterlocking, false);
  assert.equal(calls.geometryOptions[0].clearanceMM, 2);
  assert.equal(calls.geometryOptions[0].sheetPaddingPX, 112);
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
    interlockingPreference: true,
  });

  assert.deepEqual(
    calls.nestAttempts.map(({ uid }) => uid),
    ['a-first', 'a-second', 'b-only']
  );
  assert.deepEqual(
    calls.nestAttempts.map(({ rotation }) => rotation),
    [0, 180, 0]
  );
  assert.equal(calls.geometryOptions[0].interlockingPreference, true);
  assert.equal(calls.geometryOptions[0].allowInterlocking, true);
});

test('Grid Collision can explicitly allow interlocking placements', async () => {
  resetCalls();
  await runGridCollisionNesting({
    baseParts: [{ uid: 'part-1' }],
    configProps: createConfig({ GENERATIONS: 1, POPULATION_SIZE: 1 }),
    signal: new AbortController().signal,
    allowInterlocking: true,
  });

  assert.equal(calls.geometryOptions[0].interlockingPreference, false);
  assert.equal(calls.geometryOptions[0].allowInterlocking, true);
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
});

test('Grid Collision shader blocks overlapping bounding boxes when interlocking is disabled', () => {
  const shaderUrl = new URL('../src/modules/nesting-shader.wgsl', import.meta.url);
  const shader = readFileSync(shaderUrl, 'utf8');

  assert.match(shader, /if \(\(config\.interlocking_preference & 2u\) == 0u\)/);
  assert.match(shader, /if \(overlap_width > 1e-5 && overlap_height > 1e-5\)/);
  assert.match(shader, /collision = sheet_mask_conflicts\(position_x, position_y, position_scale\)/);
  assert.match(
    shader,
    /let mask_offset = \(config\.interlocking_preference >> 3u\) \+ row \+ word_x/
  );
  assert.match(shader, /active_part_words\[mask_offset\]/);
});

test('Grid Collision keeps contact scoring from overriding bottom-left placement', () => {
  const shaderUrl = new URL('../src/modules/nesting-shader.wgsl', import.meta.url);
  const shader = readFileSync(shaderUrl, 'utf8');

  assert.match(shader, /let horizontal_span = config\.sheet_w \+ 1u;/);
  assert.match(shader, /let contact_score = min\(contact_points, config\.sheet_w\);/);
  assert.match(
    shader,
    /cost = \(config\.sheet_h - pixel_y\) \* \(2u \* horizontal_span\) \+\s*\(config\.sheet_w - pixel_x\) \+ contact_score;/
  );
});

test('Grid Collision uses the broadphase to score bounding-box overlap', () => {
  const shaderUrl = new URL('../src/modules/nesting-shader.wgsl', import.meta.url);
  const shader = readFileSync(shaderUrl, 'utf8');
  const scoringFunction = shader.slice(
    shader.indexOf('fn geometry_bounding_box_overlap_area'),
    shader.indexOf('@compute @workgroup_size(16, 16, 1)\nfn main')
  );

  assert.match(scoringFunction, /config\.reserved_5 > 0u && config\.geometry_part_index >= 8u/);
  assert.match(scoringFunction, /workgroup_best\[broadphase_offset \+ grid_offset\]/);
  assert.match(scoringFunction, /let overflow_cell = sheet_cell_count/);
  assert.match(
    scoringFunction,
    /let overflow_cell = sheet_cell_count;[\s\S]*?get_bounding_box_overlap_area\(\s*placed_index,\s*current_meta,\s*current_position\s*\)/
  );
  assert.match(scoringFunction, /for \(var placed_index = 0u; placed_index < config\.geometry_part_index/);
});
