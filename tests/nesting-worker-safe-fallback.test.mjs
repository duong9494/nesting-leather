import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createWorkerHarness({ partsPerSheet = Infinity } = {}) {
  const messages = [];
  const engineCalls = [];
  const gridEngineCalls = [];
  const configProps = {
    CURRENT_SCALE: 1,
    paddingMM: 0,
    widthPX: 20,
    heightPX: 20,
    sheetWidthMM: 20,
    sheetHeightMM: 20,
    GA: { GENERATIONS: 1 },
    sheetMask: new Uint8Array(20 * 20).fill(1),
  };
  const workerScope = {
    addEventListener() {},
    postMessage(message) { messages.push(message); },
  };
  const leatherEngine = {
    LEATHER_EDGE_CLEARANCE_MM: 7,
    LEATHER_FREE_ROTATION_ANGLES: Array.from({ length: 72 }, (_, index) => index * 5),
    LEATHER_NESTING_ALGORITHM: 'runLeatherFreeRotationNesting',
    LEATHER_ROTATION_STEP_DEGREES: 5,
    async runLeatherFreeRotationNesting(options) {
      engineCalls.push(options);
      return {
        parts: options.baseParts.slice(0, partsPerSheet).map((part) => ({
          ...part,
          x: 0,
          y: 0,
          rotation: 0,
        })),
        bestGen: 1,
      };
    },
  };
  const imports = {
    '../modules/grid-collision-genetic-engine': {
      GRID_COLLISION_NESTING_ALGORITHM: 'runGridCollisionNesting',
      async runGridCollisionNesting(options) {
        gridEngineCalls.push(options);
        return { parts: options.baseParts, bestGen: 1 };
      },
    },
    '../modules/grid-collision-genetic-helpers': {
      GRID_COLLISION_ROTATION_ANGLES: [0, 90, 180, 270],
      getRotationAnglesForMode(mode) {
        if (mode === 'trigonometric') return [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330];
        if (mode === 'quarter-turn') return [0, 90, 180, 270];
        return [0, 90, 180, 270];
      },
    },
    '../modules/sheet-mask': { SHEET_EDGE_CLEARANCE_MM: 7 },
    '../modules/leather-free-rotation-nesting-engine': leatherEngine,
    '../modules/json-rasterizer': {
      rasterizeJsonPiece: (part, rotation) => ({
        ...part,
        rotation,
        w: 2,
        h: 2,
        grid: new Uint8Array(4).fill(1),
      }),
    },
    '../store/config-defaults': { NESTING_SHEET_GAP_MM: 0 },
  };
  const sandbox = {
    AbortController,
    performance: { now: () => 1 },
    self: workerScope,
  };
  const context = vm.createContext(sandbox);
  const workerUrl = new URL('../src/workers/nesting.worker.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(workerUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const workerModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: workerUrl.href,
  });
  const moduleCache = new Map();
  await workerModule.link((specifier, referencingModule) => {
    if (specifier === './nesting-strategy-registry') {
      assert.fail('The worker must not import a strategy registry.');
    }
    if (specifier === '../modules/safe-layout') {
      const moduleUrl = new URL('../modules/safe-layout.ts', referencingModule.identifier);
      if (!moduleCache.has(moduleUrl.href)) {
        const source = readFileSync(moduleUrl, 'utf8');
        const { outputText: safeLayoutOutput } = ts.transpileModule(source, {
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
          },
        });
        moduleCache.set(moduleUrl.href, new vm.SourceTextModule(
          safeLayoutOutput,
          { context, identifier: moduleUrl.href }
        ));
      }
      return moduleCache.get(moduleUrl.href);
    }

    const exports = imports[specifier];
    assert(exports, `Unexpected worker import: ${specifier}`);
    return new vm.SyntheticModule(
      Object.keys(exports),
      function initializeMockModule() {
        for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
      },
      { context, identifier: `mock:${specifier}` }
    );
  });
  await workerModule.evaluate();

  return {
    configProps,
    engineCalls,
    gridEngineCalls,
    messages,
    async run(algorithm, baseParts, singleSheetOnly = false) {
      messages.length = 0;
      engineCalls.length = 0;
      await workerScope.onmessage({
        data: { type: 'start', algorithm, baseParts, configProps, singleSheetOnly },
      });
      return messages;
    },
  };
}

function getCompletion(messages) {
  return messages.find((message) => message.type === 'complete');
}

