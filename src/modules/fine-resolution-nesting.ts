import { rasterizeJsonPiece } from './json-rasterizer';
import {
  calculateBoundingBoxFitness,
  calculateSheetMaskFitness,
  createSheetMaskAreaPrefix,
} from './grid-collision-genetic-helpers';
import { insetSheetMask, resizeSheetMask } from './sheet-mask';
import type {
  NestingConfig,
  NestingPart,
  RasterizedPart,
} from '../workers/nesting-contracts';

export const FINE_NESTING_PIXEL_MM = 3;

export interface FineNestingGene {
  part: NestingPart;
  rotation: number;
}

export interface FineNestingPlacement {
  x: number;
  y: number;
  placed: boolean;
}

export interface FineNestingResult {
  parts: NestingPart[];
  fitnessScore: number;
  totalPlaced: number;
}

interface FineNestingOptions {
  chromosome: FineNestingGene[];
  coarsePlacements: FineNestingPlacement[];
  configProps: NestingConfig;
  sheetEdgeClearanceMM: number;
  partSpacingMM: number;
  signal?: AbortSignal;
}

interface FinePlacedPart {
  gene: FineNestingGene;
  rasterPart: RasterizedPart;
  x: number;
  y: number;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createPartBitRows(part: RasterizedPart): Uint32Array {
  const wordStride = Math.ceil(part.w / 32);
  const rows = new Uint32Array(wordStride * part.h);
  for (let y = 0; y < part.h; y += 1) {
    for (let x = 0; x < part.w; x += 1) {
      if (part.grid?.[y * part.w + x] === 1) {
        rows[y * wordStride + (x >>> 5)] |= 1 << (x & 31);
      }
    }
  }
  return rows;
}

function collectActiveWords(rows: Uint32Array, wordStride: number, height: number): Uint32Array {
  const coordinates: number[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let wordX = 0; wordX < wordStride; wordX += 1) {
      if (rows[y * wordStride + wordX] !== 0) {
        coordinates.push(((y << 16) | wordX) >>> 0);
      }
    }
  }
  return Uint32Array.from(coordinates);
}

function packMaskRows(mask: Uint8Array, width: number, height: number): Uint32Array {
  const wordStride = Math.ceil(width / 32);
  const rows = new Uint32Array(wordStride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (mask[y * width + x]) rows[y * wordStride + (x >>> 5)] |= 1 << (x & 31);
    }
  }
  return rows;
}

function fitsAt(
  part: RasterizedPart,
  partBitRows: Uint32Array,
  activeWords: Uint32Array,
  x: number,
  y: number,
  sheetWidth: number,
  sheetHeight: number,
  sheetWordStride: number,
  occupiedRows: Uint32Array,
  sheetMaskRows: Uint32Array | null,
  edgeClearancePX: number
): boolean {
  if (
    x < edgeClearancePX ||
    y < edgeClearancePX ||
    x + part.w > sheetWidth - edgeClearancePX ||
    y + part.h > sheetHeight - edgeClearancePX
  ) return false;

  const partWordStride = Math.ceil(part.w / 32);
  for (let index = 0; index < activeWords.length; index += 1) {
    const coordinate = activeWords[index];
    const partY = coordinate >>> 16;
    const partWordX = coordinate & 0xffff;
    const mask = partBitRows[partY * partWordStride + partWordX] >>> 0;
    const targetX = x + partWordX * 32;
    const sheetWordX = targetX >>> 5;
    const shift = targetX & 31;
    const requiredLow = (mask << shift) >>> 0;
    const rowOffset = (y + partY) * sheetWordStride;
    const targetIndex = rowOffset + sheetWordX;
    const occupiedLow = occupiedRows[targetIndex] >>> 0;

    if ((occupiedLow & requiredLow) !== 0) return false;
    if (sheetMaskRows && ((sheetMaskRows[targetIndex] & requiredLow) >>> 0) !== requiredLow) {
      return false;
    }

    if (shift !== 0) {
      const requiredHigh = mask >>> (32 - shift);
      if (requiredHigh !== 0) {
        const highIndex = targetIndex + 1;
        if (((occupiedRows[highIndex] >>> 0) & requiredHigh) !== 0) return false;
        if (sheetMaskRows &&
            (((sheetMaskRows[highIndex] & requiredHigh) >>> 0) !== requiredHigh)) {
          return false;
        }
      }
    }
  }
  return true;
}

