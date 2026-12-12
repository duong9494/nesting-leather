export { insetSheetMask, resizeSheetMask } from './sheet-mask-geometry';

export interface BinarySheetMaskSource {
  data: Uint8Array;
  width: number;
  height: number;
}

export const SHEET_EDGE_CLEARANCE_MM = 7;
export const LEATHER_EDGE_CLEARANCE_MM = SHEET_EDGE_CLEARANCE_MM;
