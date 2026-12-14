import { rasterizeJsonPiece } from './json-rasterizer';
import {
  calculateBoundingBoxFitness,
  calculateGeneticFitness,
  calculateSheetMaskFitness,
  createSheetMaskAreaPrefix,
} from './grid-collision-genetic-helpers';
import {
  collectActivePartWordCoordinates,
  createPartBitRows,
  nestOnePart,
} from './webgpu-genetic-engine';
import * as pool from './webgpu-buffer-pool';
import { insetSheetMask, resizeSheetMask } from './sheet-mask';
import type {
  NestingConfig,
  NestingPart,
  RasterizedPart,
  RotationAngle,
} from '../workers/nesting-contracts';

export const FINE_NESTING_PIXEL_MM = 3;

export interface FineNestingGene {
  part: NestingPart;
  rotation: RotationAngle;
}

export interface FineNestingResult {
  parts: NestingPart[];
  fitnessScore: number;
  totalPlaced: number;
}

interface FineNestingOptions {
  chromosome: FineNestingGene[];
  configProps: NestingConfig;
  sheetEdgeClearanceMM: number;
  partSpacingMM: number;
  rasterizedPartCache?: Map<NestingPart, Map<RotationAngle, RasterizedPart>>;
  signal?: AbortSignal;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function refineNestingAtFineResolution({
  chromosome,
  configProps,
  sheetEdgeClearanceMM,
  partSpacingMM,
  rasterizedPartCache = new Map(),
  signal,
}: FineNestingOptions): Promise<FineNestingResult | null> {
  const fineScale = 1 / FINE_NESTING_PIXEL_MM;
  const sheetWidthMM = configProps.sheetWidthMM ??
    configProps.widthPX / configProps.CURRENT_SCALE;
  const sheetHeightMM = configProps.sheetHeightMM ??
    configProps.heightPX / configProps.CURRENT_SCALE;
  const sheetWidth = Math.ceil(sheetWidthMM * fineScale);
  const sheetHeight = Math.ceil(sheetHeightMM * fineScale);
  const edgeClearancePX = Math.ceil(sheetEdgeClearanceMM * fineScale);
  const partClearancePX = Math.ceil(partSpacingMM * fineScale);

  const maskSource = configProps.sheetMaskSource || (
    configProps.sheetMask
      ? {
          data: configProps.sheetMask,
          width: configProps.widthPX,
          height: configProps.heightPX,
        }
      : null
  );
  let sheetMask: Uint8Array | undefined;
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

  const rasterizedParts: Array<RasterizedPart | null> = [];
  for (let index = 0; index < chromosome.length; index += 1) {
    if (signal?.aborted) return null;
    const { part, rotation } = chromosome[index];
    let variants = rasterizedPartCache.get(part);
    if (!variants) {
      variants = new Map();
      rasterizedPartCache.set(part, variants);
    }
    const cached = variants.get(rotation);
    if (cached) {
      rasterizedParts.push(cached);
    } else {
      const rasterPart = rasterizeJsonPiece(part, rotation, fineScale, configProps.paddingMM, {
        paddingPX: 0,
      }) as RasterizedPart | null;
      if (!rasterPart?.grid) {
        rasterizedParts.push(null);
      } else {
        rasterPart.partBitRows = createPartBitRows(rasterPart);
        rasterPart.activePartWordCoordinates = collectActivePartWordCoordinates(
          rasterPart.partBitRows,
          Math.ceil(rasterPart.w / 32),
          rasterPart.h
        );
        variants.set(rotation, rasterPart);
        rasterizedParts.push(rasterPart);
      }
    }
    if ((index + 1) % 16 === 0) await yieldToMainThread();
  }
  if (signal?.aborted) return null;

  const { device, pipelines } = await pool.initWebGPU(sheetWidth, sheetHeight);
  try {
    await pool.preparePartBuffers(
      device,
      pipelines,
      rasterizedParts,
      sheetMask ? sheetHeight : 0
    );
    pool.beginSheetOnGPU(
      device,
      chromosome.length,
      0,
      sheetMask,
      sheetMask ? sheetWidth : undefined,
      sheetMask ? sheetHeight : undefined
    );

    for (let index = 0; index < chromosome.length; index += 1) {
      if (signal?.aborted) return null;
      const rasterPart = rasterizedParts[index];
      if (!rasterPart?.grid) continue;
      nestOnePart(
        device,
        pipelines,
        rasterPart,
        sheetWidth,
        sheetHeight,
        index,
        0,
        {
          sheetPaddingPX: edgeClearancePX,
          partClearancePX,
        }
      );
    }

    const placements = await pool.readSheetPlacements(device, chromosome.length);
    if (signal?.aborted) return null;
    const placedParts: NestingPart[] = [];
    for (let index = 0; index < chromosome.length; index += 1) {
      const rasterPart = rasterizedParts[index];
      const placement = placements[index];
      if (!rasterPart || !placement?.placed) continue;
      const part = chromosome[index].part;
      placedParts.push({
        ...part,
        x: placement.x,
        y: placement.y,
        w: rasterPart.w,
        h: rasterPart.h,
        area: rasterPart.area,
        rotation: rasterPart.rotation,
        rotationCenter: rasterPart.rotationCenter,
        paddingPX: 0,
        placed: true,
        rawVertices: rasterPart.rawVertices,
        previewEntities: rasterPart.previewEntities || [],
        sourcePreviewEntities: part.previewEntities || [],
        geometryPreRotated: true,
      });
    }

    const maskAreaByRow = sheetMask
      ? createSheetMaskAreaPrefix(sheetMask, sheetWidth, sheetHeight)
      : null;
    const efficiency = maskAreaByRow
      ? calculateSheetMaskFitness(placedParts, maskAreaByRow)
      : calculateBoundingBoxFitness(placedParts).efficiency;
    const fineToCoarseScale = configProps.CURRENT_SCALE / fineScale;

    return {
      parts: placedParts.map((part) => ({
        ...part,
        x: Number(part.x) * fineToCoarseScale,
        y: Number(part.y) * fineToCoarseScale,
        w: Number(part.w) * fineToCoarseScale,
        h: Number(part.h) * fineToCoarseScale,
        area: Number(part.area) * fineToCoarseScale * fineToCoarseScale,
      })),
      fitnessScore: calculateGeneticFitness(
        placedParts,
        chromosome.length,
        efficiency
      ),
      totalPlaced: placedParts.length,
    };
  } finally {
    pool.reinitSheetBuffer(configProps.widthPX, configProps.heightPX);
  }
}
