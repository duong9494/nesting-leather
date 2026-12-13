import type { NestingConfig } from '../store/config-defaults';
import type {
  NestingDataEntity,
  NestingRunMode,
} from '../store/application-runtime-state';
import {
  LEATHER_EDGE_CLEARANCE_MM,
  LEATHER_FREE_ROTATION_ANGLES,
  LEATHER_NESTING_ALGORITHM,
  LEATHER_ROTATION_STEP_DEGREES,
} from '../modules/leather-free-rotation-nesting-engine';
import { GRID_COLLISION_NESTING_ALGORITHM } from '../modules/grid-collision-genetic-engine';
import { SHEET_EDGE_CLEARANCE_MM } from '../modules/sheet-mask';

export async function autoRouteNestingAlgorithm(
  parts: NestingDataEntity[],
  config: NestingConfig,
  setStatus: (message: string) => void,
  worker: Pick<Worker, 'postMessage'> | null,
  mode: NestingRunMode = 'optimize'
): Promise<string> {
  if (!worker) {
    throw new Error('Nesting Worker instance is required to initiate calculations.');
  }
  if (!Number.isSafeInteger(config.widthPX) || config.widthPX <= 0 ||
      !Number.isSafeInteger(config.heightPX) || config.heightPX <= 0) {
    throw new RangeError('Configure valid sheet width and length before starting nesting.');
  }

  const expectedMaskSize = config.widthPX * config.heightPX;
  if (config.sheetMask && config.sheetMask.length !== expectedMaskSize) {
    throw new RangeError('The supplied leather mask does not match the configured sheet dimensions.');
  }
  if (config.sheetMaskSource &&
      (!Number.isSafeInteger(config.sheetMaskSource.width) ||
       config.sheetMaskSource.width <= 0 ||
       !Number.isSafeInteger(config.sheetMaskSource.height) ||
       config.sheetMaskSource.height <= 0 ||
       config.sheetMaskSource.data.length !==
         config.sheetMaskSource.width * config.sheetMaskSource.height)) {
    throw new RangeError('The supplied high-resolution leather mask dimensions are invalid.');
  }
  const hasLeatherMask = Boolean(config.sheetMask || config.sheetMaskSource);
  const runConfig = mode === 'estimate'
    ? {
        ...config,
        GA: {
          ...config.GA,
          GENERATIONS: 1,
          POPULATION_SIZE: Math.min(config.GA.POPULATION_SIZE || 5, 5),
        },
      }
    : config;
  const algorithm = hasLeatherMask
    ? LEATHER_NESTING_ALGORITHM
    : GRID_COLLISION_NESTING_ALGORITHM;

  if (hasLeatherMask) {
    setStatus(
      `Leather free-rotation nesting: ${LEATHER_FREE_ROTATION_ANGLES.length} orientations at ` +
      `${LEATHER_ROTATION_STEP_DEGREES}° steps with ${LEATHER_EDGE_CLEARANCE_MM} mm edge clearance.`
    );
  } else {
    setStatus(
      `Rectangular sheet nesting: ${config.sheetWidthMM} × ${config.sheetHeightMM} mm; ` +
      `${SHEET_EDGE_CLEARANCE_MM} mm edge clearance and ${config.paddingMM} mm part spacing.`
    );
  }
  worker.postMessage({
    type: 'start',
    algorithm,
    mode,
    baseParts: parts,
    configProps: runConfig,
    singleSheetOnly: true,
  });
  return algorithm;
}
