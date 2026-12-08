import { rasterizeJsonPiece } from '../modules/json-rasterizer';
import {
  createSafeLayout,
} from '../modules/safe-layout';
import {
  LEATHER_EDGE_CLEARANCE_MM,
  LEATHER_FREE_ROTATION_ANGLES,
  LEATHER_NESTING_ALGORITHM,
  LEATHER_ROTATION_STEP_DEGREES,
  runLeatherFreeRotationNesting,
} from '../modules/leather-free-rotation-nesting-engine';
import { NESTING_SHEET_GAP_MM } from '../store/config-defaults';

import type { NestingConfig as AppNestingConfig } from '../store/config-defaults';
import type {
  NestingConfig,
  NestingEngineResult,
  NestingGenerationPreview,
  NestingPart,
  NestingWorkerResult,
} from './nesting-contracts';

type NestingWorkerRequest =
  | { type: 'cancel' }
  | {
    type: 'start';
    baseParts: NestingPart[];
    configProps: AppNestingConfig;
    algorithm: string;
    mode?: string;
    singleSheetOnly?: boolean;
  }
  | { type: string };

type WorkerErrorEvent = Event & {
  error?: unknown;
  message: string;
  filename?: string;
  lineno?: number;
  colno?: number;
};

type WorkerRejectionEvent = Event & { reason?: unknown };

interface NestingWorkerScope {
  addEventListener(type: 'error', listener: (event: WorkerErrorEvent) => void): void;
  addEventListener(type: 'unhandledrejection', listener: (event: WorkerRejectionEvent) => void): void;
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent<NestingWorkerRequest>) => void) | null;
}

const safeLayout = createSafeLayout(rasterizeJsonPiece);
const {
  getSafeLayoutVariants,
} = safeLayout;

const workerScope = self as unknown as NestingWorkerScope;
let activeController: AbortController | null = null;
let cancelBeforeStart = false;

function formatWorkerError(
  error: unknown,
  fallbackMessage: string
): { message: string; stack?: string } {
  if (error instanceof Error) {
    return { message: error.message || error.name, stack: error.stack };
  }
  return { message: error == null ? fallbackMessage : String(error) };
}

workerScope.addEventListener('error', (event) => {
  const error = formatWorkerError(event.error, event.message);
  const location = event.filename
    ? `${event.filename}${event.lineno ? `:${event.lineno}:${event.colno || 0}` : ''}`
    : '';
  workerScope.postMessage({
    type: 'error',
    message: error.message || location || 'Unknown uncaught worker error.',
    stack: error.stack,
  });
  event.preventDefault();
});

workerScope.addEventListener('unhandledrejection', (event) => {
  const error = formatWorkerError(event.reason, 'Unhandled worker promise rejection.');
  workerScope.postMessage({ type: 'error', ...error });
  event.preventDefault();
});

function getRenderableParts(parts: NestingPart[]): NestingPart[] {
  return (parts || []).map((part) => ({
    uid: part.uid,
    handle: part.handle,
    groupKey: part.groupKey,
    name: part.name,
    w: part.w,
    h: part.h,
    paddingPX: part.paddingPX,
    x: part.x,
    y: part.y,
    sheetIndex: part['sheetIndex'],
    rotation: part.rotation,
    rotationCenter: part.rotationCenter,
    rawVertices: part.rawVertices,
    previewEntities: part.previewEntities,
    sourcePreviewEntities: part['sourcePreviewEntities'],
    geometryPreRotated: part['geometryPreRotated'],
    color: part.color,
  }));
}

function positionPartsOnSheet(
  parts: NestingPart[],
  sheetIndex: number,
  configProps: NestingConfig,
  gapPX: number
): NestingPart[] {
  const offsetX = sheetIndex * (configProps.widthPX + gapPX);
  return parts.map((part) => ({
    ...part,
    x: Number(part.x) + offsetX,
    sheetIndex,
  }));
}

function runNestingAlgorithm(context: {
  algorithm: string;
  baseParts: NestingPart[];
  configProps: AppNestingConfig;
  signal: AbortSignal;
  onPreview: (progress: NestingGenerationPreview) => void;
}): Promise<NestingEngineResult> {
  if (context.algorithm !== LEATHER_NESTING_ALGORITHM) {
    throw new RangeError(`Unsupported nesting algorithm: ${context.algorithm}`);
  }
  workerScope.postMessage({
    type: 'status_update',
    message: `Leather GPU free-rotation engine: optimizing the detected hide with ${LEATHER_FREE_ROTATION_ANGLES.length} rotations at ${LEATHER_ROTATION_STEP_DEGREES}° steps and ${LEATHER_EDGE_CLEARANCE_MM} mm edge clearance...`,
  });
  return runLeatherFreeRotationNesting({
    baseParts: context.baseParts,
    configProps: context.configProps,
    signal: context.signal,
    onGenerationPreview: (preview) => {
      const totalGenerations = Math.max(
        1,
        Number(context.configProps.GA?.GENERATIONS) || 16
      );
      workerScope.postMessage({
        type: 'status_update',
        message: `Leather GPU free rotation: generation ${preview.generation}/${totalGenerations}; ${preview.parts.length}/${context.baseParts.length} patterns placed.`,
      });
      context.onPreview(preview);
    },
  });
}

