import type * as NestingContracts from '../workers/nesting-contracts.d.ts';

export type { GridCollisionNestingOptions } from '../workers/nesting-contracts.d.ts';

export const GRID_COLLISION_NESTING_ALGORITHM: 'runGridCollisionNesting';

export function runGridCollisionNesting(
  options: NestingContracts.GridCollisionNestingOptions
): Promise<NestingContracts.NestingEngineResult>;