function addCandidate(
  candidates: Map<string, { x: number; y: number }>,
  x: number,
  y: number
): void {
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0) return;
  candidates.set(`${x}:${y}`, { x, y });
}

function getSparseCandidates(
  part: RasterizedPart,
  placedParts: FinePlacedPart[],
  edgeClearancePX: number,
  partClearancePX: number,
  coarseHint: FineNestingPlacement | undefined,
  coarseToFineScale: number
): Array<{ x: number; y: number }> {
  const candidates = new Map<string, { x: number; y: number }>();
  addCandidate(candidates, edgeClearancePX, edgeClearancePX);

  for (const placed of placedParts) {
    const rightX = placed.x + placed.rasterPart.w + partClearancePX;
    const leftX = placed.x - part.w - partClearancePX;
    const belowY = placed.y + placed.rasterPart.h + partClearancePX;
    const aboveY = placed.y - part.h - partClearancePX;

    addCandidate(candidates, rightX, placed.y);
    addCandidate(candidates, leftX, placed.y);
    addCandidate(candidates, placed.x, belowY);
    addCandidate(candidates, placed.x, aboveY);
    addCandidate(candidates, rightX, belowY);
    addCandidate(candidates, leftX, aboveY);
    addCandidate(candidates, edgeClearancePX, belowY);
    addCandidate(candidates, rightX, edgeClearancePX);
  }

  if (coarseHint?.placed) {
    const coarseX = Math.round(coarseHint.x * coarseToFineScale);
    const coarseY = Math.round(coarseHint.y * coarseToFineScale);
    const coarsePixelSpan = Math.ceil(coarseToFineScale);
    for (let dy = -coarsePixelSpan; dy <= coarsePixelSpan; dy += 1) {
      for (let dx = -coarsePixelSpan; dx <= coarsePixelSpan; dx += 1) {
        addCandidate(candidates, coarseX + dx, coarseY + dy);
      }
    }
  }

  return [...candidates.values()].sort((first, second) =>
    first.y - second.y || first.x - second.x
  );
}

function markOccupiedWithClearance(
  part: RasterizedPart,
  x: number,
  y: number,
  sheetWidth: number,
  sheetHeight: number,
  sheetWordStride: number,
  occupiedRows: Uint32Array,
  clearancePX: number
): void {
  for (let partY = 0; partY < part.h; partY += 1) {
    for (let partX = 0; partX < part.w; partX += 1) {
      if (part.grid?.[partY * part.w + partX] !== 1) continue;
      for (let dy = -clearancePX; dy <= clearancePX; dy += 1) {
        const targetY = y + partY + dy;
        if (targetY < 0 || targetY >= sheetHeight) continue;
        for (let dx = -clearancePX; dx <= clearancePX; dx += 1) {
          const targetX = x + partX + dx;
          if (targetX < 0 || targetX >= sheetWidth) continue;
          const targetIndex = targetY * sheetWordStride + (targetX >>> 5);
          occupiedRows[targetIndex] |= 1 << (targetX & 31);
        }
      }
    }
  }
}

