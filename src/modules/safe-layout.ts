import type {
  NestingConfig,
  NestingPart,
  PlacedRasterizedPart,
  RasterizeJsonPiece,
  RasterizedPart,
  RotationAngle,
  SafeLayout,
  SafeLayoutEntry,
  SafeLayoutResult,
} from '../workers/nesting-contracts';

interface PlacementCandidate {
  variant: RasterizedPart;
  x: number;
  y: number;
  usedHeight: number;
}

export function createSafeLayout(rasterizeJsonPiece: RasterizeJsonPiece): SafeLayout {
  const variantRows = new WeakMap<RasterizedPart, { data: Uint32Array; stride: number }>();

  function getVariantRows(variant: RasterizedPart): { data: Uint32Array; stride: number } {
    const cached = variantRows.get(variant);
    if (cached) return cached;
    if (!variant.grid || variant.grid.length < variant.w * variant.h) {
      throw new TypeError('Rasterized part occupancy is required when nesting on a leather mask.');
    }
    const stride = Math.ceil(variant.w / 32);
    const data = new Uint32Array(stride * variant.h);
    for (let y = 0; y < variant.h; y += 1) {
      for (let x = 0; x < variant.w; x += 1) {
        if (variant.grid[y * variant.w + x]) {
          data[y * stride + (x >>> 5)] |= 1 << (x & 31);
        }
      }
    }
    const rows = { data, stride };
    variantRows.set(variant, rows);
    return rows;
  }

  function fitsMask(
    variant: RasterizedPart,
    x: number,
    y: number,
    sheetStride: number,
    maskRows: Uint32Array,
    occupiedRows: Uint32Array
  ): boolean {
    const { data: partRows, stride: partStride } = getVariantRows(variant);
    const targetWordX = x >>> 5;
    const shift = x & 31;
    for (let partY = 0; partY < variant.h; partY += 1) {
      const sourceRowOffset = partY * partStride;
      const targetRowOffset = (y + partY) * sheetStride;
      for (let wordX = 0; wordX < partStride; wordX += 1) {
        const bits = partRows[sourceRowOffset + wordX] >>> 0;
        if (!bits) continue;
        const targetIndex = targetRowOffset + targetWordX + wordX;
        const alignedBits = (bits << shift) >>> 0;
        if (targetIndex >= targetRowOffset + sheetStride ||
            ((alignedBits & maskRows[targetIndex]) >>> 0) !== alignedBits ||
            (alignedBits & occupiedRows[targetIndex]) !== 0) return false;
        if (shift > 0) {
          const overflowBits = bits >>> (32 - shift);
          if (overflowBits) {
            const overflowIndex = targetIndex + 1;
            if (overflowIndex >= targetRowOffset + sheetStride ||
                ((overflowBits & maskRows[overflowIndex]) >>> 0) !== overflowBits ||
                (overflowBits & occupiedRows[overflowIndex]) !== 0) return false;
          }
        }
      }
    }
    return true;
  }

  function getSafeLayoutVariants(
    part: NestingPart,
    configProps: NestingConfig,
    rotationAngles: RotationAngle[] = [0, 90]
  ): RasterizedPart[] {
    return rotationAngles
      .map((rotation) => rasterizeJsonPiece(
        part,
        rotation,
        configProps.CURRENT_SCALE,
        configProps.paddingMM
      ))
      .filter((variant): variant is RasterizedPart =>
        Boolean(variant && variant.w <= configProps.widthPX)
      );
  }

  function packSafeLayout(
    entries: SafeLayoutEntry[],
    configProps: NestingConfig,
    signal: AbortSignal,
    allowPartial = false,
    groupByPartName = false,
    preservePartOrder = false
  ): SafeLayoutResult {
    const layoutEntries = entries.map((entry) => ({ ...entry }));
    const invalidEntry = layoutEntries.find((entry) => entry.variants.length === 0);
    if (invalidEntry && !allowPartial) {
      const part = invalidEntry.part;
      return {
        parts: [],
        complete: false,
        usedHeight: 0,
        reason: `Part ${part.name || part.code || part.uid} does not fit the sheet width at the calculated scale.`,
      };
    }

    layoutEntries.sort((a, b) => {
      if (preservePartOrder) return a.originalIndex - b.originalIndex;

      if (groupByPartName) {
        const firstName = String(
          a.part.name || a.part.pieceinfo?.piecename || a.part.code || a.part.uid || ''
        ).trim().toLocaleLowerCase();
        const secondName = String(
          b.part.name || b.part.pieceinfo?.piecename || b.part.code || b.part.uid || ''
        ).trim().toLocaleLowerCase();
        const nameOrder = firstName.localeCompare(secondName);
        if (nameOrder !== 0) return nameOrder;
      }

      const getArea = (entry: SafeLayoutEntry): number =>
        Math.min(...entry.variants.map((variant) => variant.w * variant.h));
      const getLongestSide = (entry: SafeLayoutEntry): number => Math.min(...entry.variants.map((variant) =>
        Math.max(variant.w, variant.h)
      ));
      return getArea(b) - getArea(a) ||
        getLongestSide(b) - getLongestSide(a) ||
        a.originalIndex - b.originalIndex;
    });

    const placedParts: PlacedRasterizedPart[] = [];
    const unplacedParts: (string | undefined)[] = [];
    if (configProps.sheetMask &&
        configProps.sheetMask.length !== configProps.widthPX * configProps.heightPX) {
      throw new RangeError('The leather mask does not match the configured sheet dimensions.');
    }
    const sheetStride = Math.ceil(configProps.widthPX / 32);
    const maskRows = configProps.sheetMask
      ? new Uint32Array(sheetStride * configProps.heightPX)
      : null;
    if (configProps.sheetMask && maskRows) {
      for (let y = 0; y < configProps.heightPX; y += 1) {
        for (let x = 0; x < configProps.widthPX; x += 1) {
          if (configProps.sheetMask[y * configProps.widthPX + x]) {
            maskRows[y * sheetStride + (x >>> 5)] |= 1 << (x & 31);
          }
        }
      }
    }
    const occupiedRows = maskRows
      ? new Uint32Array(sheetStride * configProps.heightPX)
      : undefined;
    let usedHeight = 0;

    for (const entry of layoutEntries) {
      if (signal.aborted) {
        return { parts: [], complete: false, usedHeight, reason: 'Nesting cancelled.' };
      }

      let bestPlacement: PlacementCandidate | null = null;
      if (configProps.sheetMask) {
        for (const variant of entry.variants) {
          if (variant.w > configProps.widthPX || variant.h > configProps.heightPX) continue;
          placementSearch:
          for (let y = 0; y <= configProps.heightPX - variant.h; y += 1) {
            for (let x = 0; x <= configProps.widthPX - variant.w; x += 1) {
              if (!maskRows || !occupiedRows ||
                  !fitsMask(
                    variant,
                    x,
                    y,
                    sheetStride,
                    maskRows,
                    occupiedRows
                  )) continue;
              bestPlacement = {
                variant,
                x,
                y,
                usedHeight: Math.max(usedHeight, y + variant.h),
              };
              break placementSearch;
            }
          }
          if (bestPlacement) break;
        }
      } else {
        const candidateX = new Set([0]);
        const candidateY = new Set([0]);
        for (const placed of placedParts) {
          candidateX.add(placed.x + placed.w);
          candidateY.add(placed.y + placed.h);
        }
        for (const y of candidateY) {
          for (const x of candidateX) {
            for (const variant of entry.variants) {
              if (x + variant.w > configProps.widthPX ||
                  y + variant.h > configProps.heightPX) continue;

              const collides = placedParts.some((placed) =>
                x < placed.x + placed.w &&
                x + variant.w > placed.x &&
                y < placed.y + placed.h &&
                y + variant.h > placed.y
              );
              if (collides) continue;

              const placement = {
                variant,
                x,
                y,
                usedHeight: Math.max(usedHeight, y + variant.h),
              };
              if (!bestPlacement ||
                  placement.usedHeight < bestPlacement.usedHeight ||
                  (placement.usedHeight === bestPlacement.usedHeight && placement.y < bestPlacement.y) ||
                  (placement.usedHeight === bestPlacement.usedHeight &&
                    placement.y === bestPlacement.y &&
                    placement.x < bestPlacement.x)) {
                bestPlacement = placement;
              }
            }
          }
        }
      }

      if (!bestPlacement) {
        if (allowPartial) {
          unplacedParts.push(entry.part.uid);
          continue;
        }
        return {
          parts: [],
          complete: false,
          usedHeight,
          reason: `Could not fit part ${entry.part.name || entry.part.code || entry.part.uid} in the two-dimensional safe layout.`,
        };
      }

      placedParts.push({
        ...bestPlacement.variant,
        x: bestPlacement.x,
        y: bestPlacement.y,
        placed: true as const,
        sourcePreviewEntities: entry.part.previewEntities || [],
        geometryPreRotated: true as const,
      });
      if (occupiedRows) {
        const { data: partRows, stride: partStride } = getVariantRows(bestPlacement.variant);
        const targetWordX = bestPlacement.x >>> 5;
        const shift = bestPlacement.x & 31;
        for (let partY = 0; partY < bestPlacement.variant.h; partY += 1) {
          const targetRowOffset = (bestPlacement.y + partY) * sheetStride;
          for (let wordX = 0; wordX < partStride; wordX += 1) {
            const bits = partRows[partY * partStride + wordX] >>> 0;
            if (!bits) continue;
            const targetIndex = targetRowOffset + targetWordX + wordX;
            occupiedRows[targetIndex] |= (bits << shift) >>> 0;
            if (shift > 0) {
              occupiedRows[targetIndex + 1] |= bits >>> (32 - shift);
            }
          }
        }
      }
      usedHeight = bestPlacement.usedHeight;
    }

    return {
      parts: placedParts,
      complete: placedParts.length === entries.length,
      unplacedParts,
      usedHeight,
      reason: `Two-dimensional layout placed all ${placedParts.length} parts.`,
    };
  }

  function createSafeSheetLayout(
    baseParts: NestingPart[],
    configProps: NestingConfig,
    signal: AbortSignal,
    rotationAngles?: RotationAngle[],
    groupByPartName = false,
    preservePartOrder = false
  ): SafeLayoutResult {
    const entries = baseParts.map((part, originalIndex) => ({
      part,
      originalIndex,
      variants: getSafeLayoutVariants(part, configProps, rotationAngles),
    }));
    return packSafeLayout(entries, configProps, signal, true, groupByPartName, preservePartOrder);
  }

  return { createSafeSheetLayout, getSafeLayoutVariants, packSafeLayout };
}
