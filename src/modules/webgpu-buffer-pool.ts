import { createNestingGpuPipelines } from './webgpu-pipeline-setup';
import { createWebGpuSheetMaskWords } from './webgpu-sheet-mask';

import type { RasterizedPart } from '../workers/nesting-contracts';
import type {
    GpuReadbackProfile,
    NestingGpuResources,
    NestingGpuPipelines,
    SheetPlacement,
    WebGpuBuffer,
    WebGpuDevice,
    WebGpuPipeline,
} from './webgpu-types';

export type {
    GpuReadbackProfile,
    NestingGpuComputePass,
    NestingGpuCommandEncoder,
    NestingGpuPipelines,
    NestingGpuResources,
    SheetPlacement,
    WebGpuBuffer,
    WebGpuDevice,
    WebGpuPipeline,
} from './webgpu-types';

interface WebGpuAdapter {
    requestDevice(): Promise<WebGpuDevice>;
}

interface WebGpu {
    requestAdapter(options: { powerPreference: 'high-performance' }): Promise<WebGpuAdapter | null>;
}

declare const GPUBufferUsage: {
    STORAGE: number;
    COPY_DST: number;
    UNIFORM: number;
    COPY_SRC: number;
    MAP_READ: number;
};
declare const GPUMapMode: { READ: number };

export let cachedDevice: WebGpuDevice | null = null;
export let computePipeline: WebGpuPipeline | null = null;
export let reduceAndDrawPipeline: WebGpuPipeline | null = null;
export let drawPipeline: WebGpuPipeline | null = null;

export let sheetBufferGPU: WebGpuBuffer | null = null;
export let globalUniformBuffer: WebGpuBuffer | null = null;
export let globalPartBufferGPU: WebGpuBuffer | null = null;
export let globalPartBitRowsBufferGPU: WebGpuBuffer | null = null;
export let globalActivePartWordsBufferGPU: WebGpuBuffer | null = null;
export let globalAtomicBestBuffer: WebGpuBuffer | null = null;
export let globalReadBuffer: WebGpuBuffer | null = null;
export let globalPlacementOutputBuffer: WebGpuBuffer | null = null;
export let globalWorkgroupBestBuffer: WebGpuBuffer | null = null;
export let globalBindGroup: unknown = null;
export let globalDrawUniformBuffer: WebGpuBuffer | null = null;
export let globalDrawBindGroup: unknown = null;
export let globalPartBufferCapacity = 0;
export let globalPlacementCapacity = 0;
export let globalSheetWordStride = 0;
export let globalSheetMaskActive = false;
export let globalSheetMaskWords: Uint32Array | null = null;
export let globalSheetMaskWordOffset = 0;
let globalWorkgroupBestBaseSize = 0;
let globalActivePartWordsCapacity = 0;
const sheetMaskWordsCache = new WeakMap<Uint8Array, Map<string, Uint32Array>>();

export function getNestingGpuResources(): NestingGpuResources {
    const requiredBuffer = (buffer: WebGpuBuffer | null, name: string): WebGpuBuffer => {
        if (!buffer) throw new Error(`WebGPU ${name} is not initialized.`);
        return buffer;
    };
    const requiredBindGroup = (bindGroup: unknown, name: string): unknown => {
        if (bindGroup === null) throw new Error(`WebGPU ${name} is not initialized.`);
        return bindGroup;
    };
    return {
        uniformBuffer: requiredBuffer(globalUniformBuffer, 'uniform buffer'),
        partBuffer: requiredBuffer(globalPartBufferGPU, 'part buffer'),
        partBitRowsBuffer: requiredBuffer(globalPartBitRowsBufferGPU, 'part bit rows buffer'),
        activePartWordsBuffer: requiredBuffer(globalActivePartWordsBufferGPU, 'active part words buffer'),
        atomicBestBuffer: requiredBuffer(globalAtomicBestBuffer, 'atomic best buffer'),
        placementOutputBuffer: requiredBuffer(globalPlacementOutputBuffer, 'placement output buffer'),
        workgroupBestBuffer: requiredBuffer(globalWorkgroupBestBuffer, 'workgroup best buffer'),
        drawUniformBuffer: requiredBuffer(globalDrawUniformBuffer, 'draw uniform buffer'),
        bindGroup: requiredBindGroup(globalBindGroup, 'bind group'),
        drawBindGroup: requiredBindGroup(globalDrawBindGroup, 'draw bind group'),
    };
}

