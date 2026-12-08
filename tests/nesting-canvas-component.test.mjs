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

async function createHarness({ fontPromise = Promise.resolve(), canvasPromise } = {}) {
  const componentUrl = new URL('../src/app/nesting-canvas.component.ts', import.meta.url);
  const source = readFileSync(componentUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const context = vm.createContext({ console: { error() {} } });
  const injected = new Map();
  const elementRefToken = class ElementRef {};
  const angularCore = new vm.SyntheticModule(
    ['Component', 'ElementRef', 'EventEmitter', 'inject', 'Output', 'ViewChild'],
    function initializeAngularCore() {
      this.setExport('Component', () => (target) => target);
      this.setExport('ElementRef', elementRefToken);
      this.setExport('EventEmitter', class EventEmitter {
        listeners = new Set();
        emit(value) {
          for (const listener of this.listeners) listener(value);
        }
        subscribe(listener) {
          this.listeners.add(listener);
          return { unsubscribe: () => this.listeners.delete(listener) };
        }
      });
      this.setExport('inject', (token) => injected.get(token));
      this.setExport('Output', () => () => {});
      this.setExport('ViewChild', () => () => {});
    },
    { context, identifier: 'mock:@angular/core' }
  );
  const canvasToken = class NestingCanvas {};
  const statusToken = class ApplicationStatusService {};
  const bridgeToken = class CanvasCommandsBridgeService {};
  const canvasCalls = [];
  const canvasModule = new vm.SyntheticModule(
    ['NestingCanvas'],
    function initializeCanvas() {
      this.setExport('NestingCanvas', {
        create: (...args) => {
          canvasCalls.push(args);
          return canvasPromise || Promise.resolve(canvasInstance);
        },
      });
    },
    { context, identifier: 'mock:NestingCanvas' }
  );
  const statusModule = new vm.SyntheticModule(
    ['ApplicationStatusService'],
    function initializeStatus() {
      this.setExport('ApplicationStatusService', statusToken);
    },
    { context, identifier: 'mock:ApplicationStatusService' }
  );
  const bridgeModule = new vm.SyntheticModule(
    ['CanvasCommandsBridgeService'],
    function initializeBridge() {
      this.setExport('CanvasCommandsBridgeService', bridgeToken);
    },
    { context, identifier: 'mock:CanvasCommandsBridgeService' }
  );
  const fontModule = new vm.SyntheticModule(
    ['loadDroidSansFont'],
    function initializeFontLoader() {
      this.setExport('loadDroidSansFont', () => fontPromise);
    },
    { context, identifier: 'mock:droidSansFont' }
  );
  const hostElement = { id: 'canvas-host' };
  const statuses = [];
  const dispatchedCommands = [];
  const statusState = { setNestingMessage: (message) => statuses.push(message) };
  const canvasCommands = {
    dispatch: (command) => dispatchedCommands.push(command),
  };
  injected.set(elementRefToken, { nativeElement: { id: 'component-host' } });
  injected.set(statusToken, statusState);
  injected.set(bridgeToken, canvasCommands);

  const canvasInstance = {
    disposeCalls: 0,
    dispose() {
      this.disposeCalls += 1;
      return Promise.resolve();
    },
  };
  const componentModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: componentUrl.href,
  });
  await componentModule.link((specifier) => ({
    '@angular/core': angularCore,
    '../ui-nesting-3d/nesting-canvas': canvasModule,
    '../store/application-status.service': statusModule,
    '../store/canvas-commands-bridge.service': bridgeModule,
    '../utils/droid-sans-font': fontModule,
  })[specifier]);
  await componentModule.evaluate();

  const component = new componentModule.namespace.NestingCanvasComponent();
  component.canvasHost = { nativeElement: hostElement };

  return {
    canvasCalls,
    canvasInstance,
    component,
    dispatchedCommands,
    hostElement,
    statuses,
  };
}

test('canvas initializes successfully and disposes once when component is destroyed', async () => {
  const harness = await createHarness();
  let destroyingEvents = 0;
  harness.component.destroying.subscribe(() => { destroyingEvents += 1; });

  harness.component.ngAfterViewInit();
  assert.equal(await harness.component.ready, harness.canvasInstance);
  assert.equal(harness.canvasCalls.length, 1);
  assert.equal(harness.canvasCalls[0][0], harness.hostElement);
  assert.equal(typeof harness.canvasCalls[0][1], 'function');

  harness.component.ngOnDestroy();
  harness.component.ngOnDestroy();
  await Promise.resolve();

  assert.equal(destroyingEvents, 2);
  assert.equal(harness.canvasInstance.disposeCalls, 1);
});

test('font loading failure is reported but does not prevent canvas initialization', async () => {
  const harness = await createHarness({
    fontPromise: Promise.reject(new Error('font unavailable')),
  });

  harness.component.ngAfterViewInit();
  assert.equal(await harness.component.ready, harness.canvasInstance);

  assert.match(harness.statuses[0], /Could not load font: .*font unavailable/);
  assert.equal(harness.canvasCalls.length, 1);
  harness.component.ngOnDestroy();
});

test('canvas creation failure rejects readiness and reports font callback errors', async () => {
  const creationError = new Error('WebGPU initialization failed');
  const harness = await createHarness({
    canvasPromise: Promise.reject(creationError),
  });

  harness.component.ngAfterViewInit();
  await assert.rejects(harness.component.ready, (error) => error === creationError);
  assert.equal(harness.canvasCalls.length, 1);

  harness.component.ngOnDestroy();
  assert.equal(harness.component.canvas, null);
});

test('destroying during font loading prevents unnecessary canvas creation', async () => {
  const fontLoad = deferred();
  const harness = await createHarness({ fontPromise: fontLoad.promise });

  harness.component.ngAfterViewInit();
  harness.component.ngOnDestroy();
  fontLoad.resolve();

  await assert.rejects(
    harness.component.ready,
    /The nesting canvas was destroyed during initialization/
  );
  assert.equal(harness.canvasCalls.length, 0);
});

test('destroying during canvas creation disposes the late canvas and rejects readiness', async () => {
  const canvasCreation = deferred();
  const harness = await createHarness({ canvasPromise: canvasCreation.promise });

  harness.component.ngAfterViewInit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.canvasCalls.length, 1);
  harness.component.ngOnDestroy();
  canvasCreation.resolve(harness.canvasInstance);

  await assert.rejects(
    harness.component.ready,
    /The nesting canvas was destroyed during initialization/
  );
  assert.equal(harness.canvasInstance.disposeCalls, 1);
});
