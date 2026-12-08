import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushAsyncWork() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function createHarness({ startPromise } = {}) {
  const serviceUrl = new URL('../src/app/application-runtime.service.ts', import.meta.url);
  const source = readFileSync(serviceUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const serviceImports = [
    ['../store/application-status.service', 'ApplicationStatusService', 'statusState'],
    ['../store/config-state.service', 'ConfigStateService', 'configState'],
    ['../store/config-form-commands-bridge.service', 'ConfigFormCommandsBridgeService', 'configFormCommandsBridge'],
    ['../store/canvas-commands-bridge.service', 'CanvasCommandsBridgeService', 'canvasCommandsBridge'],
    ['../store/cad-upload-commands-bridge.service', 'CadUploadCommandsBridgeService', 'cadUploadCommandsBridge'],
    ['../store/nesting-commands-bridge.service', 'NestingCommandsBridgeService', 'nestingCommandsBridge'],
    ['../store/nesting-controls-state.service', 'NestingControlsStateService', 'nestingControlsState'],
    ['../store/part-library-state.service', 'PartLibraryStateService', 'partLibraryState'],
    ['../store/part-selection-state.service', 'PartSelectionStateService', 'partSelectionState'],
    ['../store/nesting-run-state.service', 'NestingRunStateService', 'nestingRunState'],
    ['../store/part-library-commands-bridge.service', 'PartLibraryCommandsBridgeService', 'partLibraryCommandsBridge'],
  ];
  const tokens = new Map();
  const injected = {};
  const imports = {};
  const statuses = [];
  for (const [specifier, serviceName, injectionKey] of serviceImports) {
    const token = class {};
    const service = serviceName === 'ApplicationStatusService'
      ? { setNestingMessage: (message) => statuses.push(message) }
      : { serviceName };
    tokens.set(token, service);
    injected[injectionKey] = service;
    imports[specifier] = { [serviceName]: token };
  }

  const workerFactories = {
    createDxfExportWorker: () => 'dxf-worker',
    createNestingWorker: () => 'nesting-worker',
  };
  imports['../workers/factories.worker'] = workerFactories;

  const starts = [];
  let startCalled;
  const started = new Promise((resolve) => { startCalled = resolve; });
  const applicationModule = {
    startApplication: (dependencies) => {
      starts.push(dependencies);
      startCalled();
      return startPromise ?? Promise.resolve(() => {});
    },
  };
  imports['../application.js'] = applicationModule;
  imports['@angular/core'] = {
    Injectable: () => (target) => target,
    inject: (token) => {
      assert(tokens.has(token), `Unexpected injection token: ${token.name}`);
      return tokens.get(token);
    },
  };

  const errors = [];
  const context = vm.createContext({
    console: { error: (...args) => errors.push(args) },
    exports: {},
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: serviceUrl.href });

  return {
    errors,
    injected,
    service: new context.exports.ApplicationRuntimeService(),
    started,
    starts,
    statuses,
    workerFactories,
  };
}

test('starts once with injected dependencies and disposes exactly once', async () => {
  let disposeCalls = 0;
  const harness = await createHarness({
    startPromise: Promise.resolve(() => { disposeCalls += 1; }),
  });
  const canvas = { id: 'nesting-canvas' };
  const canvasReady = Promise.resolve(canvas);

  harness.service.start(canvasReady);
  harness.service.start(canvasReady);
  await harness.started;
  await flushAsyncWork();

  assert.equal(harness.starts.length, 1);
  const dependencies = harness.starts[0];
  assert.equal(dependencies.canvas, canvas);
  assert.equal(dependencies.state.config, harness.injected.configState);
  assert.equal(dependencies.state.status, harness.injected.statusState);
  assert.equal(dependencies.commands.canvas, harness.injected.canvasCommandsBridge);
  assert.equal(dependencies.commands.nesting, harness.injected.nestingCommandsBridge);
  assert.equal(dependencies.workers.createNestingWorker, harness.workerFactories.createNestingWorker);
  assert.equal(dependencies.workers.createDxfExportWorker, harness.workerFactories.createDxfExportWorker);

  harness.service.dispose();
  harness.service.dispose();
  assert.equal(disposeCalls, 1);
});

test('does not import or start the application when disposed before canvas readiness', async () => {
  const harness = await createHarness();
  const canvasReady = deferred();

  harness.service.start(canvasReady.promise);
  harness.service.dispose();
  canvasReady.resolve({ id: 'late-canvas' });
  await flushAsyncWork();

  assert.equal(harness.starts.length, 0);
});

test('disposes the app if runtime is destroyed during startup', async () => {
  const applicationStartup = deferred();
  const harness = await createHarness({ startPromise: applicationStartup.promise });
  let disposeCalls = 0;

  harness.service.start(Promise.resolve({ id: 'canvas' }));
  await harness.started;
  harness.service.dispose();
  applicationStartup.resolve(() => { disposeCalls += 1; });
  await flushAsyncWork();

  assert.equal(disposeCalls, 1);
});

test('reports startup failures and suppresses errors after disposal', async () => {
  const startup = deferred();
  const harness = await createHarness({ startPromise: startup.promise });

  harness.service.start(Promise.resolve({ id: 'canvas' }));
  await harness.started;
  startup.reject(new Error('startup failed'));
  await flushAsyncWork();

  assert.equal(harness.errors.length, 1);
  assert.equal(harness.errors[0][0], 'Could not start the CAD nesting application:');
  assert.match(harness.statuses[0], /Could not start application: Error: startup failed/);

  const disposedHarness = await createHarness();
  const canvasReady = deferred();
  disposedHarness.service.start(canvasReady.promise);
  disposedHarness.service.dispose();
  canvasReady.reject(new Error('canvas unavailable'));
  await flushAsyncWork();

  assert.equal(disposedHarness.starts.length, 0);
  assert.equal(disposedHarness.errors.length, 0);
});
