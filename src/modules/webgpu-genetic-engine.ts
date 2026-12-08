import * as pool from './webgpu-buffer-pool';
import type { RasterizedPart } from '../workers/nesting-contracts';
import type {
    NestingGpuCommandEncoder,
    NestingGpuPipelines,
    WebGpuDevice,
} from './webgpu-buffer-pool';

export interface NestingGeometryProfile {
    gpuQueueSubmitCpuMs: number;
    firstPartOriginShortcutCount: number;
    candidatePositions: number;
    estimatedPartMaskWordChecks: number;
}

export interface NestingGeometryOptions {
    geometryPartIndex?: number;
    geometryPartCount?: number;
    pixelsPerMM?: number;
    clearanceMM?: number;
    sheetPaddingPX?: number;
    positionSubpixelScale?: number;
    interlockingPreference?: boolean;
    allowInterlocking?: boolean;
    profile?: NestingGeometryProfile | null;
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
    geometryOptions: NestingGeometryOptions = {}
): boolean {
    if (!part?.grid || !device || device.destroyed) return false;
    const gpu = pool.getNestingGpuResources();
    const {
        geometryPartIndex = 0,
        geometryPartCount = 0,
        pixelsPerMM = 1,
        clearanceMM = 0,
        sheetPaddingPX = 0,
        positionSubpixelScale = 1,
        interlockingPreference = false,
        allowInterlocking = interlockingPreference,
        profile = null,
    } = geometryOptions && typeof geometryOptions === 'object' ? geometryOptions : {};
    const isProfiling = profile !== null && typeof profile === 'object';
    const positionScale = geometryPartCount > 0 ? Math.max(1, positionSubpixelScale) : 1;
    const candidateW = (sheetW_px - part.w) * positionScale + 1;
    const candidateH = (sheetH_px - part.h) * positionScale + 1;
    if (candidateW <= 0 || candidateH <= 0) return false;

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
    uniformFloats[8] = pixelsPerMM;
    uniformFloats[9] = clearanceMM;
    uniformWords[10] = geometryPartIndex;
    uniformWords[11] = sheetPaddingPX;
    uniformWords[12] = geometryPartCount;
    uniformWords[13] = positionSubpixelScale;
    uniformWords[14] = 0;
    uniformWords[15] = positionScale;
    if (pool.globalSheetMaskActive && !pool.globalSheetMaskWords) {
        throw new Error('The active WebGPU sheet mask is missing.');
    }
    uniformWords[16] = (interlockingPreference ? 1 : 0) |
        (allowInterlocking ? 2 : 0) |
        (pool.globalSheetMaskActive ? 4 : 0) |
        (pool.globalSheetMaskWordOffset << 3);
    uniformWords[17] = 64;
    uniformWords[18] = pool.globalBroadphaseColumns;
    uniformWords[19] = pool.globalBroadphaseWordsPerCell;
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
        const firstX = geometryPartCount > 0 ? sheetPaddingPX : 0;
        const firstY = geometryPartCount > 0 ? sheetPaddingPX : 0;
        if (
            firstX >= candidateW ||
            firstY >= candidateH ||
            firstX + part.w * positionScale > sheetW_px * positionScale - sheetPaddingPX ||
            firstY + part.h * positionScale > sheetH_px * positionScale - sheetPaddingPX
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

    const dispatchSearchAndReduction = (
        searchW: number,
        searchH: number,
        encoder: NestingGpuCommandEncoder
    ): void => {
        if (isProfiling) {
            const candidatePositions = searchW * searchH;
            profile.candidatePositions += candidatePositions;
            profile.estimatedPartMaskWordChecks +=
                candidatePositions * activePartWordCoordinates.length;
        }
        const searchPass = encoder.beginComputePass();
        searchPass.setPipeline(pipelines.computePipeline);
        searchPass.setBindGroup(0, gpu.bindGroup);
        searchPass.dispatchWorkgroups(Math.max(1, Math.ceil(searchW / 16)), Math.max(1, Math.ceil(searchH / 16)), 1);
        searchPass.end();

        const reductionPass = encoder.beginComputePass();
        reductionPass.setPipeline(pipelines.reductionPipeline);
        reductionPass.setBindGroup(0, gpu.bindGroup);
        reductionPass.dispatchWorkgroups(1, 1, 1);
        reductionPass.end();
    };

    if (geometryPartCount > 0) {
        const coarsePadding = Math.floor(sheetPaddingPX / positionScale);
        uniformWords[11] = coarsePadding;
        uniformWords[13] = 1;
        uniformWords[14] = 0;
        device.queue.writeBuffer(gpu.uniformBuffer, 0, uniformData);
        device.queue.writeBuffer(gpu.drawUniformBuffer, 0, uniformData);
        device.queue.writeBuffer(gpu.atomicBestBuffer, 0, new Uint32Array([0, 0xffffffff]));

        const coarseEncoder = device.createCommandEncoder();
        dispatchSearchAndReduction(sheetW_px - part.w + 1, sheetH_px - part.h + 1, coarseEncoder);
        const saveCoarsePass = coarseEncoder.beginComputePass();
        saveCoarsePass.setPipeline(pipelines.saveCoarsePipeline);
        saveCoarsePass.setBindGroup(0, gpu.bindGroup);
        saveCoarsePass.dispatchWorkgroups(1, 1, 1);
        saveCoarsePass.end();
        submit(coarseEncoder);

        uniformWords[11] = sheetPaddingPX;
        uniformWords[13] = positionSubpixelScale;
        uniformWords[14] = 1;
        device.queue.writeBuffer(gpu.uniformBuffer, 0, uniformData);
        device.queue.writeBuffer(gpu.drawUniformBuffer, 0, uniformData);
        device.queue.writeBuffer(gpu.atomicBestBuffer, 0, new Uint32Array([0, 0xffffffff]));

        const refinementSize = 2 * positionSubpixelScale + 1;
        const refineEncoder = device.createCommandEncoder();
        dispatchSearchAndReduction(refinementSize, refinementSize, refineEncoder);
        const saveRefinedPass = refineEncoder.beginComputePass();
        saveRefinedPass.setPipeline(pipelines.saveRefinedPipeline);
        saveRefinedPass.setBindGroup(0, gpu.bindGroup);
        saveRefinedPass.dispatchWorkgroups(1, 1, 1);
        saveRefinedPass.end();

        const drawPass = refineEncoder.beginComputePass();
        drawPass.setPipeline(pipelines.drawPipeline);
        drawPass.setBindGroup(0, gpu.drawBindGroup);
        drawPass.dispatchWorkgroups(Math.max(1, Math.ceil(part.w / 16)), Math.max(1, Math.ceil(part.h / 16)), 1);
        drawPass.end();
        submit(refineEncoder);
    } else {
        device.queue.writeBuffer(gpu.atomicBestBuffer, 0, new Uint32Array([0, 0xffffffff]));
        const encoder = device.createCommandEncoder();
        dispatchSearchAndReduction(candidateW, candidateH, encoder);

        const drawPass = encoder.beginComputePass();
        drawPass.setPipeline(pipelines.drawPipeline);
        drawPass.setBindGroup(0, gpu.drawBindGroup);
        drawPass.dispatchWorkgroups(Math.max(1, Math.ceil(part.w / 16)), Math.max(1, Math.ceil(part.h / 16)), 1);
        drawPass.end();

        submit(encoder);
    }
    return true;
}