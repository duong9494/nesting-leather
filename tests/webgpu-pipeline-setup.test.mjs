import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/webgpu-pipeline-setup.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const context = vm.createContext({ GPUShaderStage: { COMPUTE: 4 } });
const pipelineModule = new vm.SourceTextModule(outputText, {
  context,
  identifier: moduleUrl.href,
});

await pipelineModule.link((specifier) => {
  assert.equal(specifier, './nesting-shader.wgsl');
  return new vm.SyntheticModule(['default'], function initializeShader() {
    this.setExport('default', 'shader source');
  }, { context });
});
await pipelineModule.evaluate();
const { createNestingGpuPipelines } = pipelineModule.namespace;

function createDevice(compilationMessages = []) {
  const createdEntries = [];
  const createdPipelines = [];
  const device = {
    createdEntries,
    createdPipelines,
    createShaderModule(descriptor) {
      assert.equal(descriptor.code, 'shader source');
      return {
        async getCompilationInfo() {
          return { messages: compilationMessages };
        },
      };
    },
    createBindGroupLayout(descriptor) {
      createdEntries.push(descriptor.entries);
      return { type: 'bind-group-layout' };
    },
    createPipelineLayout(descriptor) {
      assert.equal(descriptor.bindGroupLayouts[0].type, 'bind-group-layout');
      return { type: 'pipeline-layout' };
    },
    async createComputePipelineAsync(descriptor) {
      createdPipelines.push(descriptor.compute.entryPoint);
      return { entryPoint: descriptor.compute.entryPoint };
    },
  };
  return device;
}

test('creates the compute pipelines with the expected bindings and entry points', async () => {
  const device = createDevice();
  const pipelines = await createNestingGpuPipelines(device);

  assert.deepEqual(
    Array.from(device.createdEntries[0], ({ binding }) => binding),
    [0, 1, 2, 3, 4, 5, 6, 7, 8]
  );
  assert.deepEqual(
    Array.from(device.createdEntries[0], ({ buffer }) => buffer.type),
    ['uniform', 'storage', 'read-only-storage', 'read-only-storage', 'storage',
      'read-only-storage', 'storage', 'read-only-storage', 'storage']
  );
  assert.deepEqual(device.createdPipelines, [
    'main',
    'reduction_main',
    'save_coarse_placement',
    'save_refined_placement',
    'draw_part_main',
  ]);
  assert.equal(pipelines.computePipeline.entryPoint, 'main');
  assert.equal(pipelines.drawPipeline.entryPoint, 'draw_part_main');
});

test('reports WGSL compilation diagnostics before creating pipelines', async () => {
  const device = createDevice([
    { type: 'error', lineNum: 12, linePos: 7, message: 'invalid expression' },
  ]);

  await assert.rejects(
    createNestingGpuPipelines(device),
    /Nesting shader compilation failed:\nWGSL 12:7 invalid expression/
  );
  assert.deepEqual(device.createdPipelines, []);
});
