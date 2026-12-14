import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/application.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});

async function createHarness() {
  let runtimeState;
  const disposals = [];
  const imports = {
    './modules/nesting-worker-manager': {
      NestingWorkerManager: class {
        constructor(state) {
          runtimeState = state;
        }
      },
    },
    './modules/dxf-export-workflow': { DxfExportWorkflow: class {} },
    './modules/nesting-data-provider': { getActiveEntities: () => [] },
    './modules/nesting-workflow-controller': { NestingWorkflowController: class {} },
    './modules/main-event-orchestrator': {
      setupApplicationEvents: () => () => disposals.push('events'),
    },
    './modules/application-canvas-runtime': {
      createApplicationCanvasRuntime: () => ({
        renderScene() {},
        configureCamera() {},
        focusNestingPiece() {},
        refreshScene() {},
      }),
    },
    './modules/application-command-bindings': {
      setupApplicationCommandBindings: () => () => disposals.push('commands'),
    },
  };
  const module = { exports: {} };
  const context = vm.createContext({
    exports: module.exports,
    module,
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected application import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: moduleUrl.href });

  const applicationState = {
    config: { config: () => ({}), setConfig() {} },
    status: { setNestingMessage() {} },
    nestingControls: {
      lastRunMode: () => 'optimize',
      setNestingComplete() {},
      setNestingResultAvailable() {},
      setNestingWorkerRunning() {},
      exportDisabled: () => false,
    },
    partLibrary: {
      pieces: () => [],
      materials: () => [],
      selectedMaterial: () => '',
      quantities: () => ({}),
      includedPieceCodes: () => [],
    },
    partSelection: { selectedPieceCode: () => null, clearSelection() {} },
    nestingRun: { setLastAlgorithm() {} },
  };
  const dispose = await context.exports.startApplication({
    canvas: { resize() {} },
    state: applicationState,
    commands: { configForm: {}, canvas: {}, cadUpload: {}, nesting: {}, partLibrary: {} },
    workers: { createDxfExportWorker() {}, createNestingWorker() {} },
  });

  return { disposals, dispose, getRuntimeState: () => runtimeState };
}

test('disposes application listeners and terminates the active nesting worker once', async () => {
  const harness = await createHarness();
  let terminations = 0;
  const worker = { terminate: () => { terminations += 1; } };
  harness.getRuntimeState().worker = worker;

  harness.dispose();
  harness.dispose();

  assert.equal(terminations, 1);
  assert.equal(harness.getRuntimeState().worker, null);
  assert.deepEqual(harness.disposals, ['events', 'commands']);
});