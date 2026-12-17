import {
  calculateBoundingBoxFitness,
  calculateGeneticFitness,
  calculateSheetMaskFitness,
} from './grid-collision-genetic-helpers';
import type {
  NestingPart,
  PlacedRasterizedPart,
  RasterizedPart,
} from '../workers/nesting-contracts';

export interface PlacementBeamEntry {
  part: NestingPart;
  rasterizedPart: RasterizedPart | null;
}

export interface PlacementBeamOptions {
  entries: PlacementBeamEntry[];
  width: number;
  height: number;
  sheetPaddingPX: number;
  partClearancePX: number;
  sheetMask?: Uint8Array;
  beamWidth?: number;
  signal?: AbortSignal;
}

export interface PlacementBeamResult {
  parts: PlacedRasterizedPart[];
  totalPlaced: number;
  fitnessScore: number;
}

interface BeamState {
  occupied: Uint32Array;
  parts: PlacedRasterizedPart[];
  usedHeight: number;
  quality: number;
  trace: string[];
}

interface RasterizedOccupancy {
  partRows: Uint32Array;
  partStride: number;
  clearanceRows: Uint32Array;
  clearanceStride: number;
  clearanceWidth: number;
  clearanceHeight: number;
  clearance: number;
}

interface CandidatePosition {
  x: number;
  y: number;
  cost: number;
}

const DEFAULT_BEAM_WIDTH = 3;
const MAX_BRANCHES_PER_STATE = 3;
const MAX_AXIS_ANCHORS = 12;
const MAX_CANDIDATE_POSITIONS = 64;
const YIELD_INTERVAL = 4;

function createRasterizedOccupancy(
  part: RasterizedPart,
  clearance: number
): RasterizedOccupancy | null {
  if (!part.grid || part.grid.length < part.w * part.h) return null;
  const partStride = Math.ceil(part.w / 32);
  const partRows = new Uint32Array(partStride * part.h);
  const clearanceWidth = part.w + clearance * 2;
  const clearanceHeight = part.h + clearance * 2;
  const clearanceStride = Math.ceil(clearanceWidth / 32);
  const clearanceRows = new Uint32Array(clearanceStride * clearanceHeight);
  let hasPixels = false;

  for (let y = 0; y < part.h; y += 1) {
    for (let x = 0; x < part.w; x += 1) {
      if (!part.grid[y * part.w + x]) continue;
      hasPixels = true;
      partRows[y * partStride + (x >>> 5)] |= 1 << (x & 31);
      for (let dy = -clearance; dy <= clearance; dy += 1) {
        const clearanceY = y + dy + clearance;
        const rowOffset = clearanceY * clearanceStride;
        for (let dx = -clearance; dx <= clearance; dx += 1) {
          const clearanceX = x + dx + clearance;
          clearanceRows[rowOffset + (clearanceX >>> 5)] |= 1 << (clearanceX & 31);
        }
      }
    }
  }
  if (!hasPixels) return null;
  return {
    partRows,
    partStride,
    clearanceRows,
    clearanceStride,
    clearanceWidth,
    clearanceHeight,
    clearance,
  };
}

function selectAnchors(values: Set<number>, maximum: number): number[] {
  const sorted = [...values].sort((first, second) => first - second);
  if (sorted.length <= maximum) return sorted;
  const selected = new Set<number>();
  for (let index = 0; index < maximum; index += 1) {
    const sourceIndex = Math.round(index * (sorted.length - 1) / (maximum - 1));
    selected.add(sorted[sourceIndex]);
  }
  return [...selected].sort((first, second) => first - second);
}

function packSheetMask(mask: Uint8Array, width: number, height: number): Uint32Array {
  const stride = Math.ceil(width / 32);
  const rows = new Uint32Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (mask[y * width + x]) rows[y * stride + (x >>> 5)] |= 1 << (x & 31);
    }
  }
  return rows;
}

