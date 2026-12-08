export interface WebGpuBuffer {
    size: number;
    destroy(): void;
    mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
    getMappedRange(offset?: number, size?: number): ArrayBuffer;
    unmap(): void;
}

export interface WebGpuPipeline {
    getBindGroupLayout(index: number): unknown;
}

export interface WebGpuShaderModule {
    readonly label: string;
    getCompilationInfo(): Promise<{
        messages: readonly {
            type: string;
            lineNum: number;
            linePos: number;
            message: string;
            length: number;
            offset: number;
        }[];
    }>;
}

export interface WebGpuPipelineLayout {
    readonly label: string;
}

type BivariantMethod<Arguments extends unknown[], Result> = {
    bivarianceHack(...args: Arguments): Result;
}['bivarianceHack'];

export interface NestingGpuComputePass {
    setPipeline(pipeline: unknown): void;
    setBindGroup(index: number, bindGroup: unknown): void;
    dispatchWorkgroups(x: number, y?: number, z?: number): void;
    end(): void;
}

export interface NestingGpuCommandEncoder {
    beginComputePass(): NestingGpuComputePass;
    finish(): unknown;
}

export interface WebGpuCommandEncoder extends NestingGpuCommandEncoder {
    clearBuffer(buffer: WebGpuBuffer, offset?: number, size?: number): void;
    copyBufferToBuffer(
        source: WebGpuBuffer,
        sourceOffset: number,
        destination: WebGpuBuffer,
        destinationOffset: number,
        size: number
    ): void;
    finish(): unknown;
}

export interface NestingGpuPipelines {
    computePipeline: WebGpuPipeline;
    reductionPipeline: WebGpuPipeline;
    saveCoarsePipeline: WebGpuPipeline;
    saveRefinedPipeline: WebGpuPipeline;
    drawPipeline: WebGpuPipeline;
}

export interface WebGpuDevice {
    destroyed?: boolean;
    limits?: { maxStorageBufferBindingSize?: number };
    queue: {
        onSubmittedWorkDone(): Promise<void>;
        writeBuffer(
            buffer: WebGpuBuffer,
            bufferOffset: number,
            data: ArrayBuffer | ArrayBufferView,
            dataOffset?: number,
            size?: number
        ): void;
        submit(commands: unknown[]): void;
    };
    createBuffer(descriptor: { size: number; usage: number }): WebGpuBuffer;
    createShaderModule(descriptor: { label: string; code: string }): WebGpuShaderModule;
    createBindGroupLayout(descriptor: { entries: unknown[] }): unknown;
    createPipelineLayout(descriptor: { bindGroupLayouts: unknown[] }): WebGpuPipelineLayout;
    createComputePipelineAsync: BivariantMethod<
        [{
            layout: WebGpuPipelineLayout | 'auto';
            compute: { module: WebGpuShaderModule; entryPoint: string };
        }],
        Promise<WebGpuPipeline>
    >;
    createBindGroup(descriptor: { layout: unknown; entries: unknown[] }): unknown;
    createCommandEncoder(): WebGpuCommandEncoder;
}

export interface GpuReadbackProfile {
    gpuQueueSubmitCpuMs: number;
    gpuReadbackWaitMs: number;
}

export interface SheetPlacement {
    x: number;
    y: number;
    placed: boolean;
}

export interface NestingGpuResources {
    uniformBuffer: WebGpuBuffer;
    partBuffer: WebGpuBuffer;
    partBitRowsBuffer: WebGpuBuffer;
    activePartWordsBuffer: WebGpuBuffer;
    atomicBestBuffer: WebGpuBuffer;
    placementOutputBuffer: WebGpuBuffer;
    workgroupBestBuffer: WebGpuBuffer;
    geometryBuffer: WebGpuBuffer;
    drawUniformBuffer: WebGpuBuffer;
    bindGroup: unknown;
    drawBindGroup: unknown;
}
