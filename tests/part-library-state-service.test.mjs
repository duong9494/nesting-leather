import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadPartLibraryStateService() {
  const serviceUrl = new URL('../src/store/part-library-state.service.ts', import.meta.url);
  const serviceSource = readFileSync(serviceUrl, 'utf8');
  const { outputText } = ts.transpileModule(serviceSource, {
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
        signal.asReadonly = () => signal;
        return signal;
      });
    },
    { context, identifier: 'mock:@angular/core' }
  );
  const filterPieces = new vm.SyntheticModule(
    ['filterPiecesByMaterial'],
    function initializePieceFilter() {
      this.setExport('filterPiecesByMaterial', (pieces, material) =>
        pieces.filter((piece) => piece.material === material)
      );
    },
    { context, identifier: 'mock:filter-pieces' }
  );
  const serviceModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: serviceUrl.href,
  });

  await serviceModule.link((specifier) => ({
    '@angular/core': angularCore,
    '../utils/filter-pieces-by-material': filterPieces,
  })[specifier]);
  await serviceModule.evaluate();
  return new serviceModule.namespace.PartLibraryStateService();
}

test('imported pieces update library signals and normalize material quantities', async () => {
  const state = await loadPartLibraryStateService();
  const pieces = [
    { code: 'P1', material: 'Cotton', pieceinfo: { material: ' Cotton ', quantity: 3 } },
    { code: 'P2', material: 'Default', pieceinfo: { material: 'Mặc định', quantity: 0 } },
    { code: 'P3', material: 'Default', pieceinfo: { material: '', quantity: 'invalid' } },
  ];

  const summary = state.setImportedPieces(pieces);

  assert.deepEqual(JSON.parse(JSON.stringify(summary)), {
    uniqueMaterials: ['Cotton', 'Default'],
    totalQuantity: 5,
  });
  assert.deepEqual(state.pieces(), pieces);
  assert.deepEqual(JSON.parse(JSON.stringify(state.materials())), ['Cotton', 'Default']);
  assert.equal(state.selectedMaterial(), 'Cotton');
  assert.deepEqual(JSON.parse(JSON.stringify(state.quantities())), { P1: 3, P2: 1, P3: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(state.defaultQuantities())), { P1: 3, P2: 1, P3: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(state.includedPieceCodes())), ['P1', 'P2', 'P3']);
  assert.equal(state.allPiecesSelected(), true);

  state.setSelectedMaterial('Default');
  state.setQuantity('P2', 4);
  state.updateQuantities({ P2: 5, P3: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(state.defaultQuantities())), { P1: 3, P2: 1, P3: 1 });
  state.setAllPiecesSelected(false);
  assert.deepEqual(JSON.parse(JSON.stringify(state.includedPieceCodes())), []);
  state.setPieceIncluded('P2', false);
  state.setPieceIncluded('P1', true);
  state.setPieceIncluded('P3', true);

  assert.equal(state.selectedMaterial(), 'Default');
  assert.deepEqual(JSON.parse(JSON.stringify(state.quantities())), { P1: 3, P2: 5, P3: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(state.includedPieceCodes())), ['P1', 'P3']);
  assert.equal(state.allPiecesSelected(), false);
  state.setPieceIncluded('P2', true);
  assert.equal(state.allPiecesSelected(), true);

  state.setAllPiecesSelected(true);
  assert.deepEqual(JSON.parse(JSON.stringify(state.includedPieceCodes())), ['P1', 'P2', 'P3']);
  assert.equal(state.allPiecesSelected(), true);

  state.setImportedPieces([{ code: 'P4', material: 'Wool' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(state.includedPieceCodes())), ['P4']);
  assert.equal(state.allPiecesSelected(), true);
});
