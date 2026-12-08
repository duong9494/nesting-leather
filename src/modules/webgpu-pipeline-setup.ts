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
        entries: Array.from({ length: 9 }, (_, index) => ({
            binding: index,
            visibility: GPUShaderStage.COMPUTE,
            buffer: {
                type: index === 0
                    ? 'uniform'
                    : index === 2 || index === 3 || index === 5 || index === 7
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
    const reductionPipeline = await createPipeline('reduction_main');
    const saveCoarsePipeline = await createPipeline('save_coarse_placement');
    const saveRefinedPipeline = await createPipeline('save_refined_placement');
    const drawPipeline = await createPipeline('draw_part_main');

    return {
        computePipeline,
        reductionPipeline,
        saveCoarsePipeline,
        saveRefinedPipeline,
        drawPipeline,
    };
}
