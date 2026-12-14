import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const engineUrl = new URL('../src/modules/webgpu-genetic-engine.ts', import.meta.url);
const context = vm.createContext({ performance });
const { outputText } = ts.transpileModule(readFileSync(engineUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const engineModule = new vm.SourceTextModule(outputText, {
  context,
  identifier: engineUrl.href,
});

await engineModule.link((specifier) => {
  assert.equal(specifier, './webgpu-buffer-pool');
  const pool = {
    globalSheetWordStride: 1,
    globalUniformBuffer: {},
    globalPartBufferGPU: {},
    globalPartBitRowsBufferGPU: {},
    globalActivePartWordsBufferGPU: {},
    globalAtomicBestBuffer: {},
    globalDrawUniformBuffer: {},
    globalBindGroup: {},
    globalDrawBindGroup: {},
    getPartBufferOffsets() {
      return { partGrid: 0, partBitRows: 0, activePartWords: 0 };
    },
    getNestingGpuResources() {
      return {
        uniformBuffer: this.globalUniformBuffer,
        partBuffer: this.globalPartBufferGPU,
        partBitRowsBuffer: this.globalPartBitRowsBufferGPU,
        activePartWordsBuffer: this.globalActivePartWordsBufferGPU,
        atomicBestBuffer: this.globalAtomicBestBuffer,
        placementOutputBuffer: {},
        workgroupBestBuffer: {},
        drawUniformBuffer: this.globalDrawUniformBuffer,
        bindGroup: this.globalBindGroup,
        drawBindGroup: this.globalDrawBindGroup,
      };
    },
  };
  return new vm.SyntheticModule(
    Object.keys(pool),
    function initializePoolMock() {
      for (const [name, value] of Object.entries(pool)) {
        this.setExport(name, value);
      }
    },
    { context }
  );
});
await engineModule.evaluate();
const { nestOnePart } = engineModule.namespace;

function createDevice() {
  const queueSubmissions = [];
  const pipelineCalls = [];
  const bufferWrites = [];
  const createPass = () => ({
    setPipeline(pipeline) {
      pipelineCalls.push(pipeline);
    },
    setBindGroup() {},
    dispatchWorkgroups() {},
    end() {},
  });
  return {
    queueSubmissions,
    pipelineCalls,
    bufferWrites,
    destroyed: false,
    queue: {
      writeBuffer(buffer, offset, data) {
        bufferWrites.push({ buffer, offset, byteLength: data.byteLength });
      },
      submit(commands) {
        queueSubmissions.push(commands);
      },
    },
    createCommandEncoder() {
      return {
        beginComputePass: createPass,
        finish: () => ({}),
      };
    },
  };
}

test('nesting profile records raster search and first-part placement shortcut', () => {
  const device = createDevice();
  const pipelines = {
    computePipeline: {},
    reduceAndDrawPipeline: {},
    drawPipeline: {},
  };
  const profile = {
    gpuQueueSubmitCpuMs: 0,
    candidatePositions: 0,
    estimatedPartMaskWordChecks: 0,
    firstPartOriginShortcutCount: 0,
  };
  const part = {
    grid: new Uint32Array(12),
    partBitRows: new Uint32Array(2),
    activePartWordCoordinates: new Uint32Array([0, 1]),
    w: 3,
    h: 4,
  };
  const options = {
    partClearancePX: 2,
    profile,
  };

  assert.equal(nestOnePart(device, pipelines, part, 20, 20, 0, 0, options), true);
  assert.equal(nestOnePart(device, pipelines, part, 20, 20, 1, 0, options), true);

  assert.equal(profile.firstPartOriginShortcutCount, 1);
  assert.equal(profile.candidatePositions, 18 * 17);
  assert.equal(
    profile.estimatedPartMaskWordChecks,
    (18 * 17) * part.activePartWordCoordinates.length
  );
  assert.equal(device.queueSubmissions.length, 2);
  assert.equal(device.bufferWrites.length, 6);
  assert.deepEqual(device.pipelineCalls, [
    pipelines.drawPipeline,
    pipelines.computePipeline,
    pipelines.reduceAndDrawPipeline,
  ]);
  assert(profile.gpuQueueSubmitCpuMs >= 0);
});

test('raster placement uses the fused reduction-and-draw pipeline', () => {
  const device = createDevice();
  const pipelines = {
    computePipeline: { name: 'raster-search' },
    reduceAndDrawPipeline: { name: 'fused-reduction-draw' },
    drawPipeline: {},
  };
  const part = {
    grid: new Uint32Array(12),
    partBitRows: new Uint32Array(2),
    activePartWordCoordinates: new Uint32Array([0, 1]),
    w: 3,
    h: 4,
  };

  assert.equal(
    nestOnePart(device, pipelines, part, 20, 20, 1, 0, {
      partClearancePX: 2,
    }),
    true
  );
  assert.deepEqual(device.pipelineCalls, [
    pipelines.computePipeline,
    pipelines.reduceAndDrawPipeline,
  ]);
  assert.equal(device.queueSubmissions.length, 1);
});

test('nestOnePart skips parts that cannot satisfy sheet-edge clearance', () => {
  const device = createDevice();
  const pipelines = {
    computePipeline: {},
    reduceAndDrawPipeline: {},
    drawPipeline: {},
  };
  const part = {
    grid: new Uint32Array(12),
    partBitRows: new Uint32Array(2),
    activePartWordCoordinates: new Uint32Array([0, 1]),
    w: 3,
    h: 4,
  };

  assert.equal(
    nestOnePart(device, pipelines, part, 5, 6, 0, 0, { sheetPaddingPX: 2 }),
    false
  );
  assert.equal(device.queueSubmissions.length, 0);
});

test('nestOnePart writes part clearance and sheet mask metadata into uniforms', () => {
  const source = readFileSync(engineUrl, 'utf8');

  assert.match(source, /new ArrayBuffer\(80\)/);
  assert.match(
    source,
    /uniformWords\[13\] = partClearancePX/
  );
  assert.match(
    source,
    /uniformWords\[16\] = \(pool\.globalSheetMaskActive \? 4 : 0\) \|\s*\(pool\.globalSheetMaskWordOffset << 3\)/
  );
  assert.match(source, /uniformWords\[17\] = bufferOffsets\.partGrid/);
  assert.match(source, /uniformWords\[18\] = bufferOffsets\.partBitRows/);
  assert.match(source, /uniformWords\[19\] = bufferOffsets\.activePartWords/);
});
