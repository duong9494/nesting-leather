import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/webgpu-buffer-pool.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});

function createHarness() {
  let nextBufferId = 0;
  const writes = [];
  const buffers = [];
  const device = {
    queue: {
      async onSubmittedWorkDone() {},
      writeBuffer(buffer, offset, data) {
        writes.push({ buffer, offset, length: data.byteLength });
      },
      submit() {},
    },
    createBuffer({ size, usage }) {
      const buffer = {
        id: nextBufferId++,
        size,
        usage,
        destroyed: false,
        destroy() {
          this.destroyed = true;
        },
      };
      buffers.push(buffer);
      return buffer;
    },
    createBindGroup() {
      return {};
    },
  };
  const pipelines = {
    computePipeline: { getBindGroupLayout: () => ({}) },
    reduceAndDrawPipeline: { getBindGroupLayout: () => ({}) },
    drawPipeline: { getBindGroupLayout: () => ({}) },
  };
  const exports = {};
  const module = { exports };
  vm.runInContext(outputText, vm.createContext({
    exports,
    module,
    GPUBufferUsage: {
      STORAGE: 1,
      COPY_DST: 2,
      UNIFORM: 4,
      COPY_SRC: 8,
      MAP_READ: 16,
    },
    navigator: {
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => device }),
      },
    },
    require(specifier) {
      if (specifier === './webgpu-pipeline-setup') {
        return { createNestingGpuPipelines: async () => pipelines };
      }
      if (specifier === './webgpu-sheet-mask') {
        return {
          createWebGpuSheetMaskWords: () => new Uint32Array(0),
        };
      }
      throw new Error(`Unexpected dependency: ${specifier}`);
    },
  }), { filename: moduleUrl.href });
  return { pool: module.exports, device, pipelines, writes, buffers };
}

function createRasterizedPart(width, height, id) {
  return {
    uid: id,
    w: width,
    h: height,
    grid: new Uint32Array(width * height).fill(1),
    partBitRows: new Uint32Array(Math.ceil(width / 32) * height).fill(1),
    activePartWordCoordinates: new Uint32Array([0]),
  };
}

test('GPU part data uploads once in batches and survives coarse/fine buffer switches', async () => {
  const harness = createHarness();
  const { pool, device, pipelines, writes } = harness;
  await pool.initWebGPU(100, 50);
  pool.resetPartUploadCache();

  const first = createRasterizedPart(8, 4, 'first');
  const second = createRasterizedPart(8, 4, 'second');
  await pool.preparePartBuffers(device, pipelines, [first, second]);
  assert.equal(writes.length, 3);
  assert.equal(writes.filter(({ buffer }) => buffer === pool.globalPartBufferGPU).length, 1);
  assert.equal(writes.filter(({ buffer }) => buffer === pool.globalPartBitRowsBufferGPU).length, 1);
  assert.equal(writes.filter(({ buffer }) => buffer === pool.globalActivePartWordsBufferGPU).length, 1);

  const firstOffsets = pool.getPartBufferOffsets(first);
  assert.notDeepEqual(firstOffsets, pool.getPartBufferOffsets(second));
  const cachedWriteCount = writes.length;
  await pool.preparePartBuffers(device, pipelines, [first, second]);
  assert.equal(writes.length, cachedWriteCount);

  const sheetBuffer = pool.sheetBufferGPU;
  const partBuffer = pool.globalPartBufferGPU;
  const bitRowsBuffer = pool.globalPartBitRowsBufferGPU;
  const activeWordsBuffer = pool.globalActivePartWordsBufferGPU;
  pool.reinitSheetBuffer(20, 10);
  assert.equal(pool.sheetBufferGPU, sheetBuffer);
  assert.equal(pool.globalPartBufferGPU, partBuffer);
  assert.equal(pool.globalPartBitRowsBufferGPU, bitRowsBuffer);
  assert.equal(pool.globalActivePartWordsBufferGPU, activeWordsBuffer);
  assert.deepEqual(pool.getPartBufferOffsets(first), firstOffsets);

  await pool.preparePartBuffers(device, pipelines, [first, second]);
  assert.equal(writes.length, cachedWriteCount);
});

test('GPU part cache re-uploads existing variants when its arena grows', async () => {
  const harness = createHarness();
  const { pool, device, pipelines, writes } = harness;
  await pool.initWebGPU(100, 50);
  pool.resetPartUploadCache();
  const small = createRasterizedPart(8, 4, 'small');
  await pool.preparePartBuffers(device, pipelines, [small]);
  const originalPartBuffer = pool.globalPartBufferGPU;
  const originalOffsets = pool.getPartBufferOffsets(small);

  const large = createRasterizedPart(300, 300, 'large');
  await pool.preparePartBuffers(device, pipelines, [large]);

  assert.equal(originalPartBuffer.destroyed, true);
  assert.notEqual(pool.globalPartBufferGPU, originalPartBuffer);
  assert.deepEqual(pool.getPartBufferOffsets(small), originalOffsets);
  assert.ok(pool.getPartBufferOffsets(large).partGrid > originalOffsets.partGrid);
  assert.equal(writes.filter(({ buffer }) => buffer === pool.globalPartBufferGPU).length, 2);
});
