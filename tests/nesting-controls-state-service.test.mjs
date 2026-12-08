import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createControls() {
  const serviceUrl = new URL('../src/store/nesting-controls-state.service.ts', import.meta.url);
  const source = readFileSync(serviceUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const context = vm.createContext({});
  const angularCore = new vm.SyntheticModule(
    ['Injectable', 'computed', 'signal'],
    function initializeAngularCore() {
      this.setExport('Injectable', () => (target) => target);
      this.setExport('computed', (compute) => compute);
      this.setExport('signal', (initialValue) => {
        let value = initialValue;
        const signal = () => value;
        signal.set = (nextValue) => { value = nextValue; };
        signal.update = (update) => { value = update(value); };
        return signal;
      });
    },
    { context, identifier: 'mock:@angular/core' }
  );
  const serviceModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: serviceUrl.href,
  });
  await serviceModule.link((specifier) => {
    assert.equal(specifier, '@angular/core');
    return angularCore;
  });
  await serviceModule.evaluate();
  return new serviceModule.namespace.NestingControlsStateService();
}

test('nesting controls expose run, export, and completion state', async () => {
  const controls = await createControls();
  assert.equal(controls.lastRunMode(), 'optimize');
  assert.equal(controls.optimizeDisabled(), false);
  assert.equal(controls.estimateDisabled(), false);
  assert.equal(controls.stopDisabled(), true);

  controls.setNestingWorkerRunning(true);
  assert.equal(controls.optimizeDisabled(), true);
  assert.equal(controls.estimateDisabled(), true);
  assert.equal(controls.stopDisabled(), false);
  controls.setNestingWorkerRunning(false);
  assert.equal(controls.optimizeDisabled(), false);
  assert.equal(controls.estimateDisabled(), false);
  assert.equal(controls.stopDisabled(), true);
  assert.equal(controls.exportDisabled(), true);
  controls.setNestingResultAvailable(true);
  assert.equal(controls.exportDisabled(), false);
  controls.setNestingWorkerRunning(true);
  assert.equal(controls.exportDisabled(), true);
  controls.setNestingWorkerRunning(false);
  assert.equal(controls.exportDisabled(), false);
  controls.setExporting(true);
  assert.equal(controls.exportDisabled(), true);
  controls.setExporting(false);
  controls.setLastRunMode('estimate');
  assert.equal(controls.lastRunMode(), 'estimate');
  assert.equal(controls.exportDisabled(), true);
  controls.setLastRunMode('optimize');
  assert.equal(controls.lastRunMode(), 'optimize');
  assert.equal(controls.exportDisabled(), false);
  controls.setNestingResultAvailable(false);
  assert.equal(controls.exportDisabled(), true);

  assert.equal(controls.exporting(), false);
  assert.equal(controls.nestingComplete(), false);
  controls.setNestingComplete(true);
  assert.equal(controls.nestingComplete(), true);
  controls.setNestingComplete(false);
  assert.equal(controls.nestingComplete(), false);
});

test('run controls are disabled while the nesting worker is running', async () => {
  const controls = await createControls();

  controls.setNestingWorkerRunning(true);

  assert.equal(controls.optimizeDisabled(), true);
  assert.equal(controls.estimateDisabled(), true);
  assert.equal(controls.stopDisabled(), false);

  controls.setNestingWorkerRunning(false);
  assert.equal(controls.optimizeDisabled(), false);
  assert.equal(controls.estimateDisabled(), false);
  assert.equal(controls.stopDisabled(), true);
});

test('export availability follows result, run mode, worker, and export state together', async () => {
  const controls = await createControls();

  const states = [
    { available: false, mode: 'optimize', running: false, exporting: false, disabled: true },
    { available: true, mode: 'optimize', running: false, exporting: false, disabled: false },
    { available: true, mode: 'estimate', running: false, exporting: false, disabled: true },
    { available: true, mode: 'optimize', running: true, exporting: false, disabled: true },
    { available: true, mode: 'optimize', running: false, exporting: true, disabled: true },
    { available: true, mode: 'estimate', running: true, exporting: true, disabled: true },
    { available: true, mode: 'optimize', running: false, exporting: false, disabled: false },
  ];

  for (const state of states) {
    controls.setNestingResultAvailable(state.available);
    controls.setLastRunMode(state.mode);
    controls.setNestingWorkerRunning(state.running);
    controls.setExporting(state.exporting);
    assert.equal(
      controls.exportDisabled(),
      state.disabled,
      `Unexpected export state for ${JSON.stringify(state)}`
    );
  }
});

