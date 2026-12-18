export interface NestingCompletionSummary {
  placedParts: number;
  totalParts: number;
  sheetsUsed: number;
  unplacedParts: number;
  runtimeSeconds: number | null;
  singleSheetOnly: boolean;
}

export interface NestingProgressSummary {
  generation: number;
  bestGeneration: number;
  rotationAngles: number[];
  placedParts: number;
  totalParts: number;
}

export interface NestingEngineStartSummary {
  engine: 'leather' | 'rectangular';
  rotationAngleCount: number;
  edgeClearanceMM: number;
  sheetWidthMM: number;
  sheetHeightMM: number;
}

export type ApplicationStatus =
  | { type: 'ready' }
  | { type: 'message'; message: string }
  | { type: 'starting' }
  | { type: 'engine-started'; summary: NestingEngineStartSummary }
  | { type: 'progress'; summary: NestingProgressSummary }
  | { type: 'stopped' }
  | { type: 'complete'; summary: NestingCompletionSummary };
