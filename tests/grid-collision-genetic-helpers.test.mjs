import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const helperUrl = new URL('../src/modules/grid-collision-genetic-helpers.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(helperUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const module = { exports: {} };
vm.runInContext(outputText, vm.createContext({
  exports: module.exports,
  module,
}), { filename: helperUrl.href });

test('mask-aware fitness prefers layouts that use less hide for the same pattern area', () => {
  const { calculateSheetMaskFitness, createSheetMaskAreaPrefix } = module.exports;
  const sheetMask = new Uint8Array(10 * 40).fill(1);
  const maskAreaByRow = createSheetMaskAreaPrefix(sheetMask, 10, 40);
  const part = { x: 0, y: 10, w: 10, h: 2, area: 20 };
  const compact = calculateSheetMaskFitness([part], maskAreaByRow);
  const taller = calculateSheetMaskFitness(
    [{ ...part, y: 30 }],
    maskAreaByRow
  );

  assert(compact > taller);
});

test('GPU nesting budgets scale population and generations by part count', () => {
  const {
    createRotationAngles,
    getRotationAnglesForMode,
    getEffectiveGpuGenerationCount,
    getEffectiveGpuPopulationSize,
  } = module.exports;

  assert.equal(getEffectiveGpuPopulationSize(32, 300), 16);
  assert.equal(getEffectiveGpuGenerationCount(20, 300), 15);
  assert.equal(getEffectiveGpuPopulationSize(32, 60), 24);
  assert.equal(getEffectiveGpuGenerationCount(20, 60), 20);
  assert.equal(getEffectiveGpuPopulationSize(32, 10), 32);
  assert.equal(getEffectiveGpuGenerationCount(20, 10), 20);
  assert.equal(getEffectiveGpuPopulationSize(32, 2), 8);
  assert.equal(createRotationAngles(5).length, 72);
  assert.equal(createRotationAngles(90).length, 72);
  assert.deepEqual(Array.from(createRotationAngles(5).slice(0, 4)), [0, 5, 10, 15]);
  assert.equal(getRotationAnglesForMode('five-degree').length, 72);
  assert.deepEqual(
    Array.from(getRotationAnglesForMode('trigonometric')),
    [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330]
  );
  assert.deepEqual(Array.from(getRotationAnglesForMode('quarter-turn')), [0, 90, 180, 270]);
});

test('GA evolution preserves elitism and chromosome part permutations', () => {
  const {
    evolveChromosomePopulation,
  } = module.exports;
  const first = { uid: 'first' };
  const second = { uid: 'second' };
  const third = { uid: 'third' };
  const evaluated = [
    {
      chromosome: [
        { part: first, rotation: 0 },
        { part: second, rotation: 0 },
        { part: third, rotation: 0 },
      ],
      fitnessScore: 100,
      parts: [],
      totalPlaced: 3,
    },
    {
      chromosome: [
        { part: third, rotation: 90 },
        { part: first, rotation: 90 },
        { part: second, rotation: 90 },
      ],
      fitnessScore: 90,
      parts: [],
      totalPlaced: 3,
    },
  ];

  const next = evolveChromosomePopulation(
    evaluated,
    6,
    0.35,
    [0, 90, 180, 270],
    false
  );
  const getPartOrder = (chromosome) => chromosome.map(({ part }) => part.uid);

  assert.equal(next.length, 6);
  assert.deepEqual(getPartOrder(next[0]), ['first', 'second', 'third']);
  assert.deepEqual(getPartOrder(next[1]), ['third', 'first', 'second']);
  for (const chromosome of next) {
    assert.deepEqual(
      [...getPartOrder(chromosome)].sort(),
      ['first', 'second', 'third']
    );
  }
});

test('complete layouts rank above partial layouts as in the Android optimizer', () => {
  const { calculateGeneticFitness } = module.exports;

  assert.ok(calculateGeneticFitness([{}, {}], 3, 100) < 0);
  assert.ok(calculateGeneticFitness([{}, {}, {}], 3, 0) > 0);
});
