import SHADER_CODE from './nesting-shader.wgsl';
import type { NestingGpuPipelines, WebGpuDevice } from './webgpu-types';

declare const GPUShaderStage: { COMPUTE: number };

export async function createNestingGpuPipelines(
    device: WebGpuDevice
): Promise<NestingGpuPipelines> {
    const shaderModule = device.createShaderModule({
        label: 'Nesting shader',
        code: SHADER_CODE,
    });
    const compilationInfo = await shaderModule.getCompilationInfo();
    const shaderErrors = compilationInfo.messages.filter((message) => message.type === 'error');
    if (shaderErrors.length > 0) {
        const diagnostics = shaderErrors.map((message) =>
            `WGSL ${message.lineNum}:${message.linePos} ${message.message}`
        );
        throw new Error(`Nesting shader compilation failed:\n${diagnostics.join('\n')}`);
    }

    const bindGroupLayout = device.createBindGroupLayout({
        entries: [0, 1, 2, 4, 5, 6, 7, 8].map((binding) => ({
            binding,
            visibility: GPUShaderStage.COMPUTE,
            buffer: {
                type: binding === 0
                    ? 'uniform'
                    : binding === 2 || binding === 5 || binding === 7
                        ? 'read-only-storage'
                        : 'storage',
            },
        })),
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
    const createPipeline = (entryPoint: string) => device.createComputePipelineAsync({
        layout: pipelineLayout,
        compute: { module: shaderModule, entryPoint },
    });

    const computePipeline = await createPipeline('main');
    const reduceAndDrawPipeline = await createPipeline('reduce_and_draw_main');
    const drawPipeline = await createPipeline('draw_part_main');

    return {
        computePipeline,
        reduceAndDrawPipeline,
        drawPipeline,
    };
}
