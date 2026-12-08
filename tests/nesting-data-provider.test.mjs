import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadProvider() {
  const moduleUrl = new URL('../src/modules/nesting-data-provider.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const imports = {
    '../utils/filter-pieces-by-material': {
      filterPiecesByMaterial: (pieces, material) =>
        pieces.filter((piece) => piece.material === material),
    },
    '../utils/piece-color': {
      getPieceColorsByCode: (pieces) => new Map(
        pieces.map((piece) => [piece.code, `color-${piece.code}`])
      ),
    },
  };
  const module = { exports: {} };
  const context = vm.createContext({
    exports: module.exports,
    module,
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected provider import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: moduleUrl.href });
  return module.exports;
}

const squareVertices = [
  { x: 0, y: 0 },
  { x: 20, y: 0 },
  { x: 20, y: 10 },
  { x: 0, y: 10 },
];

test('active entities honor material, quantity, geometry, and stable metadata', async () => {
  const { getActiveEntities } = await loadProvider();
  const previewEntities = [{ type: 'LINE' }];
  const pieces = [
    {
      code: 'A',
      name: 'Part A',
      material: 'linen',
      previewVertices: squareVertices,
      previewEntities,
      patternOnly: true,
    },
    {
      code: 'B',
      material: 'cotton',
      rawVertices: squareVertices,
    },
    {
      code: 'C',
      material: 'linen',
      rawVertices: squareVertices,
    },
  ];
  const entities = getActiveEntities({
    pieces,
    selectedMaterial: 'linen',
    quantities: { A: 2, C: 0 },
    includedPieceCodes: ['A', 'C'],
  });

  assert.equal(entities.length, 2);
  assert.deepEqual(Array.from(entities, ({ uid }) => uid), ['A_instance_0', 'A_instance_1']);
  assert.equal(entities[0].vertices, squareVertices);
  assert.equal(entities[0].previewEntities, previewEntities);
  assert.equal(entities[0].patternOnly, true);
  assert.equal(entities[0].color, 'color-A');
  assert.equal(entities[0].area, 200);
  assert.equal(getActiveEntities({
    pieces,
    selectedMaterial: '',
    quantities: {},
  }).length, 0);
  assert.equal(getActiveEntities({
    pieces,
    selectedMaterial: 'linen',
    quantities: { A: 2, C: 1 },
    includedPieceCodes: ['C'],
  }).length, 1);
});

