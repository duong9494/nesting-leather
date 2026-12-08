import type {
  NestingConfig,
  NestingEngineResult,
  NestingGenerationPreview,
  NestingPart,
  RotationAngle,
} from '../workers/nesting-contracts.d.ts';

export interface GridCollisionNestingOptions {
  baseParts: NestingPart[];
  configProps: NestingConfig;
  signal: AbortSignal;
  onGenerationPreview: (preview: NestingGenerationPreview) => void;
  rotationAngles?: RotationAngle[];
  rotationAngleSets?: RotationAngle[][];
  alternatingRotation?: boolean;
  progressiveMutation?: boolean;
  groupByPartName?: boolean;
  preservePartOrder?: boolean;
  shufflePartGroupsEachGeneration?: boolean;
  interlockingPreference?: boolean;
  allowInterlocking?: boolean;
  sheetEdgeClearanceMM?: number;
}

export const GRID_COLLISION_NESTING_ALGORITHM: string;

export function runGridCollisionNesting(
  options: GridCollisionNestingOptions
): Promise<NestingEngineResult>;