function getCandidatePositions(
  state: BeamState,
  part: RasterizedPart,
  width: number,
  height: number,
  padding: number,
  clearance: number
): CandidatePosition[] {
  const xAnchors = new Set<number>([
    padding,
    width - padding - part.w,
    Math.floor((width - part.w) / 2),
  ]);
  const yAnchors = new Set<number>([
    padding,
    height - padding - part.h,
    Math.floor((height - part.h) / 2),
  ]);
  for (const placed of state.parts) {
    xAnchors.add(placed.x);
    xAnchors.add(placed.x + placed.w + clearance);
    xAnchors.add(placed.x - part.w - clearance);
    xAnchors.add(placed.x + placed.w - part.w);
    yAnchors.add(placed.y);
    yAnchors.add(placed.y + placed.h + clearance);
    yAnchors.add(placed.y - part.h - clearance);
    yAnchors.add(placed.y + placed.h - part.h);
  }

  const positions = new Map<string, CandidatePosition>();
  const selectedX = selectAnchors(xAnchors, MAX_AXIS_ANCHORS);
  const selectedY = selectAnchors(yAnchors, MAX_AXIS_ANCHORS);
  for (const y of selectedY) {
    if (y < padding || y + part.h > height - padding) continue;
    for (const x of selectedX) {
      if (x < padding || x + part.w > width - padding) continue;
      const key = `${x},${y}`;
      positions.set(key, {
        x,
        y,
        cost: Math.max(state.usedHeight, y + part.h) * (width + 1) + x + part.w,
      });
    }
  }
  return [...positions.values()]
    .sort((first, second) =>
      first.cost - second.cost ||
      first.y - second.y ||
      first.x - second.x
    )
    .slice(0, MAX_CANDIDATE_POSITIONS);
}

function canPlace(
  state: BeamState,
  raster: RasterizedOccupancy,
  position: CandidatePosition,
  height: number,
  sheetStride: number,
  maskRows?: Uint32Array
): boolean {
  for (let partY = 0; partY < raster.partRows.length / raster.partStride; partY += 1) {
    const targetRow = (position.y + partY) * sheetStride;
    for (let wordX = 0; wordX < raster.partStride; wordX += 1) {
      const bits = raster.partRows[partY * raster.partStride + wordX] >>> 0;
      if (!bits) continue;
      const absoluteX = position.x + wordX * 32;
      const targetWordX = absoluteX >>> 5;
      const shift = absoluteX & 31;
      const requiredLow = (bits << shift) >>> 0;
      const requiredHigh = shift === 0 ? 0 : bits >>> (32 - shift);
      if (maskRows) {
        if (((maskRows[targetRow + targetWordX] & requiredLow) >>> 0) !== requiredLow) {
          return false;
        }
        if (requiredHigh &&
            ((maskRows[targetRow + targetWordX + 1] & requiredHigh) >>> 0) !== requiredHigh) {
          return false;
        }
      }
    }
  }

  for (let rowY = 0; rowY < raster.clearanceHeight; rowY += 1) {
    const targetY = position.y - raster.clearance + rowY;
    if (targetY < 0 || targetY >= height) continue;
    const targetRow = targetY * sheetStride;
    for (let wordX = 0; wordX < raster.clearanceStride; wordX += 1) {
      const bits = raster.clearanceRows[rowY * raster.clearanceStride + wordX] >>> 0;
      if (!bits) continue;
      const absoluteX = position.x - raster.clearance + wordX * 32;
      const targetWordX = Math.floor(absoluteX / 32);
      const shift = absoluteX - targetWordX * 32;
      const requiredLow = (bits << shift) >>> 0;
      const requiredHigh = shift === 0 ? 0 : bits >>> (32 - shift);
      if (targetWordX >= 0 && targetWordX < sheetStride &&
          (state.occupied[targetRow + targetWordX] & requiredLow) !== 0) return false;
      const highWordX = targetWordX + 1;
      if (requiredHigh && highWordX >= 0 && highWordX < sheetStride &&
          (state.occupied[targetRow + highWordX] & requiredHigh) !== 0) return false;
    }
  }
  return true;
}

function getStateQuality(
  parts: PlacedRasterizedPart[],
  maskAreaByRow?: Float64Array
): number {
  return maskAreaByRow
    ? calculateSheetMaskFitness(parts, maskAreaByRow)
    : calculateBoundingBoxFitness(parts).efficiency;
}

function compareStates(first: BeamState, second: BeamState): number {
  return second.parts.length - first.parts.length ||
    second.quality - first.quality ||
    first.usedHeight - second.usedHeight;
}

function createPlacedPart(
  entry: PlacementBeamEntry,
  x: number,
  y: number
): PlacedRasterizedPart {
  return {
    ...entry.part,
    ...entry.rasterizedPart!,
    area: entry.rasterizedPart!.area,
    rawVertices: entry.rasterizedPart!.rawVertices,
    rotationCenter: entry.rasterizedPart!.rotationCenter,
    previewEntities: entry.rasterizedPart!.previewEntities,
    x,
    y,
    placed: true,
    sourcePreviewEntities: entry.part.previewEntities || [],
    geometryPreRotated: true,
  };
}

