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
  if (!config.sheetMask || config.sheetMask.length !== config.widthPX * config.heightPX) {
    throw new RangeError('Upload and detect a leather hide before starting nesting.');
  }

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

  setStatus(
    `Leather free-rotation nesting: ${LEATHER_FREE_ROTATION_ANGLES.length} orientations at ` +
    `${LEATHER_ROTATION_STEP_DEGREES}° steps with ${LEATHER_EDGE_CLEARANCE_MM} mm edge clearance.`
  );
  worker.postMessage({
    type: 'start',
    algorithm: LEATHER_NESTING_ALGORITHM,
    mode,
    baseParts: parts,
    configProps: runConfig,
    singleSheetOnly: true,
  });
  return LEATHER_NESTING_ALGORITHM;
}