workerScope.onmessage = async ({ data }) => {
  if (data?.type === 'cancel') {
    if (activeController) {
      activeController.abort();
    } else {
      cancelBeforeStart = true;
      workerScope.postMessage({ type: 'cancelled' });
    }
    return;
  }

  if (data?.type !== 'start' || activeController) return;
  if (cancelBeforeStart) return;

  const controller = new AbortController();
  activeController = controller;

  try {
    const {
      baseParts,
      configProps,
      algorithm,
      mode = 'optimize',
      singleSheetOnly = false,
    } = data as Extract<NestingWorkerRequest, { type: 'start' }>;
    const nestingStartedAt = performance.now();
    const gapMM = NESTING_SHEET_GAP_MM;
    const gapPX = Math.ceil(gapMM * configProps.CURRENT_SCALE);
    const placedParts: NestingPart[] = [];
    let remainingParts = [...baseParts];
    let result: NestingEngineResult & { sheetCount?: number } = { parts: [], bestGen: 0 };
    let sheetIndex = 0;

    while (remainingParts.length > 0 && !controller.signal.aborted) {
      const currentSheetIndex = sheetIndex;
      const sheetParts = remainingParts;
      const sheetResult = await runNestingAlgorithm({
        algorithm,
        baseParts: sheetParts,
        configProps,
        signal: controller.signal,
        onPreview: (progress) => {
          if (!Array.isArray(progress?.parts)) {
            workerScope.postMessage(progress);
            return;
          }
          const previewParts = [
            ...placedParts,
            ...positionPartsOnSheet(progress.parts, currentSheetIndex, configProps, gapPX),
          ];
          workerScope.postMessage({
            ...progress,
            parts: getRenderableParts(previewParts),
            bestParts: getRenderableParts(previewParts),
            bestCount: previewParts.length,
          });
        },
      });
      if (controller.signal.aborted) {
        workerScope.postMessage({ type: 'cancelled' });
        return;
      }

      const returnedParts = Array.isArray(sheetResult.parts) ? sheetResult.parts : [];
      const availableUids = new Set(sheetParts.map((part) => part.uid));
      let newParts = [...new Map(
        returnedParts
          .filter((part) => availableUids.has(part.uid))
          .map((part) => [part.uid, part])
      ).values()];

      if (newParts.length === 0) {
        const blockedParts = sheetParts
        .filter((part) => !getSafeLayoutVariants(
          part,
          configProps,
          LEATHER_FREE_ROTATION_ANGLES
        ).length)
          .map((part) => part.name || part.code || part.uid);
        const details = blockedParts.length > 0
          ? `These parts exceed the configured sheet size (${configProps.sheetWidthMM} × ${configProps.sheetHeightMM} mm): ${blockedParts.join(', ')}.`
          : `No remaining parts fit inside the detected leather boundary (${configProps.sheetWidthMM} × ${configProps.sheetHeightMM} mm).`;
        throw new RangeError(`Nesting cannot place all remaining parts. ${details}`);
      }

      const newUids = new Set(newParts.map((part) => part.uid));
      const positionedParts = positionPartsOnSheet(newParts, currentSheetIndex, configProps, gapPX);
      placedParts.push(...positionedParts);
      remainingParts = remainingParts.filter((part) => !newUids.has(part.uid));
      result = {
        ...sheetResult,
        parts: placedParts,
        sheetCount: currentSheetIndex + 1,
      };

      if (remainingParts.length === 0) break;
      if (singleSheetOnly) {
        workerScope.postMessage({
          type: 'status_update',
          message: `Phôi ${currentSheetIndex + 1}: đã xếp ${newParts.length} mảnh. Còn ${remainingParts.length} mảnh chưa xếp trên phôi này. Tăng kích thước trong Sheet Dimensions để xếp thêm.`,
        });
        break;
      }
      workerScope.postMessage({
        type: 'status_update',
        message: `Phôi ${currentSheetIndex + 1}: ${newParts.length} mảnh. Còn ${remainingParts.length} mảnh, chuyển sang phôi tiếp theo.`,
      });
      sheetIndex += 1;
    }

    const sheetCount = placedParts.reduce(
      (count, part) => Math.max(count, (Number(part['sheetIndex']) || 0) + 1),
      0
    );
    const nestingTimeMs = performance.now() - nestingStartedAt;

    const workerResult: NestingWorkerResult = {
      ...result,
      parts: placedParts,
      sheetCount,
      unplacedParts: remainingParts.length,
      nestingTimeMs,
    };

    workerScope.postMessage({
      type: 'complete',
      mode,
      algorithm,
      singleSheetOnly,
      configProps: null,
      estimateFallback: null,
      result: workerResult,
    });
  } catch (error) {
    const details = formatWorkerError(error, 'Unknown nesting worker error.');
    workerScope.postMessage({
      type: 'error',
      ...details,
    });
  } finally {
    activeController = null;
  }
};