export async function runBoundedPlacementBeam({
  entries,
  width,
  height,
  sheetPaddingPX,
  partClearancePX,
  sheetMask,
  beamWidth = DEFAULT_BEAM_WIDTH,
  signal,
}: PlacementBeamOptions): Promise<PlacementBeamResult | null> {
  if (entries.length === 0) return null;
  if (!Number.isSafeInteger(width) || width <= 0 ||
      !Number.isSafeInteger(height) || height <= 0 ||
      !Number.isSafeInteger(sheetPaddingPX) || sheetPaddingPX < 0 ||
      !Number.isSafeInteger(partClearancePX) || partClearancePX < 0 ||
      !Number.isSafeInteger(beamWidth) || beamWidth <= 0) {
    throw new RangeError('Beam-search dimensions and clearances must be non-negative integers.');
  }
  if (sheetMask && sheetMask.length !== width * height) {
    throw new RangeError('The beam-search sheet mask must match the configured dimensions.');
  }

  const sheetStride = Math.ceil(width / 32);
  const maskRows = sheetMask
    ? packSheetMask(sheetMask, width, height)
    : undefined;
  const maskAreaByRow = sheetMask
    ? new Float64Array(height + 1)
    : undefined;
  if (sheetMask && maskAreaByRow) {
    for (let y = 0; y < height; y += 1) {
      let rowArea = 0;
      for (let x = 0; x < width; x += 1) {
        rowArea += sheetMask[y * width + x] ? 1 : 0;
      }
      maskAreaByRow[y + 1] = maskAreaByRow[y] + rowArea;
    }
  }

  let states: BeamState[] = [{
    occupied: new Uint32Array(sheetStride * height),
    parts: [],
    usedHeight: 0,
    quality: 0,
    trace: [],
  }];
  for (let index = 0; index < entries.length; index += 1) {
    if (signal?.aborted) return null;
    const entry = entries[index];
    const part = entry.rasterizedPart;
    const raster = part ? createRasterizedOccupancy(part, partClearancePX) : null;
    if (!part || !raster) continue;
    const nextStates: BeamState[] = [];

    for (const state of states) {
      const positions = getCandidatePositions(
        state,
        part,
        width,
        height,
        sheetPaddingPX,
        partClearancePX
      );
      let branches = 0;
      for (const position of positions) {
        if (!canPlace(
          state,
          raster,
          position,
          height,
          sheetStride,
          maskRows
        )) continue;

        const placedPart = createPlacedPart(entry, position.x, position.y);
        const placedParts = [...state.parts, placedPart];
        const occupied = state.occupied.slice();
        for (let partY = 0; partY < part.h; partY += 1) {
          const targetRow = (position.y + partY) * sheetStride;
          for (let wordX = 0; wordX < raster.partStride; wordX += 1) {
            const bits = raster.partRows[partY * raster.partStride + wordX] >>> 0;
            if (!bits) continue;
            const absoluteX = position.x + wordX * 32;
            const targetWordX = absoluteX >>> 5;
            const shift = absoluteX & 31;
            occupied[targetRow + targetWordX] |= (bits << shift) >>> 0;
            if (shift > 0) {
              occupied[targetRow + targetWordX + 1] |= bits >>> (32 - shift);
            }
          }
        }
        nextStates.push({
          occupied,
          parts: placedParts,
          usedHeight: Math.max(state.usedHeight, position.y + part.h),
          quality: getStateQuality(placedParts, maskAreaByRow),
          trace: [...state.trace, `${index}:${position.x},${position.y}`],
        });
        branches += 1;
        if (branches >= MAX_BRANCHES_PER_STATE) break;
      }

      if (branches === 0) nextStates.push(state);
    }

    const uniqueStates = new Map<string, BeamState>();
    for (const state of nextStates.sort(compareStates)) {
      const signature = state.trace.join('|');
      if (!uniqueStates.has(signature)) uniqueStates.set(signature, state);
      if (uniqueStates.size >= beamWidth) break;
    }
    states = [...uniqueStates.values()];
    if ((index + 1) % YIELD_INTERVAL === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  if (signal?.aborted) return null;

  const best = states.sort(compareStates)[0];
  if (!best) return null;
  const quality = getStateQuality(best.parts, maskAreaByRow);
  return {
    parts: best.parts,
    totalPlaced: best.parts.length,
    fitnessScore: calculateGeneticFitness(best.parts, entries.length, quality),
  };
}
