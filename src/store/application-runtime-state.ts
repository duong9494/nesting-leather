import type { NestingConfig } from './config-defaults';
import type { NestingPiece } from './part-library-state.service';

export type NestingRunMode = 'optimize' | 'estimate';

export interface NestingDataEntity {
  vertices?: unknown;
}

export interface ActiveNestingEntity extends NestingDataEntity {
  uid: string;
  handle: string;
  code: string;
  groupKey: string | undefined;
  name: string;
  type: 'LWPOLYLINE';
  patternOnly?: boolean;
  previewEntities: unknown;
  color: string | undefined;
  area: number;
}

export interface ApplicationRuntimeState {
  config: NestingConfig;
  pieces: NestingPiece[];
  materials: string[];
  selectedMaterial: string;
  quantities: Partial<Record<string, number>>;
  includedPieceCodes: readonly string[];
  selectedPieceCode: string | null;
  placedParts: Array<{ x: number; y: number; rotation: number; [key: string]: unknown }>;
  worker: Worker | null;
  discardWorkerResult: boolean;
  restartAfterWorker: boolean;
  stopRequested: boolean;
  activeRunConfig: NestingConfig | null;
}
