import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/safe-layout.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const safeLayoutModule = new vm.SourceTextModule(outputText, {
  context: vm.createContext({}),
  identifier: moduleUrl.href,
});
await safeLayoutModule.link(() => {
  throw new Error('type-only imports should be erased');
});
await safeLayoutModule.evaluate();
const { createSafeLayout } = safeLayoutModule.namespace;

const configProps = { CURRENT_SCALE: 2, paddingMM: 1, widthPX: 4, heightPX: 4 };

function createLayout(rasterizeJsonPiece = (_part, rotation) => ({
  rotation,
  w: 2,
  h: 2,
})) {
  return createSafeLayout(rasterizeJsonPiece);
}

test('safe variants rasterize only requested angles and exclude variants wider than the sheet', () => {
  const calls = [];
  const layout = createLayout((part, rotation, scale, padding) => {
    calls.push({ part, rotation, scale, padding });
    return { rotation, w: rotation === 180 ? 5 : 2, h: 2 };
  });
  const part = { uid: 'part' };

  const variants = layout.getSafeLayoutVariants(part, configProps, [0, 90, 180]);

  assert.deepEqual(calls.map(({ rotation }) => rotation), [0, 90, 180]);
  assert(calls.every((call) => call.part === part));
  assert(calls.every((call) => call.scale === configProps.CURRENT_SCALE));
  assert(calls.every((call) => call.padding === configProps.paddingMM));
  assert.deepEqual(variants.map(({ rotation }) => rotation), [0, 90]);
});

test('safe packing places parts within bounds without overlap and preserves input order', () => {
  const layout = createLayout();
  const first = { uid: 'small', name: 'Small' };
  const second = { uid: 'large', name: 'Large' };
  const result = layout.packSafeLayout([
    {
      part: first,
      originalIndex: 0,
      variants: [{ uid: first.uid, rotation: 0, w: 1, h: 1 }],
    },
    {
      part: second,
      originalIndex: 1,
      variants: [{ uid: second.uid, rotation: 90, w: 2, h: 2 }],
    },
  ], configProps, new AbortController().signal, false, false, true);

  assert.equal(result.complete, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.parts.map(({ uid }) => uid))),
    ['small', 'large']
  );
  for (const part of result.parts) {
    assert(part.x >= 0 && part.y >= 0);
    assert(part.x + part.w <= configProps.widthPX);
    assert(part.y + part.h <= configProps.heightPX);
  }
  for (let firstIndex = 0; firstIndex < result.parts.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < result.parts.length; secondIndex += 1) {
      const firstPart = result.parts[firstIndex];
      const secondPart = result.parts[secondIndex];
      const overlaps = firstPart.x < secondPart.x + secondPart.w &&
        firstPart.x + firstPart.w > secondPart.x &&
        firstPart.y < secondPart.y + secondPart.h &&
        firstPart.y + firstPart.h > secondPart.y;
      assert.equal(overlaps, false);
    }
  }
});

test('safe packing reports parts that cannot be placed when partial placement is allowed', () => {
  const layout = createLayout();
  const part = { uid: 'too-large', name: 'Too large' };
  const result = layout.packSafeLayout([{
    part,
    originalIndex: 0,
    variants: [{ uid: part.uid, w: 5, h: 2 }],
  }], configProps, new AbortController().signal, true);

  assert.equal(result.complete, false);
  assert.deepEqual(JSON.parse(JSON.stringify(result.unplacedParts)), ['too-large']);
  assert.deepEqual(JSON.parse(JSON.stringify(result.parts)), []);
});

test('safe packing returns the existing cancellation result when aborted', () => {
  const layout = createLayout();
  const controller = new AbortController();
  controller.abort();
  const part = { uid: 'part' };
  const result = layout.packSafeLayout([{
    part,
    originalIndex: 0,
    variants: [{ uid: part.uid, w: 1, h: 1 }],
  }], configProps, controller.signal);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    parts: [],
    complete: false,
    usedHeight: 0,
    reason: 'Nesting cancelled.',
  });
});

test('safe packing keeps every occupied part pixel inside the supplied hide mask', () => {
    const layout = createLayout();
    const mask = new Uint8Array([
      0, 1, 1, 0,
      0, 1, 1, 0,
      0, 1, 1, 0,
      0, 0, 0, 0,
    ]);
    const part = { uid: 'part' };
    const result = layout.packSafeLayout([{
      part,
      originalIndex: 0,
      variants: [{
        uid: part.uid,
        w: 2,
        h: 2,
        grid: new Uint32Array([1, 1, 1, 1]),
      }],
    }], {
      ...configProps,
      widthPX: 4,
      heightPX: 4,
      sheetMask: mask,
    }, new AbortController().signal, true);

    assert.equal(result.parts.length, 1);
    const placed = result.parts[0];
    for (let y = 0; y < placed.h; y += 1) {
      for (let x = 0; x < placed.w; x += 1) {
        if (placed.grid[y * placed.w + x]) {
          assert.equal(mask[(placed.y + y) * 4 + placed.x + x], 1);
        }
      }
    }
});

test('safe packing leaves a part unplaced when its occupied pixels cannot fit the hide mask', () => {
    const layout = createLayout();
    const part = { uid: 'too-wide' };
    const result = layout.packSafeLayout([{
      part,
      originalIndex: 0,
      variants: [{
        uid: part.uid,
        w: 2,
        h: 1,
        grid: new Uint32Array([1, 1]),
      }],
    }], {
      ...configProps,
      widthPX: 4,
      heightPX: 4,
      sheetMask: new Uint8Array([
        1, 0, 0, 0,
        1, 0, 0, 0,
        1, 0, 0, 0,
        1, 0, 0, 0,
      ]),
    }, new AbortController().signal, true);

    assert.deepEqual(JSON.parse(JSON.stringify(result.unplacedParts)), ['too-wide']);
});

test('safe packing checks mask rows that cross 32-bit word boundaries', () => {
    const layout = createLayout();
    const part = { uid: 'cross-word' };
    const mask = new Uint8Array(40);
    mask[31] = 1;
    mask[32] = 1;
    mask[33] = 1;
    const result = layout.packSafeLayout([{
      part,
      originalIndex: 0,
      variants: [{
        uid: part.uid,
        w: 3,
        h: 1,
        grid: new Uint32Array([1, 1, 1]),
      }],
    }], {
      ...configProps,
      widthPX: 40,
      heightPX: 1,
      sheetMask: mask,
    }, new AbortController().signal, true);

    assert.equal(result.parts.length, 1);
    assert.equal(result.parts[0].x, 31);
});
