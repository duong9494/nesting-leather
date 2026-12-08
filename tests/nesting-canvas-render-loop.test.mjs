import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/ui-nesting-3d/nesting-canvas-render-loop.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});

function createHarness() {
  const calls = [];
  const frames = new Map();
  const timers = new Map();
  let nextId = 1;
  const runtime = vm.createContext({
    cancelAnimationFrame: (id) => {
      calls.push(['cancel-frame', id]);
      frames.delete(id);
    },
    clearTimeout: (id) => {
      calls.push(['clear-timer', id]);
      timers.delete(id);
    },
    exports: {},
    module: { exports: {} },
    requestAnimationFrame: (callback) => {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    setTimeout: (callback, delay) => {
      const id = nextId++;
      timers.set(id, { callback, delay });
      return id;
    },
    require: (specifier) => {
      assert.equal(specifier, '../utils/three-render-utils');
      return {
        setRendererFramePending: (_renderer, pending) => calls.push(['frame-pending', pending]),
        setRendererInteractionActive: (_renderer, active) => calls.push(['interaction', active]),
      };
    },
  });
  runtime.module.exports = runtime.exports;
  vm.runInContext(outputText, runtime, { filename: moduleUrl.href });

  const renderer = { render: (...args) => calls.push(['render', ...args]) };
  const scene = {};
  const camera = {};
  const updateBillboards = () => calls.push(['billboards']);
  const RenderLoop = runtime.module.exports.NestingCanvasRenderLoop;
  const renderLoop = new RenderLoop(renderer, scene, camera, updateBillboards);

  return { calls, camera, frames, renderLoop, scene, timers };
}

test('scheduled renders coalesce and immediate render cancels a pending frame', () => {
  const harness = createHarness();
  harness.renderLoop.render();
  harness.renderLoop.render();
  assert.equal(harness.frames.size, 1);
  assert.equal(harness.calls.filter(([name, value]) =>
    name === 'frame-pending' && value === true
  ).length, 1);

  const [[frameId, callback]] = harness.frames;
  harness.frames.delete(frameId);
  callback();
  assert.equal(harness.calls.filter(([name]) => name === 'render').length, 1);
  assert.deepEqual(
    harness.calls.slice(-3).map(([name]) => name),
    ['billboards', 'render', 'frame-pending']
  );

  harness.renderLoop.render();
  harness.renderLoop.renderInCurrentFrame();
  assert.equal(harness.frames.size, 0);
  assert.equal(harness.calls.filter(([name]) => name === 'render').length, 2);
  assert(harness.calls.some(([name]) => name === 'cancel-frame'));
  harness.renderLoop.dispose();
});

test('interaction state returns idle after the timer and dispose cancels pending work', () => {
  const harness = createHarness();
  harness.renderLoop.interactionStarted();
  harness.renderLoop.interactionEnded();
  const [[timerId, timer]] = harness.timers;
  assert.equal(timer.delay, 120);
  harness.timers.delete(timerId);
  timer.callback();
  assert.deepEqual(
    harness.calls.filter(([name]) => name === 'interaction').map(([, active]) => active),
    [true, false]
  );

  harness.renderLoop.render();
  harness.renderLoop.dispose();
  assert.equal(harness.frames.size, 0);
  assert.equal(harness.timers.size, 0);
  assert(harness.calls.some(([name]) => name === 'cancel-frame'));
  assert(harness.calls.some(([name, active]) => name === 'interaction' && !active));
});
