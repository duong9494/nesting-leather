import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createWorkflowHarness({ activeCount = 40 } = {}) {
  const controllerUrl = new URL('../src/modules/nesting-workflow-controller.ts', import.meta.url);
  const routeCalls = [];
  const imports = {
    '../workers/nesting-algorithm-router': {
      autoRouteNestingAlgorithm: async (...args) => {
        routeCalls.push(args);
        return 'runLeatherFreeRotationNesting';
      },
    },
  };
  const { outputText } = ts.transpileModule(readFileSync(controllerUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} };
  const context = vm.createContext({
    exports: module.exports,
    module,
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected workflow import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: controllerUrl.href });

  let lastAlgorithm = null;
  const runState = {
    lastAlgorithm: () => lastAlgorithm,
    setLastAlgorithm(value) { lastAlgorithm = value; },
  };
  const state = {
    worker: null,
    config: {
      GA: {
        GENERATIONS: 16,
        POPULATION_SIZE: 64,
        MUTATION_RATE: 0.35,
      },
      paddingMM: 3,
      paddingPX: 3,
      CURRENT_SCALE: 1,
    },
    activeRunConfig: null,
    restartAfterWorker: false,
    discardWorkerResult: false,
    stopRequested: false,
  };
  const nestingControlsState = {
    mode: 'optimize',
    setLastRunMode(value) { this.mode = value; },
    lastRunMode() { return this.mode; },
    setNestingWorkerRunning() {},
  };
  const statuses = [];
  const controller = new module.exports.NestingWorkflowController({
    state,
    nestingControlsState,
    nestingRunState: runState,
    workerManager: { setupNestingWorkerListener() {} },
    getActiveEntities: () => Array.from({ length: activeCount }, () => ({})),
    clearNestingResult: () => runState.setLastAlgorithm(null),
    updateStatus: (message) => statuses.push(message),
    createNestingWorker: () => ({ postMessage() {}, terminate() {} }),
  });
  return { controller, nestingControlsState, routeCalls, runState, state, statuses };
}

test('quick preview uses one generation and the leather free-rotation algorithm', async () => {
  const harness = await createWorkflowHarness();

  await harness.controller.start('estimate');
  assert.equal(harness.state.activeRunConfig.GA.GENERATIONS, 1);
  assert.equal(harness.state.activeRunConfig.GA.POPULATION_SIZE, 8);
  assert.match(harness.statuses[0], /Quick preview/);
  assert.equal(harness.routeCalls[0][4], 'estimate');
  assert.equal(harness.runState.lastAlgorithm(), 'runLeatherFreeRotationNesting');

  harness.state.worker = null;
  await harness.controller.start('optimize');

  assert.equal(harness.routeCalls.length, 2);
  assert.equal(harness.routeCalls[1][4], 'optimize');
  assert.equal(harness.runState.lastAlgorithm(), 'runLeatherFreeRotationNesting');
});

test('an empty queue reports its status without creating a worker', async () => {
  const harness = await createWorkflowHarness({ activeCount: 0 });

  await harness.controller.start();

  assert.equal(harness.state.worker, null);
  assert.match(harness.statuses[0], /No parts are queued/);
  assert.equal(harness.routeCalls.length, 0);
});
