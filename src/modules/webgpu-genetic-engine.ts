import * as pool from './webgpu-buffer-pool';
import type { RasterizedPart } from '../workers/nesting-contracts';
import type {
    NestingGpuCommandEncoder,
    NestingGpuPipelines,
    WebGpuDevice,
} from './webgpu-buffer-pool';

export interface NestingPlacementProfile {
    gpuQueueSubmitCpuMs: number;
    firstPartOriginShortcutCount: number;
    candidatePositions: number;
    estimatedPartMaskWordChecks: number;
}

export interface NestingPlacementOptions {
    sheetPaddingPX?: number;
    partClearancePX?: number;
    profile?: NestingPlacementProfile | null;
}

export function createPartBitRows(
    part: RasterizedPart
): Uint32Array {
    const wordStride = Math.ceil(part.w / 32);
    const bitRows = new Uint32Array(wordStride * part.h);
    for (let y = 0; y < part.h; y += 1) {
        for (let x = 0; x < part.w; x += 1) {
            if (part.grid?.[y * part.w + x] === 1) {
                bitRows[y * wordStride + (x >>> 5)] |= 1 << (x & 31);
            }
        }
    }
    return bitRows;
}

export function collectActivePartWordCoordinates(
    bitRows: Uint32Array,
    wordStride: number,
    height: number
): Uint32Array {
    const coordinates: number[] = [];
    for (let y = 0; y < height; y += 1) {
        for (let wordX = 0; wordX < wordStride; wordX += 1) {
            if (bitRows[y * wordStride + wordX] !== 0) coordinates.push(((y << 16) | wordX) >>> 0);
        }
    }
    return Uint32Array.from(coordinates);
}

export function nestOnePart(
    device: WebGpuDevice | null | undefined,
    pipelines: NestingGpuPipelines,
    part: RasterizedPart | null | undefined,
    sheetW_px: number,
    sheetH_px: number,
    outputIndex: number,
    outputBase = 0,
    nestingOptions: NestingPlacementOptions = {}
): boolean {
    if (!part?.grid || !device || device.destroyed) return false;
    const gpu = pool.getNestingGpuResources();
    const {
        sheetPaddingPX = 0,
        partClearancePX = 0,
        profile = null,
    } = nestingOptions && typeof nestingOptions === 'object' ? nestingOptions : {};
    if (!Number.isSafeInteger(partClearancePX) || partClearancePX < 0) {
        throw new RangeError('Part clearance must be a non-negative integer number of pixels.');
    }
    if (!Number.isSafeInteger(sheetPaddingPX) || sheetPaddingPX < 0) {
        throw new RangeError('Sheet padding must be a non-negative integer number of pixels.');
    }
    const isProfiling = profile !== null && typeof profile === 'object';
    const candidateW = sheetW_px - part.w + 1;
    const candidateH = sheetH_px - part.h + 1;
    if (candidateW <= 0 || candidateH <= 0) return false;
    if (
        sheetPaddingPX * 2 + part.w > sheetW_px ||
        sheetPaddingPX * 2 + part.h > sheetH_px
    ) return false;

    const partBitRows = part.partBitRows || createPartBitRows(part);
    const activePartWordCoordinates = part.activePartWordCoordinates || collectActivePartWordCoordinates(partBitRows, Math.ceil(part.w / 32), part.h);
    if (partBitRows.length === 0 || activePartWordCoordinates.length === 0) return false;

    const uniformData = new ArrayBuffer(80);
    const uniformWords = new Uint32Array(uniformData);
    const uniformFloats = new Float32Array(uniformData);
    uniformWords.set([
        sheetW_px,
        sheetH_px,
        part.w,
        part.h,
        outputIndex,
        pool.globalSheetWordStride,
        part.w,
        activePartWordCoordinates.length,
    ]);
    uniformFloats[8] = 0;
    uniformFloats[9] = 0;
    uniformWords[10] = 0;
    uniformWords[11] = sheetPaddingPX;
    uniformWords[12] = 0;
    uniformWords[13] = partClearancePX;
    uniformWords[14] = 0;
    uniformWords[15] = 1;
    if (pool.globalSheetMaskActive && !pool.globalSheetMaskWords) {
        throw new Error('The active WebGPU sheet mask is missing.');
    }
    uniformWords[16] = (pool.globalSheetMaskActive ? 4 : 0) |
        (pool.globalSheetMaskWordOffset << 3);
    uniformWords[17] = 0;
    uniformWords[18] = 0;
    uniformWords[19] = 0;
    device.queue.writeBuffer(gpu.uniformBuffer, 0, uniformData);
    device.queue.writeBuffer(gpu.partBuffer, 0, part.grid);
    device.queue.writeBuffer(gpu.partBitRowsBuffer, 0, partBitRows);
    device.queue.writeBuffer(gpu.activePartWordsBuffer, 0, activePartWordCoordinates);
    device.queue.writeBuffer(gpu.drawUniformBuffer, 0, uniformData);

    const submit = (encoder: NestingGpuCommandEncoder): void => {
        const submitStartedAt = isProfiling ? performance.now() : 0;
        device.queue.submit([encoder.finish()]);
        if (isProfiling) {
            profile.gpuQueueSubmitCpuMs += performance.now() - submitStartedAt;
        }
    };

    if (outputIndex === outputBase && !pool.globalSheetMaskActive) {
        const firstX = sheetPaddingPX;
        const firstY = sheetPaddingPX;
        if (
            firstX >= candidateW ||
            firstY >= candidateH ||
            firstX + part.w > sheetW_px - sheetPaddingPX ||
            firstY + part.h > sheetH_px - sheetPaddingPX
        ) {
            return false;
        }
        if (isProfiling) profile.firstPartOriginShortcutCount += 1;
        const firstIndex = firstY * candidateW + firstX;
        device.queue.writeBuffer(gpu.atomicBestBuffer, 0, new Uint32Array([1, firstIndex]));
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipelines.drawPipeline);
        pass.setBindGroup(0, gpu.drawBindGroup);
        pass.dispatchWorkgroups(Math.max(1, Math.ceil(part.w / 16)), Math.max(1, Math.ceil(part.h / 16)), 1);
        pass.end();
        submit(encoder);
        return true;
    }

    if (isProfiling) {
        const candidatePositions = candidateW * candidateH;
        profile.candidatePositions += candidatePositions;
        profile.estimatedPartMaskWordChecks +=
            candidatePositions * activePartWordCoordinates.length;
    }
    device.queue.writeBuffer(gpu.atomicBestBuffer, 0, new Uint32Array([0, 0xffffffff]));
    const encoder = device.createCommandEncoder();
    const searchPass = encoder.beginComputePass();
    searchPass.setPipeline(pipelines.computePipeline);
    searchPass.setBindGroup(0, gpu.bindGroup);
    searchPass.dispatchWorkgroups(
        Math.max(1, Math.ceil(candidateW / 16)),
        Math.max(1, Math.ceil(candidateH / 16)),
        1
    );
    searchPass.end();

    const reduceAndDrawPass = encoder.beginComputePass();
    reduceAndDrawPass.setPipeline(pipelines.reduceAndDrawPipeline);
    reduceAndDrawPass.setBindGroup(0, gpu.bindGroup);
    reduceAndDrawPass.dispatchWorkgroups(1, 1, 1);
    reduceAndDrawPass.end();
    submit(encoder);
    return true;
}