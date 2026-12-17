import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadConfigDefaults() {
  const moduleUrl = new URL('../src/store/config-defaults.ts', import.meta.url);
  const source = readFileSync(moduleUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const context = vm.createContext({ exports: {} });
  vm.runInContext(outputText, context, { filename: moduleUrl.href });
  return context.exports;
}

test('sanitizeNumber falls back for non-finite numeric values', async () => {
  const { sanitizeNumber } = await loadConfigDefaults();

  assert.equal(sanitizeNumber(Number.NaN, 12), 12);
  assert.equal(sanitizeNumber(Number.POSITIVE_INFINITY, 12), 12);
  assert.equal(sanitizeNumber(Number.NEGATIVE_INFINITY, 12), 12);
  assert.equal(sanitizeNumber('not-a-number', 12), 12);
});

test('sanitizeNumber clamps bounds and truncates integer values', async () => {
  const { sanitizeNumber } = await loadConfigDefaults();

  assert.equal(sanitizeNumber(-3, 10, { min: 1 }), 1);
  assert.equal(sanitizeNumber(15, 10, { min: 1, max: 8 }), 8);
  assert.equal(sanitizeNumber(3.9, 10, { min: 1, integer: true }), 3);
  assert.equal(sanitizeNumber(-3.9, 10, { min: -10, max: 10, integer: true }), -3);
  assert.equal(sanitizeNumber(0.7, 10, { min: 0, max: 1 }), 0.7);
});

test('sanitizePositiveDimension enforces a minimum of one millimeter', async () => {
  const { sanitizePositiveDimension } = await loadConfigDefaults();

  assert.equal(sanitizePositiveDimension(0, 100), 1);
  assert.equal(sanitizePositiveDimension(-5, 100), 1);
  assert.equal(sanitizePositiveDimension(Number.NaN, 100), 100);
  assert.equal(sanitizePositiveDimension(25.5, 100), 25.5);
});

test('buildDynamicConfig uses defaults and respects maximum pixel dimensions', async () => {
  const {
    buildDynamicConfig,
    DEFAULT_GA_CONFIG,
    DEFAULT_WIDTH_MM,
    DEFAULT_HEIGHT_MM,
  } = await loadConfigDefaults();
  const config = buildDynamicConfig();

  assert.equal(config.sheetWidthMM, DEFAULT_WIDTH_MM);
  assert.equal(config.sheetHeightMM, DEFAULT_HEIGHT_MM);
  assert.equal(config.CURRENT_SCALE, 512 / DEFAULT_HEIGHT_MM);
  assert.equal(config.widthPX, Math.ceil(DEFAULT_WIDTH_MM * config.CURRENT_SCALE));
  assert.equal(config.heightPX, 512);
  assert(config.widthPX > 0);
  assert(config.heightPX > 0);
  assert(config.paddingPX >= 1);
  assert.equal(DEFAULT_GA_CONFIG.POPULATION_SIZE, 16);
  assert.equal(DEFAULT_GA_CONFIG.GENERATIONS, 10);
  assert.equal(DEFAULT_GA_CONFIG.ELITISM_COUNT, 2);
  assert.equal(DEFAULT_GA_CONFIG.ROTATION_STEP_DEGREES, 5);
  assert.equal(DEFAULT_GA_CONFIG.ROTATION_MODE, 'five-degree');
});

test('buildDynamicConfig preserves aspect ratio within ceil-pixel rounding', async () => {
  const { buildDynamicConfig } = await loadConfigDefaults();
  const widthMM = 1200;
  const heightMM = 2400;
  const config = buildDynamicConfig(widthMM, heightMM);

  assert.equal(config.CURRENT_SCALE, 512 / heightMM);
  assert.equal(config.widthPX, Math.ceil(widthMM * config.CURRENT_SCALE));
  assert.equal(config.heightPX, 512);
  assert.equal(config.sheetWidthMM, widthMM);
  assert.equal(config.sheetHeightMM, heightMM);
});

test('buildDynamicConfig clamps invalid dimensions and keeps tiny sheets usable', async () => {
  const {
    buildDynamicConfig,
    DEFAULT_WIDTH_MM,
    DEFAULT_HEIGHT_MM,
  } = await loadConfigDefaults();
  const invalidConfig = buildDynamicConfig(Number.NaN, Number.POSITIVE_INFINITY);
  const tinyConfig = buildDynamicConfig(0.25, -2);

  assert.equal(invalidConfig.sheetWidthMM, DEFAULT_WIDTH_MM);
  assert.equal(invalidConfig.sheetHeightMM, DEFAULT_HEIGHT_MM);
  assert.equal(tinyConfig.sheetWidthMM, 1);
  assert.equal(tinyConfig.sheetHeightMM, 1);
  assert.equal(tinyConfig.CURRENT_SCALE, 1);
  assert.equal(tinyConfig.widthPX, 1);
  assert.equal(tinyConfig.heightPX, 1);
});

test('buildDynamicConfig limits sheet dimensions to 1.5 m by 3 m', async () => {
  const { buildDynamicConfig } = await loadConfigDefaults();
  const config = buildDynamicConfig(5000, 5000);

  assert.equal(config.sheetWidthMM, 1500);
  assert.equal(config.sheetHeightMM, 3000);
  assert.equal(config.widthPX, 256);
  assert.equal(config.heightPX, 512);
});

test('buildInitialConfig returns independent mutable GA defaults', async () => {
  const { buildInitialConfig, DEFAULT_GA_CONFIG } = await loadConfigDefaults();
  const first = buildInitialConfig();
  const second = buildInitialConfig();

  assert.notEqual(first.GA, second.GA);
  assert.deepEqual(JSON.parse(JSON.stringify(first.GA)), JSON.parse(JSON.stringify(DEFAULT_GA_CONFIG)));
  first.GA.GENERATIONS += 1;
  assert.equal(second.GA.GENERATIONS, DEFAULT_GA_CONFIG.GENERATIONS);
});
