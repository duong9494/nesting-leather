import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const rasterizerUrl = new URL('../src/modules/json-rasterizer.ts', import.meta.url);

async function loadRasterizer() {
  class MockOffscreenCanvas {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.context = {
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        getImageData: () => {
          const data = new Uint8ClampedArray(this.width * this.height * 4);
          for (let index = 0; index < data.length; index += 4) data[index] = 255;
          return { data };
        },
      };
    }

    getContext() {
      return this.context;
    }
  }

  const context = vm.createContext({
    OffscreenCanvas: MockOffscreenCanvas,
    console: { error() {} },
  });
  const { outputText } = ts.transpileModule(readFileSync(rasterizerUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const rasterizerModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: rasterizerUrl.href,
  });
  await rasterizerModule.link((specifier) => {
    assert.equal(specifier, '../utils/piece-color');
    return new vm.SyntheticModule(
      ['getPieceColorByCode'],
      function initializePieceColorMock() {
        this.setExport('getPieceColorByCode', () => '#123456');
      },
      { context }
    );
  });
  await rasterizerModule.evaluate();
  return rasterizerModule.namespace.rasterizeJsonPiece;
}

test('rasterizer returns grid, bit rows, and geometry for polygon input', async () => {
  const rasterizeJsonPiece = await loadRasterizer();

  const part = rasterizeJsonPiece({
    uid: 'rectangle',
    code: 'R1',
    vertices: [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 3 },
      { x: 0, y: 3 },
    ],
  }, 0, 1, 0, { paddingPX: 0 });

  assert.equal(part.w, 4);
  assert.equal(part.h, 3);
  assert.equal(part.area, 12);
  assert.equal(part.grid.length, 12);
  assert.equal(part.partWordStride, 1);
  assert.deepEqual(Array.from(part.partBitRows), [15, 15, 15]);
  assert.deepEqual(Array.from(part.activePartWordCoordinates), [0, 65536, 131072]);
  assert.equal(part.color, '#123456');
  assert.equal(part.rotation, 0);
});

test('rasterizer preserves rotation of preview and native entity data', async () => {
  const rasterizeJsonPiece = await loadRasterizer();

  const part = rasterizeJsonPiece({
    vertices: [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 2 },
      { x: 0, y: 2 },
    ],
    previewEntities: [{
      type: 'ARC',
      points: [{ x: 0, y: 0 }],
      nativeEntity: {
        type: 'ARC',
        startAngle: 10,
        endAngle: 90,
        vertices: [{ x: 0, y: 0, bulge: 0.25 }],
      },
    }],
  }, 90, 1, 0, { paddingPX: 0 });

  assert.equal(part.previewEntities[0].points[0].x, 3);
  assert.equal(part.previewEntities[0].points[0].y, -1);
  assert.equal(part.previewEntities[0].nativeEntity.startAngle, 100);
  assert.equal(part.previewEntities[0].nativeEntity.endAngle, 180);
  assert.equal(part.previewEntities[0].nativeEntity.vertices[0].bulge, 0.25);
});

test('pattern-only rasterization drops text previews but keeps geometry previews', async () => {
  const rasterizeJsonPiece = await loadRasterizer();

  const part = rasterizeJsonPiece({
    patternOnly: true,
    vertices: [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 2 },
      { x: 0, y: 2 },
    ],
    previewEntities: [
      { type: 'LWPOLYLINE', points: [{ x: 0, y: 0 }] },
      { type: 'TEXT', text: 'Title' },
      { type: 'CUSTOM', nativeEntity: { type: 'MTEXT' }, text: 'Label' },
    ],
  }, 0, 1, 0, { paddingPX: 0 });

  assert.deepEqual(
    JSON.parse(JSON.stringify(part.previewEntities.map((entity) => entity.type))),
    ['LWPOLYLINE']
  );
});

test('rasterizer returns null when fewer than three valid vertices remain', async () => {
  const rasterizeJsonPiece = await loadRasterizer();

  assert.equal(rasterizeJsonPiece({ vertices: [{ x: 1, y: 2 }, null, [3, 'bad']] }), null);
});