function alignUp(value: number, multiple: number): number {
    return Math.ceil(value / multiple) * multiple;
}

function getPartBufferCapacity(partW: number, partH: number): number {
    const stride = alignUp(Math.max(16, partW), 16);
    const height = Math.max(16, partH);
    return Math.max(256 * 256, stride * height);
}

function rebuildBindGroups(
    device: WebGpuDevice,
    computeLayout: unknown,
    drawLayout: unknown
): void {
    globalBindGroup = device.createBindGroup({
        layout: computeLayout,
        entries: [
            { binding: 0, resource: { buffer: globalUniformBuffer } },
            { binding: 1, resource: { buffer: sheetBufferGPU } },
            { binding: 2, resource: { buffer: globalPartBufferGPU } },
            { binding: 4, resource: { buffer: globalAtomicBestBuffer } },
            { binding: 5, resource: { buffer: globalPartBitRowsBufferGPU } },
            { binding: 6, resource: { buffer: globalPlacementOutputBuffer } },
            { binding: 7, resource: { buffer: globalActivePartWordsBufferGPU } },
            { binding: 8, resource: { buffer: globalWorkgroupBestBuffer } },
        ]
    });

    globalDrawBindGroup = device.createBindGroup({
        layout: drawLayout,
        entries: [
            { binding: 0, resource: { buffer: globalDrawUniformBuffer } },
            { binding: 1, resource: { buffer: sheetBufferGPU } },
            { binding: 2, resource: { buffer: globalPartBufferGPU } },
            { binding: 4, resource: { buffer: globalAtomicBestBuffer } },
            { binding: 5, resource: { buffer: globalPartBitRowsBufferGPU } },
            { binding: 6, resource: { buffer: globalPlacementOutputBuffer } },
            { binding: 7, resource: { buffer: globalActivePartWordsBufferGPU } },
            { binding: 8, resource: { buffer: globalWorkgroupBestBuffer } },
        ]
    });
}

export async function initWebGPU(
    sheetW_px: number,
    sheetH_px: number
): Promise<{ device: WebGpuDevice; pipelines: NestingGpuPipelines }> {
    if (cachedDevice && computePipeline && reduceAndDrawPipeline && drawPipeline) {
        reinitSheetBuffer(sheetW_px, sheetH_px);
        return { device: cachedDevice, pipelines: { computePipeline, reduceAndDrawPipeline, drawPipeline } };
    }

    const gpu = (navigator as { gpu?: WebGpu }).gpu;
    if (!gpu) throw new Error('WebGPU is not supported by your browser.');
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error('No compatible GPU adapter found.');
    const device = await adapter.requestDevice();
    cachedDevice = device;

    const pipelines = await createNestingGpuPipelines(device);
    computePipeline = pipelines.computePipeline;
    reduceAndDrawPipeline = pipelines.reduceAndDrawPipeline;
    drawPipeline = pipelines.drawPipeline;

    reinitSheetBuffer(sheetW_px, sheetH_px);
    return { device, pipelines };
}

