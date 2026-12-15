import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadController() {
  const moduleUrl = new URL('../src/modules/canvas-command-controller.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const moduleExports = {};
  const module = { exports: moduleExports };
  const runtime = vm.createContext({ exports: moduleExports, module });
  vm.runInContext(outputText, runtime, { filename: moduleUrl.href });
  return module.exports.setupCanvasCommandHandler;
}

async function createHarness() {
  const setupCanvasCommandHandler = await loadController();
  const events = [];
  let handler = null;
  const canvasCommandsBridge = {
    registerHandler(nextHandler) {
      if (handler) throw new Error('Handler is already registered.');
      handler = nextHandler;
      return () => {
        if (handler === nextHandler) handler = null;
      };
    },
    dispatch(command) {
      if (handler) handler(command);
      else pendingCommands.push(command);
    },
  };
  const pendingCommands = [];
  const dispose = setupCanvasCommandHandler({
    canvasCommandsBridge,
    configureCamera: () => events.push(['fit-sheet']),
    resizeCanvas: () => events.push(['resize']),
    focusNestingPiece: (code) => events.push(['select-piece', code]),
    clearNestingResult: () => events.push(['clear-result']),
    restartNestingAfterInputChange: (message) => events.push(['restart', message]),
  });
  return { canvasCommandsBridge, dispose, events };
}

test('canvas commands map to sheet refresh, camera fit, resize, and piece focus actions', async () => {
  const harness = await createHarness();

  harness.canvasCommandsBridge.dispatch({ type: 'fit-sheet' });
  harness.canvasCommandsBridge.dispatch({ type: 'refresh-sheet' });
  harness.canvasCommandsBridge.dispatch({ type: 'resize' });
  harness.canvasCommandsBridge.dispatch({ type: 'select-piece', code: 'P3' });

  assert.deepEqual(harness.events, [
    ['fit-sheet'],
    ['clear-result'],
    ['fit-sheet'],
    ['restart', 'Nesting sheet updated. Click Optimize to start nesting.'],
    ['resize'],
    ['select-piece', 'P3'],
  ]);
  harness.dispose();
});

test('disposing the canvas command handler prevents further actions', async () => {
  const harness = await createHarness();

  harness.dispose();
  harness.dispose();
  harness.canvasCommandsBridge.dispatch({ type: 'resize' });

  assert.deepEqual(harness.events, []);
});
