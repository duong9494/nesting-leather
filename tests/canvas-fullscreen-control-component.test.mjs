import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createHarness({ canvasAvailable = true, requestFullscreen, exitFullscreen } = {}) {
  const componentUrl = new URL('../src/app/canvas-fullscreen-control.component.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(componentUrl, 'utf8'), {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const elementRefToken = class ElementRef {};
  const statusToken = class ApplicationStatusService {};
  const commandsToken = class CanvasCommandsBridgeService {};
  const statuses = [];
  const commands = [];
  const classes = new Set();
  const parent = { children: [], append(element) { this.children.push(element); } };
  const hostElement = {
    parentElement: parent,
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
    },
  };
  const canvas = {
    children: [],
    append(element) { this.children.push(element); },
  };
  if (requestFullscreen) canvas.requestFullscreen = requestFullscreen;
  const documentMock = {
    fullscreenElement: null,
    exitFullscreen: exitFullscreen ?? (async () => { documentMock.fullscreenElement = null; }),
  };
  const angularCore = {
    Component: () => (target) => target,
    ElementRef: elementRefToken,
    HostListener: () => () => {},
    inject: (token) => {
      if (token === elementRefToken) return { nativeElement: hostElement };
      if (token === statusToken) return { setNestingMessage: (message) => statuses.push(message) };
      if (token === commandsToken) return { dispatch: (command) => commands.push(command) };
      throw new Error(`Unexpected injection token: ${token.name}`);
    },
    OnDestroy: class {},
    signal: (initialValue) => {
      let value = initialValue;
      return Object.assign(() => value, { set: (nextValue) => { value = nextValue; } });
    },
  };
  const imports = {
    '@angular/core': angularCore,
    '../store/application-status.service': { ApplicationStatusService: statusToken },
    '../store/canvas-commands-bridge.service': { CanvasCommandsBridgeService: commandsToken },
  };
  const context = vm.createContext({
    document: documentMock,
    exports: {},
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: componentUrl.href });

  const component = new context.exports.CanvasFullscreenControlComponent();
  if (canvasAvailable) component.setTargets(canvas);
  return { canvas, classes, commands, component, documentMock, hostElement, parent, statuses };
}

test('enters fullscreen and relocates its control into the canvas', async () => {
  let requestCalls = 0;
  const harness = await createHarness({
    requestFullscreen: async function requestFullscreen() {
      requestCalls += 1;
      harness.documentMock.fullscreenElement = harness.canvas;
    },
  });

  await harness.component.toggleFullscreen();
  harness.component.handleFullscreenChange();

  assert.equal(requestCalls, 1);
  assert.equal(harness.component.isFullscreen(), true);
  assert(harness.classes.has('canvas-fullscreen-controls'));
  assert.equal(harness.canvas.children.length, 1);
  assert.equal(harness.canvas.children[0], harness.hostElement);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.commands)), [{ type: 'resize' }]);
});

test('exits fullscreen and restores its control to the original parent', async () => {
  const harness = await createHarness();
  harness.documentMock.fullscreenElement = harness.canvas;

  await harness.component.toggleFullscreen();
  harness.component.handleFullscreenChange();

  assert.equal(harness.component.isFullscreen(), false);
  assert.equal(harness.parent.children.length, 1);
  assert.equal(harness.parent.children[0], harness.hostElement);
  assert.equal(harness.classes.has('canvas-fullscreen-controls'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.commands)), [{ type: 'resize' }]);
});

test('reports rejected fullscreen requests without throwing', async () => {
  const harness = await createHarness({
    requestFullscreen: async () => { throw new Error('permission denied'); },
  });

  await harness.component.toggleFullscreen();

  assert.match(harness.statuses[0], /Could not toggle canvas fullscreen: .*permission denied/);
});

test('reports unsupported fullscreen API and safely handles a missing canvas', async () => {
  const unsupported = await createHarness();
  await unsupported.component.toggleFullscreen();
  assert.deepEqual(unsupported.statuses, [
    '❌ Could not toggle canvas fullscreen: Fullscreen is not supported by this browser.',
  ]);

  const missing = await createHarness({ canvasAvailable: false });
  await missing.component.toggleFullscreen();
  missing.component.ngOnDestroy();
  assert.deepEqual(missing.statuses, [
    '❌ Could not toggle canvas fullscreen: Canvas is unavailable.',
  ]);
});
