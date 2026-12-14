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
let globalActivePartWordsCapacity = 0;
let globalPartGridWordsUsed = 0;
let globalPartBitRowsWordsUsed = 0;
let globalActivePartWordsUsed = 0;
export interface NestingPartBufferOffsets {
    partGrid: number;
    partBitRows: number;
    activePartWords: number;
}

const uploadedPartBuffers = new Map<RasterizedPart, NestingPartBufferOffsets>();
const sheetMaskWordsCache = new WeakMap<Uint8Array, Map<string, Uint32Array>>();
const MAX_CACHED_PART_UPLOAD_BYTES = 64 * 1024 * 1024;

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

function growCapacity(required: number, current: number, maximum: number): number {
    if (required > maximum) {
        throw new RangeError(
            `Required WebGPU part data (${required * 4} bytes) exceeds the device storage-buffer limit (${maximum * 4} bytes).`
        );
    }
    let capacity = Math.max(256 * 256, current);
    while (capacity < required) capacity = Math.min(capacity * 2, maximum);
    return capacity;
}

function ensureBuffer(
    device: WebGpuDevice,
    current: WebGpuBuffer | null,
    requiredSize: number,
    usage: number
): { buffer: WebGpuBuffer; changed: boolean } {
    if (current && current.size >= requiredSize) return { buffer: current, changed: false };
    const maxStorageBufferSize = device.limits?.maxStorageBufferBindingSize;
    if ((usage & GPUBufferUsage.STORAGE) !== 0 &&
        maxStorageBufferSize !== undefined &&
        requiredSize > maxStorageBufferSize) {
        throw new RangeError(
            `Required WebGPU storage buffer (${requiredSize} bytes) exceeds the device limit (${maxStorageBufferSize} bytes).`
        );
    }
    current?.destroy();
    return {
        buffer: device.createBuffer({ size: Math.max(4, alignUp(requiredSize, 4)), usage }),
        changed: true,
    };
}

function uploadCachedPartBuffers(
    device: WebGpuDevice,
    uploadGrid: boolean,
    uploadBitRows: boolean,
    uploadActiveWords: boolean
): void {
    for (const [part, offsets] of uploadedPartBuffers) {
        if (uploadGrid && part.grid) {
            device.queue.writeBuffer(globalPartBufferGPU!, offsets.partGrid * 4, part.grid);
        }
        if (uploadBitRows && part.partBitRows) {
            device.queue.writeBuffer(globalPartBitRowsBufferGPU!, offsets.partBitRows * 4, part.partBitRows);
        }
        if (uploadActiveWords && part.activePartWordCoordinates) {
            device.queue.writeBuffer(
                globalActivePartWordsBufferGPU!,
                offsets.activePartWords * 4,
                part.activePartWordCoordinates
            );
        }
    }
}

export function resetPartUploadCache(): void {
    uploadedPartBuffers.clear();
    globalPartGridWordsUsed = 0;
    globalPartBitRowsWordsUsed = 0;
    globalActivePartWordsUsed = 0;
}

