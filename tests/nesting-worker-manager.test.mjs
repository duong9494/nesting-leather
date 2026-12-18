import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createHarness() {
  const moduleUrl = new URL('../src/modules/nesting-worker-manager.ts', import.meta.url);
  const imports = {
    '../utils/placed-part-utils': {
      buildPlacedPartsSnapshot: (parts) => (parts || []).map((part) => ({ ...part })),
    },
  };
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} };
  const context = vm.createContext({
    console: { error() {} },
    exports: module.exports,
    module,
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected worker manager import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: moduleUrl.href });

  const state = {
    worker: null,
    discardWorkerResult: false,
    restartAfterWorker: false,
    stopRequested: false,
    placedParts: [],
    activeRunConfig: { GA: { GENERATIONS: 1, POPULATION_SIZE: 8 } },
    config: {
      widthPX: 100,
      heightPX: 60,
      sheetWidthMM: 50,
      sheetHeightMM: 30,
      GA: { GENERATIONS: 8, POPULATION_SIZE: 24, MUTATION_RATE: 0.2 },
      paddingMM: 2,
    },
  };
  const events = [];
  const callbacks = {
    setLastAlgorithm: (algorithm) => events.push(['algorithm', algorithm]),
    setNestingComplete: (complete) => events.push(['complete', complete]),
    setNestingResultAvailable: (available) => events.push(['available', available]),
    setNestingWorkerRunning: (running) => events.push(['running', running]),
    setNestingEngineStarted: (summary) => events.push(['engine-started', summary]),
    setNestingProgress: (summary) => events.push(['progress-summary', summary]),
    setNestingStopped: () => events.push(['stopped']),
    setNestingCompletion: (summary) => events.push(['completion-summary', summary]),
    updateStatus: (status) => events.push(['status', status]),
    renderScene: () => events.push(['render']),
    refreshScene: () => events.push(['refresh']),
    applyWorkerSheetConfig: (config) => events.push(['sheet-config', config]),
    nestingCanvas: { render: () => events.push(['canvas-render']) },
    clearNestingResult: () => events.push(['clear-result']),
    startNestingWorkflow: () => events.push(['restart-workflow']),
  };
  const Manager = module.exports.NestingWorkerManager;
  const manager = new Manager(state, callbacks);
  const worker = {
    terminated: false,
    terminate() { this.terminated = true; events.push(['terminate']); },
  };
  state.worker = worker;
  manager.setupNestingWorkerListener(worker, 2);

  return { events, manager, state, worker };
}

test('completed nesting stores placements and emits a structured completion summary', async () => {
  const harness = await createHarness();
  const parts = [
    { uid: 'p1', x: 10, y: 20, rotation: 90 },
    { uid: 'p2', x: 30, y: 40, rotation: 0 },
  ];

  harness.worker.onmessage({
    data: {
      type: 'complete',
      algorithm: 'runLeatherFreeRotationNesting',
      singleSheetOnly: true,
      configProps: null,
      result: { parts, sheetCount: 1, unplacedParts: 1, nestingTimeMs: 2500 },
    },
  });

  assert.equal(harness.worker.terminated, true);
  assert.equal(harness.state.worker, null);
  assert.equal(harness.state.placedParts.length, 2);
  assert.notEqual(harness.state.placedParts[0], parts[0]);
  assert.equal(harness.state.activeRunConfig, null);
  const summary = harness.events.find(([type]) => type === 'completion-summary')?.[1];
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), {
    placedParts: 2,
    totalParts: 2,
    sheetsUsed: 1,
    unplacedParts: 1,
    runtimeSeconds: 2.5,
    singleSheetOnly: true,
  });
  assert.equal(harness.events.some(([type]) => type === 'status'), false);
  assert.equal(harness.events.some(([type]) => type === 'algorithm'), true);
  assert.equal(harness.events.some(([type, value]) => type === 'running' && value === false), true);
});

