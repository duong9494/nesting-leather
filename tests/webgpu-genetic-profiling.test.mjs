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
    getNestingGpuResources() {
      return {
        uniformBuffer: this.globalUniformBuffer,
        partBuffer: this.globalPartBufferGPU,
        partBitRowsBuffer: this.globalPartBitRowsBufferGPU,
        activePartWordsBuffer: this.globalActivePartWordsBufferGPU,
        atomicBestBuffer: this.globalAtomicBestBuffer,
        placementOutputBuffer: {},
        workgroupBestBuffer: {},
        geometryBuffer: {},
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
  const createPass = () => ({
    setPipeline() {},
    setBindGroup() {},
    dispatchWorkgroups() {},
    end() {},
  });
  return {
    queueSubmissions,
    destroyed: false,
    queue: {
      writeBuffer() {},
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

test('nesting profile records search domain and first-part placement shortcut', () => {
  const device = createDevice();
  const pipelines = {
    computePipeline: {},
    reductionPipeline: {},
    saveCoarsePipeline: {},
    saveRefinedPipeline: {},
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
    geometryPartCount: 2,
    pixelsPerMM: 1,
    positionSubpixelScale: 16,
    interlockingPreference: true,
    profile,
  };

  assert.equal(nestOnePart(device, pipelines, part, 20, 20, 0, 0, options), true);
  assert.equal(nestOnePart(device, pipelines, part, 20, 20, 1, 0, options), true);

  assert.equal(profile.firstPartOriginShortcutCount, 1);
  assert.equal(profile.candidatePositions, 18 * 17 + 33 * 33);
  assert.equal(
    profile.estimatedPartMaskWordChecks,
    (18 * 17 + 33 * 33) * part.activePartWordCoordinates.length
  );
  assert.equal(device.queueSubmissions.length, 3);
  assert(profile.gpuQueueSubmitCpuMs >= 0);
});

test('nestOnePart writes the interlocking preference into the shader uniform block', () => {
  const source = readFileSync(engineUrl, 'utf8');

  assert.match(source, /new ArrayBuffer\(80\)/);
  assert.match(
    source,
    /uniformWords\[16\] = \(interlockingPreference \? 1 : 0\) \|\s*\(allowInterlocking \? 2 : 0\) \|\s*\(pool\.globalSheetMaskActive \? 4 : 0\) \|\s*\(pool\.globalSheetMaskWordOffset << 3\)/
  );
});
