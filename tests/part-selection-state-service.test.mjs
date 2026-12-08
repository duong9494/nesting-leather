import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

test('part selection signal selects and clears the active piece', async () => {
  const serviceUrl = new URL('../src/store/part-selection-state.service.ts', import.meta.url);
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
    ['Injectable', 'signal'],
    function initializeAngularCore() {
      this.setExport('Injectable', () => (target) => target);
      this.setExport('signal', (initialValue) => {
        let value = initialValue;
        const signal = () => value;
        signal.set = (nextValue) => { value = nextValue; };
        signal.asReadonly = () => signal;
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

  const state = new serviceModule.namespace.PartSelectionStateService();
  assert.equal(state.selectedPieceCode(), null);

  state.selectPiece('part-42');
  assert.equal(state.selectedPieceCode(), 'part-42');

  state.clearSelection();
  assert.equal(state.selectedPieceCode(), null);
});
