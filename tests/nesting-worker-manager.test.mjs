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
    getLastRunMode: () => 'estimate',
    getLastAlgorithm: () => 'runLeatherFreeRotationNesting',
    setLastAlgorithm: (algorithm) => events.push(['algorithm', algorithm]),
    setNestingComplete: (complete) => events.push(['complete', complete]),
    setNestingResultAvailable: (available) => events.push(['available', available]),
    setNestingWorkerRunning: (running) => events.push(['running', running]),
    cancelGenerationPreview: () => events.push(['cancel-preview']),
    updateStatus: (status) => events.push(['status', status]),
    renderScene: () => events.push(['render']),
    refreshScene: () => events.push(['refresh']),
    applyWorkerSheetConfig: (config) => events.push(['sheet-config', config]),
    nestingCanvas: { render: () => events.push(['canvas-render']) },
    clearNestingResult: () => events.push(['clear-result']),
    startNestingWorkflow: () => events.push(['restart-workflow']),
    isExportDisabled: () => false,
    createDxfExportWorker: () => ({ terminate() {} }),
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

test('completed preview stores placements and reports nesting progress without machine output', async () => {
  const harness = await createHarness();
  const parts = [
    { uid: 'p1', x: 10, y: 20, rotation: 90 },
    { uid: 'p2', x: 30, y: 40, rotation: 0 },
  ];

  harness.worker.onmessage({
    data: {
      type: 'complete',
      mode: 'estimate',
      algorithm: 'runLeatherFreeRotationNesting',
      singleSheetOnly: true,
      estimateFallback: { reason: 'Used safe fallback layout.' },
      result: { parts, sheetCount: 1, unplacedParts: 1, nestingTimeMs: 2500 },
    },
  });

  assert.equal(harness.worker.terminated, true);
  assert.equal(harness.state.worker, null);
  assert.equal(harness.state.placedParts.length, 2);
  assert.notEqual(harness.state.placedParts[0], parts[0]);
  assert.equal(harness.state.activeRunConfig, null);
  const status = harness.events.find(([type]) => type === 'status')?.[1];
  assert.match(status, /QUICK PREVIEW COMPLETE/);
  assert.match(status, /Placed: 2\/2 parts/);
  assert.match(status, /Sheets used: 1 · 1 unplaced/);
  assert.match(status, /Runtime: 2\.50 s/);
  assert.equal(harness.events.some(([type]) => type === 'algorithm'), true);
  assert.equal(harness.events.some(([type, value]) => type === 'running' && value === false), true);
});

test('generation progress summarizes evenly spaced rotation angles', async () => {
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

  const status = harness.events.find(([type]) => type === 'status')?.[1];
  assert.match(status, /Current angles: 0°–355° \(5° step\)/);
  assert.doesNotMatch(status, /0° \/ 5° \/ 10°/);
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