test('worker runs only the leather free-rotation engine with the mobile-provided hide mask', async () => {
  const harness = await createWorkerHarness();
  const messages = await harness.run(
    'runLeatherFreeRotationNesting',
    [{ uid: 'part', name: 'Part' }]
  );
  const completion = getCompletion(messages);
  const engineStarted = messages.find((message) => message.type === 'nesting_started');

  assert.equal(harness.engineCalls.length, 1);
  assert.equal(harness.engineCalls[0].configProps.sheetMask.length, 400);
  assert.deepEqual(JSON.parse(JSON.stringify(engineStarted)), {
    type: 'nesting_started',
    engine: 'leather',
    rotationAngleCount: 4,
    edgeClearanceMM: 7,
    sheetWidthMM: 20,
    sheetHeightMM: 20,
  });
  assert.equal(completion.algorithm, 'runLeatherFreeRotationNesting');
  assert.equal(completion.result.parts.length, 1);
});

test('worker uses standard grid-collision nesting for a rectangular sheet', async () => {
  const harness = await createWorkerHarness();
  harness.configProps.sheetMask = undefined;
  const messages = await harness.run(
    'runGridCollisionNesting',
    [{ uid: 'part', name: 'Part' }]
  );
  const completion = getCompletion(messages);
  const engineStarted = messages.find((message) => message.type === 'nesting_started');

  assert.equal(harness.engineCalls.length, 0);
  assert.equal(harness.gridEngineCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(engineStarted)), {
    type: 'nesting_started',
    engine: 'rectangular',
    rotationAngleCount: 4,
    edgeClearanceMM: 7,
    sheetWidthMM: 20,
    sheetHeightMM: 20,
  });
  assert.equal(harness.gridEngineCalls[0].configProps.sheetMask, undefined);
  assert.deepEqual(harness.gridEngineCalls[0].rotationAngles, [0, 90, 180, 270]);
  assert.equal(harness.gridEngineCalls[0].sheetEdgeClearanceMM, 7);
  assert.equal(completion.algorithm, 'runGridCollisionNesting');
  assert.equal(completion.result.parts.length, 1);
});

test('worker reports engine startup only once when nesting uses multiple sheets', async () => {
  const harness = await createWorkerHarness({ partsPerSheet: 1 });
  const messages = await harness.run(
    'runLeatherFreeRotationNesting',
    [{ uid: 'first' }, { uid: 'second' }]
  );
  const startupMessages = messages.filter((message) => message.type === 'nesting_started');
  const completion = getCompletion(messages);

  assert.equal(startupMessages.length, 1);
  assert.equal(completion.result.sheetCount, 2);
});

test('worker passes the selected rotation angles to both nesting engines', async () => {
  const harness = await createWorkerHarness();
  harness.configProps.GA.ROTATION_MODE = 'trigonometric';

  await harness.run('runLeatherFreeRotationNesting', [{ uid: 'leather-part' }]);
  assert.deepEqual(
    harness.engineCalls[0].rotationAngles,
    [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330]
  );

  harness.configProps.sheetMask = undefined;
  await harness.run('runGridCollisionNesting', [{ uid: 'grid-part' }]);
  assert.deepEqual(
    harness.gridEngineCalls[0].rotationAngles,
    [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330]
  );
});

test('worker reports removed algorithms as unsupported instead of routing to another engine', async () => {
  const harness = await createWorkerHarness();
  const messages = await harness.run('runBoundingBoxNesting', [{ uid: 'part' }]);

  assert.equal(harness.engineCalls.length, 0);
  assert.match(messages.find((message) => message.type === 'error').message, /Unsupported nesting algorithm/);
  assert.equal(getCompletion(messages), undefined);
});

test('single-sheet mode leaves unplaced patterns without starting a second sheet', async () => {
  const harness = await createWorkerHarness({ partsPerSheet: 1 });
  const messages = await harness.run(
    'runLeatherFreeRotationNesting',
    [{ uid: 'first' }, { uid: 'second' }],
    true
  );
  const completion = getCompletion(messages);

  assert(completion);
  assert.equal(completion.singleSheetOnly, true);
  assert.equal(harness.engineCalls.length, 1);
  assert.equal(completion.result.sheetCount, 1);
  assert.equal(completion.result.parts.length, 1);
  assert.equal(completion.result.unplacedParts, 1);
});