test('generation progress emits structured values and evenly spaced rotation angles', async () => {
  const harness = await createHarness();
  const rotationAngles = Array.from({ length: 72 }, (_, index) => index * 5);

  harness.worker.onmessage({
    data: {
      type: 'generation',
      generation: 3,
      bestGen: 2,
      rotationAngles,
      parts: [{ uid: 'p1', x: 10, y: 20, rotation: 90 }],
    },
  });

  const summary = harness.events.find(([type]) => type === 'progress-summary')?.[1];
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), {
    generation: 3,
    bestGeneration: 2,
    rotationAngles,
    placedParts: 1,
    totalParts: 2,
  });
  assert.equal(harness.events.some(([type]) => type === 'status'), false);
});

test('engine-started messages emit structured GPU configuration', async () => {
  const harness = await createHarness();

  harness.worker.onmessage({
    data: {
      type: 'nesting_started',
      engine: 'leather',
      rotationAngleCount: 72,
      edgeClearanceMM: 3,
      sheetWidthMM: 375,
      sheetHeightMM: 495,
    },
  });

  const summary = harness.events.find(([type]) => type === 'engine-started')?.[1];
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), {
    engine: 'leather',
    rotationAngleCount: 72,
    edgeClearanceMM: 3,
    sheetWidthMM: 375,
    sheetHeightMM: 495,
  });
  assert.equal(harness.events.some(([type]) => type === 'status'), false);
});

test('invalid engine-started data is reported instead of defaulting to leather', async () => {
  const harness = await createHarness();

  harness.worker.onmessage({
    data: {
      type: 'nesting_started',
      engine: 'unknown',
      rotationAngleCount: 72,
      edgeClearanceMM: 3,
      sheetWidthMM: 375,
      sheetHeightMM: 495,
    },
  });

  assert.equal(harness.events.some(([type]) => type === 'engine-started'), false);
  assert.equal(
    harness.events.some(([type, message]) =>
      type === 'status' && message === '❌ Nesting worker sent an invalid message.'
    ),
    true
  );
});

test('unknown and malformed worker messages fail instead of entering completion handling', async () => {
  for (const data of [
    { type: 'future-message' },
    { type: 'complete' },
  ]) {
    const harness = await createHarness();

    harness.worker.onmessage({ data });

    assert.equal(harness.worker.terminated, true);
    assert.equal(harness.state.worker, null);
    assert.equal(harness.events.some(([type]) => type === 'complete'), false);
    assert.equal(
      harness.events.some(([type, message]) =>
        type === 'status' && message === '❌ Nesting worker sent an invalid message.'
      ),
      true
    );
  }
});

test('cancellation clears run state and restarts only when requested', async () => {
  const harness = await createHarness();
  harness.state.restartAfterWorker = true;

  harness.worker.onmessage({ data: { type: 'cancelled' } });

  assert.equal(harness.worker.terminated, true);
  assert.equal(harness.state.worker, null);
  assert.equal(harness.state.activeRunConfig, null);
  assert.equal(harness.events.some(([type]) => type === 'clear-result'), true);
  assert.equal(harness.events.some(([type]) => type === 'restart-workflow'), true);
});

test('cancellation reports the stopped state when no restart is requested', async () => {
  const harness = await createHarness();

  harness.worker.onmessage({ data: { type: 'cancelled' } });

  assert.equal(harness.events.some(([type]) => type === 'stopped'), true);
});

test('worker errors report failure and obsolete workers cannot change current state', async () => {
  const harness = await createHarness();
  const obsoleteWorker = harness.worker;
  const currentWorker = {
    terminated: false,
    terminate() { this.terminated = true; },
  };
  harness.state.worker = currentWorker;
  harness.manager.setupNestingWorkerListener(currentWorker, 2);

  obsoleteWorker.onmessage({ data: { type: 'complete', result: {} } });
  obsoleteWorker.onerror({ message: 'late worker error' });
  obsoleteWorker.onmessageerror({ data: 'invalid' });

  assert.equal(obsoleteWorker.terminated, false);
  assert.equal(harness.state.worker, currentWorker);
  assert.equal(harness.events.length, 0);

  currentWorker.onmessageerror({ data: 'invalid' });

  assert.equal(currentWorker.terminated, true);
  assert.equal(harness.state.worker, null);
  assert.equal(
    harness.events.some(([type, message]) =>
      type === 'status' && message === '❌ Nesting worker message could not be deserialized.'
    ),
    true
  );
  assert.equal(harness.events.some(([type]) => type === 'canvas-render'), true);
});
