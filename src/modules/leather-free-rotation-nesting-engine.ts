import { runGridCollisionNesting } from './grid-collision-genetic-engine';
import { insetSheetMask, LEATHER_EDGE_CLEARANCE_MM } from './sheet-mask';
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
    onGenerationPreview,
  }: LeatherFreeRotationOptions
): Promise<NestingEngineResult> {
  const sourceMask = configProps.sheetMask;
  if (!sourceMask || sourceMask.length !== configProps.widthPX * configProps.heightPX) {
    throw new RangeError('A valid leather mask is required for free-rotation nesting.');
  }
  if (!Number.isFinite(configProps.CURRENT_SCALE) || configProps.CURRENT_SCALE <= 0) {
    throw new RangeError('A valid pixel scale is required for leather edge clearance.');
  }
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
    configProps: { ...configProps, sheetMask: insetMask },
    signal,
    rotationAngles: LEATHER_FREE_ROTATION_ANGLES,
    randomizeRotations: true,
    onGenerationPreview,
  });
}