export function reinitSheetBuffer(sheetW_px: number, sheetH_px: number): void {
    if (!cachedDevice || !computePipeline || !drawPipeline) {
        throw new Error('WebGPU must be initialized before creating sheet buffers.');
    }
    globalSheetWordStride = Math.ceil(sheetW_px / 32);
    const sheetSize = globalSheetWordStride * sheetH_px * 4;
    
    const buffers = [sheetBufferGPU, globalUniformBuffer, globalPartBufferGPU, globalPartBitRowsBufferGPU, globalActivePartWordsBufferGPU, globalAtomicBestBuffer, globalReadBuffer, globalPlacementOutputBuffer, globalWorkgroupBestBuffer, globalDrawUniformBuffer];
    buffers.forEach((buffer) => buffer?.destroy());

    sheetBufferGPU = cachedDevice.createBuffer({ size: sheetSize, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    globalUniformBuffer = cachedDevice.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    globalPartBufferCapacity = 256 * 256;
    globalPartBufferGPU = cachedDevice.createBuffer({ size: globalPartBufferCapacity * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    globalPartBitRowsBufferGPU = cachedDevice.createBuffer({ size: globalPartBufferCapacity * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    globalActivePartWordsBufferGPU = cachedDevice.createBuffer({ size: globalPartBufferCapacity * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    globalActivePartWordsCapacity = globalPartBufferCapacity;
    globalAtomicBestBuffer = cachedDevice.createBuffer({ size: 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    globalReadBuffer = cachedDevice.createBuffer({ size: 12, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    globalPlacementOutputBuffer = cachedDevice.createBuffer({ size: 12, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    
    const sheetWorkgroupCount = Math.ceil(sheetW_px / 16) * Math.ceil(sheetH_px / 16);
    globalWorkgroupBestBaseSize = Math.max(1, sheetWorkgroupCount) * 8;
    globalWorkgroupBestBuffer = cachedDevice.createBuffer({ size: globalWorkgroupBestBaseSize, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    globalPlacementCapacity = 1;
    globalDrawUniformBuffer = cachedDevice.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    globalSheetMaskActive = false;
    globalSheetMaskWords = null;
    globalSheetMaskWordOffset = 0;

    rebuildBindGroups(cachedDevice, computePipeline.getBindGroupLayout(0), drawPipeline.getBindGroupLayout(0));
}

export function ensurePlacementBufferCapacity(
    device: WebGpuDevice,
    requiredCount: number
): void {
    if (!globalPlacementOutputBuffer || !globalReadBuffer || !computePipeline || !drawPipeline) {
        throw new Error('WebGPU placement buffers are not initialized.');
    }
    const requiredCapacity = Math.max(1, requiredCount);
    if (requiredCapacity > globalPlacementCapacity) {
        globalPlacementCapacity = 2 ** Math.ceil(Math.log2(requiredCapacity));
        globalPlacementOutputBuffer.destroy();
        globalReadBuffer.destroy();
        globalPlacementOutputBuffer = device.createBuffer({ size: globalPlacementCapacity * 12, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        globalReadBuffer = device.createBuffer({ size: globalPlacementCapacity * 12, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        rebuildBindGroups(device, computePipeline.getBindGroupLayout(0), drawPipeline.getBindGroupLayout(0));
    }
}

export function beginSheetOnGPU(
    device: WebGpuDevice,
    placementCount = 1,
    outputOffset = 0,
    sheetMask?: Uint8Array,
    sheetMaskWidth?: number,
    sheetMaskHeight?: number
): void {
    if (!sheetBufferGPU || !device) return;
    let packedSheetMask: Uint32Array | null = null;
    if (sheetMask) {
        if (sheetMaskWidth === undefined || sheetMaskHeight === undefined) {
            throw new RangeError('The sheet mask width and height are required.');
        }
        const sheetHeightCapacity = sheetBufferGPU.size / (globalSheetWordStride * 4);
        if (sheetMaskWidth > globalSheetWordStride * 32 ||
            sheetMaskHeight > sheetHeightCapacity) {
            throw new RangeError('The sheet mask exceeds the configured WebGPU sheet dimensions.');
        }
        let cachedWords = sheetMaskWordsCache.get(sheetMask);
        if (!cachedWords) {
            cachedWords = new Map<string, Uint32Array>();
            sheetMaskWordsCache.set(sheetMask, cachedWords);
        }
        const cacheKey = `${sheetMaskWidth}:${sheetMaskHeight}:${globalSheetWordStride}`;
        packedSheetMask = cachedWords.get(cacheKey) || null;
        if (!packedSheetMask) {
            packedSheetMask = createWebGpuSheetMaskWords(
                sheetMask,
                sheetMaskWidth,
                sheetMaskHeight,
                globalSheetWordStride
            );
            cachedWords.set(cacheKey, packedSheetMask);
        }
    }
    const sheetMaskWordOffset = packedSheetMask ? globalPartBufferCapacity : 0;
    const activePartWordsBuffer = globalActivePartWordsBufferGPU;
    if (packedSheetMask &&
        (!activePartWordsBuffer ||
            (sheetMaskWordOffset + packedSheetMask.length) * 4 >
                activePartWordsBuffer.size)) {
        throw new RangeError('Prepare the active-word buffer for the sheet mask before nesting.');
    }
    ensurePlacementBufferCapacity(device, outputOffset + Math.max(1, placementCount));
    if (!globalWorkgroupBestBuffer || !globalPlacementOutputBuffer || !computePipeline || !drawPipeline) {
        throw new Error('WebGPU sheet buffers are not initialized.');
    }
    device.queue.writeBuffer(globalPlacementOutputBuffer, outputOffset * 12, new Uint32Array(Math.max(1, placementCount) * 3));
    const commandEncoder = device.createCommandEncoder();
    commandEncoder.clearBuffer(sheetBufferGPU);
    device.queue.submit([commandEncoder.finish()]);
    globalSheetMaskWords = packedSheetMask;
    globalSheetMaskActive = packedSheetMask !== null;
    globalSheetMaskWordOffset = sheetMaskWordOffset;
    if (packedSheetMask) {
        if (!activePartWordsBuffer) {
            throw new Error('WebGPU active-word buffer is not initialized.');
        }
        device.queue.writeBuffer(
            activePartWordsBuffer,
            globalSheetMaskWordOffset * 4,
            packedSheetMask
        );
    }
}

export async function readSheetPlacements(
    device: WebGpuDevice,
    placementCount: number,
    profile: GpuReadbackProfile | null = null,
    outputOffset = 0
): Promise<SheetPlacement[]> {
    if (!globalPlacementOutputBuffer || !globalReadBuffer) {
        throw new Error('WebGPU placement buffers are not initialized.');
    }
    if (placementCount <= 0) return [];
    const byteLength = placementCount * 12;
    const commandEncoder = device.createCommandEncoder();
    commandEncoder.copyBufferToBuffer(globalPlacementOutputBuffer, outputOffset * 12, globalReadBuffer, 0, byteLength);
    const submitStartedAt = profile ? performance.now() : 0;
    device.queue.submit([commandEncoder.finish()]);
    if (profile) {
        profile.gpuQueueSubmitCpuMs += performance.now() - submitStartedAt;
    }

    const readbackStartedAt = profile ? performance.now() : 0;
    await globalReadBuffer.mapAsync(GPUMapMode.READ, 0, byteLength);
    if (profile) {
        profile.gpuReadbackWaitMs += performance.now() - readbackStartedAt;
    }
    const mapped = new Uint32Array(globalReadBuffer.getMappedRange(0, byteLength));
    const placements = Array.from({ length: placementCount }, (_, index) => {
        const offset = index * 3;
        return { x: mapped[offset], y: mapped[offset + 1], placed: mapped[offset + 2] === 1 };
    });
    globalReadBuffer.unmap();
    return placements;
}

export async function preparePartBuffers(
    device: WebGpuDevice,
    pipelines: NestingGpuPipelines,
    parts: Array<RasterizedPart | null | undefined>,
    sheetMaskHeight = 0
): Promise<void> {
    let requiredPartCapacity = globalPartBufferCapacity;
    parts.forEach(part => {
        if (part) requiredPartCapacity = Math.max(
            requiredPartCapacity,
            getPartBufferCapacity(part.w, part.h)
        );
    });
    const requiredActiveWordsCapacity = requiredPartCapacity +
        globalSheetWordStride * Math.max(0, sheetMaskHeight);
    if (requiredPartCapacity <= globalPartBufferCapacity &&
        requiredActiveWordsCapacity <= globalActivePartWordsCapacity) return;

    await device.queue.onSubmittedWorkDone();
    if (requiredPartCapacity > globalPartBufferCapacity) {
        globalPartBufferCapacity = requiredPartCapacity;
        globalPartBufferGPU?.destroy();
        globalPartBitRowsBufferGPU?.destroy();
        globalPartBufferGPU = device.createBuffer({
            size: globalPartBufferCapacity * 4,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        globalPartBitRowsBufferGPU = device.createBuffer({
            size: globalPartBufferCapacity * 4,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
    }
    if (requiredActiveWordsCapacity > globalActivePartWordsCapacity) {
        globalActivePartWordsBufferGPU?.destroy();
        globalActivePartWordsCapacity = requiredActiveWordsCapacity;
        globalActivePartWordsBufferGPU = device.createBuffer({
            size: globalActivePartWordsCapacity * 4,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
    }
    rebuildBindGroups(device, pipelines.computePipeline.getBindGroupLayout(0), pipelines.drawPipeline.getBindGroupLayout(0));
}