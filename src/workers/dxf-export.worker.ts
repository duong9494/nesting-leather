import { createDxfBlob } from '../modules/dxf-exporter';

interface DxfExportRequest {
  placedParts: Parameters<typeof createDxfBlob>[0];
  sourceParts: Parameters<typeof createDxfBlob>[1];
  config: Parameters<typeof createDxfBlob>[2];
}

self.onmessage = ({ data }: MessageEvent<DxfExportRequest>): void => {
  try {
    const result = createDxfBlob(data.placedParts, data.sourceParts, data.config);
    self.postMessage({ type: 'complete', result });
  } catch (error) {
    self.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }
};
