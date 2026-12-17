import { runGridCollisionNesting } from './grid-collision-genetic-engine';
import {
  insetSheetMask,
  LEATHER_EDGE_CLEARANCE_MM,
  resizeSheetMask,
} from './sheet-mask';
import type { RotationAngle } from '../workers/nesting-contracts';
import type {
  NestingConfig,
  NestingPart,
  NestingEngineResult,
  NestingGenerationPreview,
} from '../workers/nesting-contracts';

export const LEATHER_ROTATION_STEP_DEGREES = 5;
export const LEATHER_NESTING_ALGORITHM = 'runLeatherFreeRotationNesting';
export { LEATHER_EDGE_CLEARANCE_MM };

interface LeatherFreeRotationOptions {
  baseParts: NestingPart[];
  configProps: NestingConfig;
  signal: AbortSignal;
  rotationAngles?: RotationAngle[];
  onGenerationPreview?: (preview: NestingGenerationPreview) => void;
}

export const LEATHER_FREE_ROTATION_ANGLES = Array.from(
  { length: 360 / LEATHER_ROTATION_STEP_DEGREES },
  (_, index) => index * LEATHER_ROTATION_STEP_DEGREES
);

export async function runLeatherFreeRotationNesting(
  {
    baseParts,
    configProps,
    signal,
    rotationAngles = LEATHER_FREE_ROTATION_ANGLES,
    onGenerationPreview,
  }: LeatherFreeRotationOptions
): Promise<NestingEngineResult> {
  const maskSource = configProps.sheetMaskSource || (
    configProps.sheetMask
      ? {
          data: configProps.sheetMask,
          width: configProps.widthPX,
          height: configProps.heightPX,
        }
      : null
  );
  if (!maskSource) {
    throw new RangeError('A valid leather mask is required for free-rotation nesting.');
  }
  if (!configProps.sheetMaskSource &&
      configProps.sheetMask?.length !== configProps.widthPX * configProps.heightPX) {
    throw new RangeError('A valid leather mask is required for free-rotation nesting.');
  }
  if (!Number.isFinite(configProps.CURRENT_SCALE) || configProps.CURRENT_SCALE <= 0) {
    throw new RangeError('A valid pixel scale is required for leather edge clearance.');
  }
  const sourceMask = resizeSheetMask(maskSource, configProps.widthPX, configProps.heightPX);
  const insetMask = insetSheetMask(
    sourceMask,
    configProps.widthPX,
    configProps.heightPX,
    LEATHER_EDGE_CLEARANCE_MM * configProps.CURRENT_SCALE
  );
  if (!insetMask.some((pixel) => pixel !== 0)) {
    throw new RangeError(
      `The supplied leather area is too small to preserve a ${LEATHER_EDGE_CLEARANCE_MM} mm edge clearance.`
    );
  }

  return runGridCollisionNesting({
    baseParts,
    configProps: {
      ...configProps,
      sheetMask: insetMask,
      sheetMaskInsetMM: LEATHER_EDGE_CLEARANCE_MM,
    },
    signal,
    rotationAngles,
    randomizeRotations: true,
    sheetEdgeClearanceMM: 0,
    partSpacingMM: configProps.paddingMM,
    onGenerationPreview,
  });
}