export function getPartBufferOffsets(part: RasterizedPart): NestingPartBufferOffsets {
    const offsets = uploadedPartBuffers.get(part);
    if (!offsets) {
        throw new Error('The rasterized part has not been uploaded to WebGPU.');
    }
    return offsets;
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
    let bindGroupsChanged = false;
    const ensure = (
        current: WebGpuBuffer | null,
        requiredSize: number,
        usage: number
    ): WebGpuBuffer => {
        const result = ensureBuffer(cachedDevice!, current, requiredSize, usage);
        bindGroupsChanged ||= result.changed;
        return result.buffer;
    };

    const requiredSheetSize = Math.max(1, globalSheetWordStride * sheetH_px) * 4;
    sheetBufferGPU = ensure(
        sheetBufferGPU,
        requiredSheetSize,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    );

    globalPartBufferCapacity = Math.max(globalPartBufferCapacity, 256 * 256);
    globalPartBufferGPU = ensure(
        globalPartBufferGPU,
        globalPartBufferCapacity * 4,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    );
    globalPartBitRowsBufferGPU = ensure(
        globalPartBitRowsBufferGPU,
        globalPartBufferCapacity * 4,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    );
    globalActivePartWordsCapacity = Math.max(
        globalActivePartWordsCapacity,
        globalPartBufferCapacity
    );
    globalActivePartWordsBufferGPU = ensure(
        globalActivePartWordsBufferGPU,
        globalActivePartWordsCapacity * 4,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    );
    globalUniformBuffer = ensure(
        globalUniformBuffer,
        80,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    );
    globalAtomicBestBuffer = ensure(
        globalAtomicBestBuffer,
        8,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    );

    const sheetWorkgroupCount = Math.ceil(sheetW_px / 16) * Math.ceil(sheetH_px / 16);
    globalWorkgroupBestBuffer = ensure(
        globalWorkgroupBestBuffer,
        Math.max(1, sheetWorkgroupCount) * 8,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    );
    globalPlacementCapacity = Math.max(1, globalPlacementCapacity);
    globalPlacementOutputBuffer = ensure(
        globalPlacementOutputBuffer,
        globalPlacementCapacity * 12,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
    );
    globalReadBuffer = ensure(
        globalReadBuffer,
        globalPlacementCapacity * 12,
        GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    );
    globalDrawUniformBuffer = ensure(
        globalDrawUniformBuffer,
        80,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    );
    globalSheetMaskActive = false;
    globalSheetMaskWords = null;
    globalSheetMaskWordOffset = 0;

    if (bindGroupsChanged || globalBindGroup === null || globalDrawBindGroup === null) {
        rebuildBindGroups(cachedDevice, computePipeline.getBindGroupLayout(0), drawPipeline.getBindGroupLayout(0));
    }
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
    const newParts: RasterizedPart[] = [];
    const pending = new Set<RasterizedPart>();
    let newGridWords = 0;
    let newBitRowsWords = 0;
    let newActiveWords = 0;
    for (const part of parts) {
        if (!part?.grid) continue;
        if (!part.partBitRows || !part.activePartWordCoordinates) {
            throw new Error('Rasterized parts must have packed bit rows before GPU upload.');
        }
        if (uploadedPartBuffers.has(part) || pending.has(part)) continue;
        pending.add(part);
        newParts.push(part);
        newGridWords += part.grid.length;
        newBitRowsWords += part.partBitRows.length;
        newActiveWords += part.activePartWordCoordinates.length;
    }

    const cachedAndPendingWords = globalPartGridWordsUsed + globalPartBitRowsWordsUsed +
        globalActivePartWordsUsed + newGridWords + newBitRowsWords + newActiveWords;
    if (newParts.length > 0 &&
        uploadedPartBuffers.size > 0 &&
        cachedAndPendingWords * 4 > MAX_CACHED_PART_UPLOAD_BYTES) {
        resetPartUploadCache();
        newParts.length = 0;
        pending.clear();
        newGridWords = 0;
        newBitRowsWords = 0;
        newActiveWords = 0;
        for (const part of parts) {
            if (!part?.grid || !part.partBitRows || !part.activePartWordCoordinates || pending.has(part)) {
                continue;
            }
            pending.add(part);
            newParts.push(part);
            newGridWords += part.grid.length;
            newBitRowsWords += part.partBitRows.length;
            newActiveWords += part.activePartWordCoordinates.length;
        }
    }

    const requiredDataWords = Math.max(
        globalPartGridWordsUsed + newGridWords,
        globalPartBitRowsWordsUsed + newBitRowsWords
    );
    const maxStorageBufferBindingSize = device.limits?.maxStorageBufferBindingSize;
    const maximumPartWords = maxStorageBufferBindingSize
        ? Math.floor(maxStorageBufferBindingSize / 4)
        : Number.MAX_SAFE_INTEGER;
    const requiredPartCapacity = growCapacity(
        requiredDataWords,
        globalPartBufferCapacity,
        maximumPartWords
    );
    const requiredActiveCapacity = Math.max(
        globalActivePartWordsCapacity,
        requiredPartCapacity +
            globalSheetWordStride * Math.max(0, sheetMaskHeight),
        globalActivePartWordsUsed + newActiveWords
    );
    const partBuffersGrow = requiredPartCapacity > globalPartBufferCapacity;
    const activeBufferGrows = requiredActiveCapacity > globalActivePartWordsCapacity;
    if (partBuffersGrow || activeBufferGrows) {
        await device.queue.onSubmittedWorkDone();
    }

    let bindGroupsChanged = false;
    let partGridBufferChanged = false;
    let partBitRowsBufferChanged = false;
    let activeWordsBufferChanged = false;
    if (partBuffersGrow) {
        globalPartBufferCapacity = requiredPartCapacity;
        const gridBuffer = ensureBuffer(
            device,
            globalPartBufferGPU,
            globalPartBufferCapacity * 4,
            GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        );
        globalPartBufferGPU = gridBuffer.buffer;
        partGridBufferChanged = gridBuffer.changed;
        const bitRowsBuffer = ensureBuffer(
            device,
            globalPartBitRowsBufferGPU,
            globalPartBufferCapacity * 4,
            GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        );
        globalPartBitRowsBufferGPU = bitRowsBuffer.buffer;
        partBitRowsBufferChanged = bitRowsBuffer.changed;
        bindGroupsChanged ||= gridBuffer.changed || bitRowsBuffer.changed;
    }
    if (activeBufferGrows) {
        globalActivePartWordsCapacity = requiredActiveCapacity;
        const activeWordsBuffer = ensureBuffer(
            device,
            globalActivePartWordsBufferGPU,
            globalActivePartWordsCapacity * 4,
            GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        );
        globalActivePartWordsBufferGPU = activeWordsBuffer.buffer;
        activeWordsBufferChanged = activeWordsBuffer.changed;
        bindGroupsChanged ||= activeWordsBuffer.changed;
    }

    if (partGridBufferChanged || partBitRowsBufferChanged || activeWordsBufferChanged) {
        uploadCachedPartBuffers(
            device,
            partGridBufferChanged,
            partBitRowsBufferChanged,
            activeWordsBufferChanged
        );
    }
    if (bindGroupsChanged) {
        rebuildBindGroups(
            device,
            pipelines.computePipeline.getBindGroupLayout(0),
            pipelines.drawPipeline.getBindGroupLayout(0)
        );
    }

    if (newParts.length === 0) return;
    const gridBatch = new Uint32Array(newGridWords);
    const bitRowsBatch = new Uint32Array(newBitRowsWords);
    const activeWordsBatch = new Uint32Array(newActiveWords);
    let gridOffset = globalPartGridWordsUsed;
    let bitRowsOffset = globalPartBitRowsWordsUsed;
    let activeWordsOffset = globalActivePartWordsUsed;
    let gridBatchOffset = 0;
    let bitRowsBatchOffset = 0;
    let activeWordsBatchOffset = 0;
    for (const part of newParts) {
        const partOffsets = {
            partGrid: gridOffset,
            partBitRows: bitRowsOffset,
            activePartWords: activeWordsOffset,
        };
        gridBatch.set(part.grid!, gridBatchOffset);
        bitRowsBatch.set(part.partBitRows!, bitRowsBatchOffset);
        activeWordsBatch.set(part.activePartWordCoordinates!, activeWordsBatchOffset);
        uploadedPartBuffers.set(part, partOffsets);
        gridOffset += part.grid!.length;
        bitRowsOffset += part.partBitRows!.length;
        activeWordsOffset += part.activePartWordCoordinates!.length;
        gridBatchOffset += part.grid!.length;
        bitRowsBatchOffset += part.partBitRows!.length;
        activeWordsBatchOffset += part.activePartWordCoordinates!.length;
    }

    if (gridBatch.length > 0) {
        device.queue.writeBuffer(globalPartBufferGPU!, globalPartGridWordsUsed * 4, gridBatch);
    }
    if (bitRowsBatch.length > 0) {
        device.queue.writeBuffer(globalPartBitRowsBufferGPU!, globalPartBitRowsWordsUsed * 4, bitRowsBatch);
    }
    if (activeWordsBatch.length > 0) {
        device.queue.writeBuffer(globalActivePartWordsBufferGPU!, globalActivePartWordsUsed * 4, activeWordsBatch);
    }
    globalPartGridWordsUsed = gridOffset;
    globalPartBitRowsWordsUsed = bitRowsOffset;
    globalActivePartWordsUsed = activeWordsOffset;
}