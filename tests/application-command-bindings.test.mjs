import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/application-command-bindings.ts', import.meta.url);

test('registers grouped command handlers and disposes them in reverse-safe application order', () => {
  const calls = [];
  const disposers = {
    canvas: () => calls.push('dispose-canvas'),
    config: () => calls.push('dispose-config'),
    partLibrary: () => calls.push('dispose-part-library'),
  };
  const imports = {
    './canvas-command-controller': {
      setupCanvasCommandHandler: (dependencies) => {
        calls.push(['canvas', dependencies]);
        return disposers.canvas;
      },
    },
    './config-change-controller': {
      setupConfigChangeHandler: (dependencies) => {
        calls.push(['config', dependencies]);
        return disposers.config;
      },
    },
    './part-library-command-controller': {
      setupPartLibraryCommandHandler: (dependencies) => {
        calls.push(['part-library', dependencies]);
        return disposers.partLibrary;
      },
    },
  };
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const moduleExports = {};
  const runtime = vm.createContext({
    exports: moduleExports,
    module: { exports: moduleExports },
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected command binding import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, runtime, { filename: moduleUrl.href });

  const dependencies = {
    canvasCommandsBridge: {},
    configFormCommandsBridge: {},
    partLibraryCommandsBridge: {},
    configureCamera() {},
    resizeCanvas() {},
    focusNestingPiece() {},
    clearNestingResult() {},
    refreshQueueStatus() {},
    restartNestingAfterInputChange() {},
  };
  const dispose = moduleExports.setupApplicationCommandBindings(dependencies);

  assert.deepEqual(calls.slice(0, 3).map(([name]) => name), [
    'canvas',
    'part-library',
    'config',
  ]);
  assert.equal(calls[0][1].canvasCommandsBridge, dependencies.canvasCommandsBridge);
  assert.equal(calls[1][1].clearNestingResult, dependencies.clearNestingResult);
  assert.equal(calls[2][1].clearNestingResult, dependencies.clearNestingResult);

  dispose();
  assert.deepEqual(calls.slice(3), [
    'dispose-part-library',
    'dispose-config',
    'dispose-canvas',
  ]);
});
