import {
  segmentLargestForeground,
  type BinarySheetMaskSource,
} from '../modules/sheet-mask';

interface SheetMaskRequest {
  requestId: number;
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  maxBackgroundDeltaE: number;
}

type SheetMaskResponse =
  | { requestId: number; source: BinarySheetMaskSource | null }
  | { requestId: number; error: string };

interface SheetMaskWorkerScope {
  onmessage: ((event: MessageEvent<SheetMaskRequest>) => void) | null;
  postMessage(message: SheetMaskResponse, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as SheetMaskWorkerScope;

workerScope.onmessage = ({ data }): void => {
  try {
    const source = segmentLargestForeground(
      data.pixels,
      data.width,
      data.height,
      data.maxBackgroundDeltaE
    );
    workerScope.postMessage(
      { requestId: data.requestId, source },
      source ? [source.data.buffer as ArrayBuffer] : []
    );
  } catch (error) {
    workerScope.postMessage({
      requestId: data.requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
