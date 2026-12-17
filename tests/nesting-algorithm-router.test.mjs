import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createRouterHarness() {
  const routerUrl = new URL('../src/workers/nesting-algorithm-router.ts', import.meta.url);
  const workerMessages = [];
  const statuses = [];
  const imports = {
    '../modules/grid-collision-genetic-engine': {
      GRID_COLLISION_NESTING_ALGORITHM: 'runGridCollisionNesting',
    },
    '../modules/grid-collision-genetic-helpers': {
      getRotationAnglesForMode(mode) {
        if (mode === 'trigonometric') return [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330];
        if (mode === 'quarter-turn') return [0, 90, 180, 270];
        return Array.from({ length: 72 }, (_, index) => index * 5);
      },
    },
    '../modules/sheet-mask': {
      SHEET_EDGE_CLEARANCE_MM: 7,
    },
    '../modules/leather-free-rotation-nesting-engine': {
      LEATHER_EDGE_CLEARANCE_MM: 7,
      LEATHER_FREE_ROTATION_ANGLES: Array.from({ length: 72 }, (_, index) => index * 5),
      LEATHER_NESTING_ALGORITHM: 'runLeatherFreeRotationNesting',
      LEATHER_ROTATION_STEP_DEGREES: 5,
    },
  };
  const { outputText } = ts.transpileModule(readFileSync(routerUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} };
  const context = vm.createContext({
    exports: module.exports,
    module,
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected router import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: routerUrl.href });

  return {
    async route({
      sheetMask = new Uint8Array(4).fill(1),
      omitSheetMask = false,
      config = {},
    } = {}) {
      workerMessages.length = 0;
      statuses.length = 0;
      const configProps = {
        widthPX: 2,
        heightPX: 2,
        sheetWidthMM: 100,
        sheetHeightMM: 200,
        paddingMM: 3,
        GA: { GENERATIONS: 12, POPULATION_SIZE: 40 },
        ...config,
      };
      if (!omitSheetMask) configProps.sheetMask = sheetMask;
      const algorithm = await module.exports.autoRouteNestingAlgorithm(
        [{ uid: 'part' }],
        configProps,
        (message) => statuses.push(message),
        { postMessage: (message) => workerMessages.push(message) }
      );
      return { algorithm, message: workerMessages[0], status: statuses[0] };
    },
    routeWithoutWorker() {
      return module.exports.autoRouteNestingAlgorithm(
        [],
        { widthPX: 2, heightPX: 2, GA: { POPULATION_SIZE: 5 }, sheetMask: new Uint8Array(4) },
        () => {},
        null
      );
    },
  };
}

test('valid hide masks route to the leather free-rotation engine on one sheet', async () => {
  const harness = await createRouterHarness();
  const result = await harness.route();

  assert.equal(result.algorithm, 'runLeatherFreeRotationNesting');
  assert.equal(result.message.algorithm, 'runLeatherFreeRotationNesting');
  assert.equal(result.message.singleSheetOnly, true);
  assert.equal(result.message.configProps.sheetMask.length, 4);
  assert.match(result.status, /72 rotation angles/);
  assert.match(result.status, /7 mm edge clearance/);
});

test('routing preserves selected rotation mode for the worker engine', async () => {
  const harness = await createRouterHarness();
  const result = await harness.route({ config: { GA: { ROTATION_MODE: 'quarter-turn' } } });

  assert.equal(result.message.configProps.GA.ROTATION_MODE, 'quarter-turn');
  assert.match(result.status, /4 rotation angles/);
});

test('routing selects normal rectangular nesting when no hide is uploaded', async () => {
  const harness = await createRouterHarness();
  const result = await harness.route({ omitSheetMask: true });

  assert.equal(result.algorithm, 'runGridCollisionNesting');
  assert.equal(result.message.configProps.sheetMask, undefined);
  assert.match(result.status, /Rectangular sheet nesting: 100 × 200 mm; 7 mm edge clearance and 3 mm part spacing/);
});

test('high-resolution hide masks route to leather nesting without a coarse mask', async () => {
  const harness = await createRouterHarness();
  const sheetMaskSource = {
    data: new Uint8Array(8 * 8).fill(1),
    width: 8,
    height: 8,
  };
  const result = await harness.route({
    omitSheetMask: true,
    config: { sheetMaskSource },
  });

  assert.equal(result.algorithm, 'runLeatherFreeRotationNesting');
  assert.equal(result.message.configProps.sheetMask, undefined);
  assert.equal(result.message.configProps.sheetMaskSource, sheetMaskSource);
});

test('routing rejects a high-resolution mask with invalid dimensions', async () => {
  const harness = await createRouterHarness();

  await assert.rejects(
    harness.route({
      omitSheetMask: true,
      config: {
        sheetMaskSource: {
          data: new Uint8Array(3),
          width: 2,
          height: 2,
        },
      },
    }),
    /high-resolution leather mask dimensions are invalid/
  );
});

test('routing preserves the configured GA budget', async () => {
  const harness = await createRouterHarness();
  const result = await harness.route();

  assert.equal(result.algorithm, 'runLeatherFreeRotationNesting');
  assert.equal(result.message.configProps.GA.GENERATIONS, 12);
  assert.equal(result.message.configProps.GA.POPULATION_SIZE, 40);
  assert.equal(result.message.configProps.sheetMask.length, 4);
});

test('routing rejects a mask with dimensions that do not match the sheet', async () => {
  const harness = await createRouterHarness();

  await assert.rejects(
    harness.route({ sheetMask: new Uint8Array(3) }),
    /does not match the configured sheet dimensions/
  );
});

test('routing rejects a missing nesting worker', async () => {
  const harness = await createRouterHarness();

  await assert.rejects(
    harness.routeWithoutWorker(),
    /Nesting Worker instance is required/
  );
});