export async function refineNestingAtFineResolution({
  chromosome,
  coarsePlacements,
  configProps,
  sheetEdgeClearanceMM,
  partSpacingMM,
  signal,
}: FineNestingOptions): Promise<FineNestingResult | null> {
  const fineScale = 1 / FINE_NESTING_PIXEL_MM;
  const sheetWidthMM = configProps.sheetWidthMM ??
    configProps.widthPX / configProps.CURRENT_SCALE;
  const sheetHeightMM = configProps.sheetHeightMM ??
    configProps.heightPX / configProps.CURRENT_SCALE;
  const sheetWidth = Math.ceil(sheetWidthMM * fineScale);
  const sheetHeight = Math.ceil(sheetHeightMM * fineScale);
  const sheetWordStride = Math.ceil(sheetWidth / 32);
  const edgeClearancePX = Math.ceil(sheetEdgeClearanceMM * fineScale);
  const partClearancePX = Math.ceil(partSpacingMM * fineScale);
  const coarseToFineScale = fineScale / configProps.CURRENT_SCALE;
  const occupiedRows = new Uint32Array(sheetWordStride * sheetHeight);

  let sheetMask: Uint8Array | null = null;
  const maskSource = configProps.sheetMaskSource || (
    configProps.sheetMask
      ? {
          data: configProps.sheetMask,
          width: configProps.widthPX,
          height: configProps.heightPX,
        }
      : null
  );
  if (maskSource) {
    sheetMask = resizeSheetMask(maskSource, sheetWidth, sheetHeight);
    if (configProps.sheetMaskSource && (configProps.sheetMaskInsetMM || 0) > 0) {
      sheetMask = insetSheetMask(
        sheetMask,
        sheetWidth,
        sheetHeight,
        (configProps.sheetMaskInsetMM || 0) * fineScale
      );
    }
  }
  const sheetMaskRows = sheetMask
    ? packMaskRows(sheetMask, sheetWidth, sheetHeight)
    : null;
  const maskAreaByRow = sheetMask
    ? createSheetMaskAreaPrefix(sheetMask, sheetWidth, sheetHeight)
    : null;

  const placedParts: FinePlacedPart[] = [];
  let candidateChecks = 0;
  for (let index = 0; index < chromosome.length; index += 1) {
    if (signal?.aborted) return null;
    const gene = chromosome[index];
    const rasterPart = rasterizeJsonPiece(
      gene.part,
      gene.rotation,
      fineScale,
      configProps.paddingMM,
      { paddingPX: 0 }
    );
    if (!rasterPart?.grid) continue;

    const partBitRows = createPartBitRows(rasterPart);
    const activeWords = collectActiveWords(
      partBitRows,
      Math.ceil(rasterPart.w / 32),
      rasterPart.h
    );
    if (activeWords.length === 0) continue;

    const candidates = getSparseCandidates(
      rasterPart,
      placedParts,
      edgeClearancePX,
      partClearancePX,
      coarsePlacements[index],
      coarseToFineScale
    );
    let position: { x: number; y: number } | null = null;
    for (const candidate of candidates) {
      candidateChecks += 1;
      if ((candidateChecks & 127) === 0) {
        await yieldToMainThread();
        if (signal?.aborted) return null;
      }
      if (fitsAt(
        rasterPart,
        partBitRows,
        activeWords,
        candidate.x,
        candidate.y,
        sheetWidth,
        sheetHeight,
        sheetWordStride,
        occupiedRows,
        sheetMaskRows,
        edgeClearancePX
      )) {
        position = candidate;
        break;
      }
    }
    if (!position) continue;

    markOccupiedWithClearance(
      rasterPart,
      position.x,
      position.y,
      sheetWidth,
      sheetHeight,
      sheetWordStride,
      occupiedRows,
      partClearancePX
    );
    placedParts.push({ gene, rasterPart, ...position });
    if ((index + 1) % 4 === 0) await yieldToMainThread();
  }

  const fineScaleParts = placedParts.map(({ gene, rasterPart, x, y }) => ({
    ...gene.part,
    x,
    y,
    w: rasterPart.w,
    h: rasterPart.h,
    area: rasterPart.area,
    rotation: rasterPart.rotation,
    rotationCenter: rasterPart.rotationCenter,
    paddingPX: 0,
    placed: true,
    rawVertices: rasterPart.rawVertices,
    previewEntities: rasterPart.previewEntities || [],
    sourcePreviewEntities: gene.part.previewEntities || [],
    geometryPreRotated: true,
  }));
  const efficiency = maskAreaByRow
    ? calculateSheetMaskFitness(fineScaleParts, maskAreaByRow)
    : calculateBoundingBoxFitness(fineScaleParts).efficiency;
  const score = fineScaleParts.length * 10000 + efficiency;
  const fineToCoarseScale = configProps.CURRENT_SCALE / fineScale;

  return {
    parts: fineScaleParts.map((part) => ({
      ...part,
      x: Number(part.x) * fineToCoarseScale,
      y: Number(part.y) * fineToCoarseScale,
      w: Number(part.w) * fineToCoarseScale,
      h: Number(part.h) * fineToCoarseScale,
      area: Number(part.area) * fineToCoarseScale * fineToCoarseScale,
    })),
    fitnessScore: score,
    totalPlaced: fineScaleParts.length,
  };
}
