import type {
  NestingConfig as AppNestingConfig,
  RotationMode,
} from '../store/config-defaults';

export type RotationAngle = number;

export type NestingContourPoint =
  | readonly [unknown, unknown]
  | { x?: unknown; y?: unknown }
  | null;

export interface NestingPart {
  uid?: string;
  name?: string;
  code?: string;
  handle?: string;
  groupKey?: string;
  color?: string;
  area?: unknown;
  patternOnly?: boolean;
  w?: number;
  h?: number;
  x?: number;
  y?: number;
  rotation?: number;
  rotationCenter?: { x: number; y: number };
  paddingPX?: number;
  vertices?: NestingContourPoint[];
  rawVertices?: NestingContourPoint[];
  polygon?: NestingContourPoint[];
  pieceinfo?: {
    piecename?: string;
    material?: string;
    quantity?: number;
    mirror?: boolean;
  };
  previewEntities?: unknown[];
  [key: string]: unknown;
}

export interface RasterizedPart {
  uid?: string;
  handle?: string;
  groupKey?: string;
  name?: string;
  color?: string;
  rotation?: number;
  w: number;
  h: number;
  area?: number;
  x?: number;
  y?: number;
  paddingPX?: number;
  grid?: Uint32Array;
  partBitRows?: Uint32Array;
  partWordStride?: number;
  activePartWordCoordinates?: Uint32Array;
  rotationCenter?: { x: number; y: number };
  rawVertices?: Array<{ x: number; y: number }>;
  previewEntities?: unknown[];
  placed?: boolean;
  sourcePreviewEntities?: unknown[];
  geometryPreRotated?: boolean;
  [key: string]: unknown;
}

export interface PlacedRasterizedPart extends RasterizedPart {
  x: number;
  y: number;
  placed: true;
  geometryPreRotated: true;
}

export interface NestingConfig {
  CURRENT_SCALE: number;
  paddingMM: number;
  widthPX: number;
  heightPX: number;
  GA?: {
    GENERATIONS?: number;
    POPULATION_SIZE?: number;
    MUTATION_RATE?: number;
    ELITISM_COUNT?: number;
    PROFILE?: boolean;
    GRAVITY_WEIGHT?: number;
    ROTATION_STEP_DEGREES?: number;
    ROTATION_MODE?: RotationMode;
  };
  sheetWidthMM?: number;
  sheetHeightMM?: number;
  sheetMask?: Uint8Array;
  sheetMaskSource?: {
    data: Uint8Array;
    width: number;
    height: number;
    widthMM?: number;
    heightMM?: number;
    pixelsPerMM?: number;
    calibrationConfidence?: number;
  };
  sheetMaskInsetMM?: number;
}

export interface NestingGenerationPreview {
  type: 'generation';
  generation: number;
  parts: NestingPart[];
  bestGen?: number;
  rotationAngles?: RotationAngle[];
  bestFitness?: number;
  bestCount?: number;
  bestFitnessSoFar?: number;
  bestParts?: NestingPart[];
}

export interface NestingEngineResult {
  parts: NestingPart[];
  bestGen?: number;
  generation?: number;
  fitnessScore?: number;
  totalPlaced?: number;
  [key: string]: unknown;
}

export interface NestingWorkerResult extends NestingEngineResult {
  sheetCount: number;
  unplacedParts: number;
  nestingTimeMs: number;
}

export interface NestingEngineStartedMessage {
  type: 'nesting_started';
  engine: 'leather' | 'rectangular';
  rotationAngleCount: number;
  edgeClearanceMM: number;
  sheetWidthMM: number;
  sheetHeightMM: number;
}

export interface NestingStatusUpdateMessage {
  type: 'status_update';
  message: string;
}

export interface NestingWorkerErrorMessage {
  type: 'error';
  message: string;
  stack?: string;
}

export interface NestingWorkerCancelledMessage {
  type: 'cancelled';
}

export interface NestingWorkerCompleteMessage {
  type: 'complete';
  algorithm: string;
  singleSheetOnly: boolean;
  configProps: AppNestingConfig | null;
  result: NestingWorkerResult;
}

export type NestingWorkerMessage =
  | NestingEngineStartedMessage
  | NestingStatusUpdateMessage
  | NestingGenerationPreview
  | NestingWorkerErrorMessage
  | NestingWorkerCancelledMessage
  | NestingWorkerCompleteMessage;

export type NestingAlgorithm = 'runLeatherFreeRotationNesting' | 'runGridCollisionNesting';

export interface NestingEngineOptions {
  baseParts: NestingPart[];
  configProps: NestingConfig;
  signal: AbortSignal;
  onGenerationPreview?: (preview: NestingGenerationPreview) => void;
}

export interface GridCollisionNestingOptions extends NestingEngineOptions {
  rotationAngles?: RotationAngle[];
  rotationAngleSets?: RotationAngle[][];
  randomizeRotations?: boolean;
  alternatingRotation?: boolean;
  progressiveMutation?: boolean;
  groupByPartName?: boolean;
  preservePartOrder?: boolean;
  shufflePartGroupsEachGeneration?: boolean;
  partSpacingMM?: number;
  sheetEdgeClearanceMM?: number;
}

export interface SafeLayoutEntry {
  part: NestingPart;
  originalIndex: number;
  variants: RasterizedPart[];
}

export interface SafeLayoutResult {
  parts: PlacedRasterizedPart[];
  complete: boolean;
  unplacedParts?: (string | undefined)[];
  usedHeight: number;
  reason: string;
}

export interface SafeLayout {
  getSafeLayoutVariants: (
    part: NestingPart,
    configProps: NestingConfig,
    rotationAngles?: RotationAngle[]
  ) => RasterizedPart[];
  packSafeLayout: (
    entries: SafeLayoutEntry[],
    configProps: NestingConfig,
    signal: AbortSignal,
    allowPartial?: boolean,
    groupByPartName?: boolean,
    preservePartOrder?: boolean
  ) => SafeLayoutResult;
  createSafeSheetLayout: (
    baseParts: NestingPart[],
    configProps: NestingConfig,
    signal: AbortSignal,
    rotationAngles?: RotationAngle[],
    groupByPartName?: boolean,
    preservePartOrder?: boolean
  ) => SafeLayoutResult;
}

export type RasterizeJsonPiece = (
  part: NestingPart,
  rotation?: number,
  scale?: number,
  paddingMM?: number,
  options?: { paddingPX?: number }
) => RasterizedPart | null | undefined;
