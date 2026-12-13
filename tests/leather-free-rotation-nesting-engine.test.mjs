import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function compileCommonJs(path, context, dependencies = {}) {
  const moduleUrl = new URL(path, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  const module = { exports };
  vm.runInContext(outputText, context({
    exports,
    module,
    require: (specifier) => {
      assert(specifier in dependencies, `Unexpected import: ${specifier}`);
      return dependencies[specifier];
    },
  }), { filename: moduleUrl.href });
  return module.exports;
}

function compileSheetMask() {
  const createContext = (globals) => vm.createContext(globals);
  return compileCommonJs(
    '../src/modules/sheet-mask.ts',
    createContext,
    {
      './sheet-mask-geometry': compileCommonJs(
        '../src/modules/sheet-mask-geometry.ts',
        createContext
      ),
    }
  );
}

const engine = compileCommonJs(
  '../src/modules/leather-free-rotation-nesting-engine.ts',
  (globals) => vm.createContext(globals),
  {
    './sheet-mask': compileSheetMask(),
    './grid-collision-genetic-engine': {
      runGridCollisionNesting: async (options) => ({
        parts: options.baseParts,
        bestGen: 3,
      }),
    },
  }
);

const configProps = {
  CURRENT_SCALE: 0.1,
  paddingMM: 3,
  widthPX: 20,
  heightPX: 20,
  sheetMask: new Uint8Array(400).fill(1),
};

test('free-rotation leather engine delegates 72 mask-aware angles to the WebGPU engine', async () => {
  let gpuOptions;
  const gpuEngine = compileCommonJs(
    '../src/modules/leather-free-rotation-nesting-engine.ts',
    (globals) => vm.createContext(globals),
    {
      './sheet-mask': compileSheetMask(),
      './grid-collision-genetic-engine': {
        runGridCollisionNesting: async (options) => {
          gpuOptions = options;
          return { parts: options.baseParts, bestGen: 3 };
        },
      },
    }
  );
  const result = await gpuEngine.runLeatherFreeRotationNesting({
    baseParts: [{ uid: 'part', area: 1 }],
    configProps,
    signal: new AbortController().signal,
  });

  assert.deepEqual(
    Array.from(gpuOptions.rotationAngles),
    Array.from({ length: 72 }, (_, index) => index * 5)
  );
  assert.equal(gpuOptions.randomizeRotations, true);
  assert.equal(gpuOptions.partSpacingMM, 3);
  assert.notEqual(gpuOptions.configProps.sheetMask, configProps.sheetMask);
  assert.equal(gpuOptions.configProps.sheetMask[10 * 20], 0);
  assert.equal(gpuOptions.configProps.sheetMask[10 * 20 + 5], 1);
  assert.equal(configProps.sheetMask[10 * 20], 1);
  assert.equal(result.bestGen, 3);
  assert.equal(result.parts.length, 1);
});

test('free-rotation leather engine rejects missing or incorrectly sized masks', async () => {
  await assert.rejects(
    () => engine.runLeatherFreeRotationNesting({
      baseParts: [],
      configProps: { ...configProps, sheetMask: undefined },
      signal: new AbortController().signal,
    }),
    /A valid leather mask is required/
  );

  await assert.rejects(
    () => engine.runLeatherFreeRotationNesting({
      baseParts: [],
      configProps: { ...configProps, sheetMask: new Uint8Array(1) },
      signal: new AbortController().signal,
    }),
    /A valid leather mask is required/
  );
});

test('free-rotation leather engine accepts a high-resolution mask without a coarse mask', async () => {
  let gpuOptions;
  const gpuEngine = compileCommonJs(
    '../src/modules/leather-free-rotation-nesting-engine.ts',
    (globals) => vm.createContext(globals),
    {
      './sheet-mask': compileSheetMask(),
      './grid-collision-genetic-engine': {
        runGridCollisionNesting: async (options) => {
          gpuOptions = options;
          return { parts: [], bestGen: 1 };
        },
      },
    }
  );
  const highResolutionMask = {
    data: new Uint8Array(80 * 80).fill(1),
    width: 80,
    height: 80,
  };
  await gpuEngine.runLeatherFreeRotationNesting({
    baseParts: [],
    configProps: {
      ...configProps,
      sheetMask: undefined,
      sheetMaskSource: highResolutionMask,
    },
    signal: new AbortController().signal,
  });

  assert.equal(gpuOptions.configProps.sheetMask.length, configProps.widthPX * configProps.heightPX);
  assert.equal(gpuOptions.configProps.sheetMaskSource, highResolutionMask);
  assert.equal(gpuOptions.configProps.sheetMaskInsetMM, 7);
  assert.equal(gpuOptions.sheetEdgeClearanceMM, 0);
  assert.equal(gpuOptions.partSpacingMM, 3);
});
