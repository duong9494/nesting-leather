import { convertDxfToDxfResJson } from './dxf-to-json-parser';
import { convertXmlToDxfResJson } from './xml-to-json-parser';
import type { NestingPiece, ImportedPartLibrarySummary } from '../store/part-library-state.service';

interface CadParseResult {
  succeed: boolean;
  data?: {
    pieces?: NestingPiece[];
  } | null;
}

interface CadUploadCallbacks {
  setStatusText(message: string): void;
  onImport(pieces: NestingPiece[]): ImportedPartLibrarySummary;
  onFileSelected?(): void;
}

interface CadUploadHandler {
  (file: Pick<File, 'name' | 'text'> | null | undefined, callbacks: CadUploadCallbacks): Promise<void>;
  cancelPending(): void;
}

export function createCadUploadHandler(): CadUploadHandler {
  let latestUploadId = 0;

  const handleUpload: CadUploadHandler = async (file, callbacks) => {
    if (!file) return;

    const uploadId = ++latestUploadId;
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (extension !== 'dxf' && extension !== 'xml') {
      callbacks.setStatusText('❌ Unsupported file type. Please choose a DXF or XML file.');
      return;
    }

    callbacks.onFileSelected?.();
    const formatName = extension.toUpperCase();
    callbacks.setStatusText(
      extension === 'xml'
        ? '⌛ Reading XML piece metadata and SVG contours...'
        : '⌛ Reading DXF blocks and decoding geometry...'
    );

    let pieces: NestingPiece[];
    try {
      const content = await file.text();
      if (uploadId !== latestUploadId) return;

      const converted: CadParseResult = extension === 'xml'
        ? convertXmlToDxfResJson(content, file.name)
        : convertDxfToDxfResJson(content, file.name);
      if (!converted.succeed || !Array.isArray(converted.data?.pieces) ||
          converted.data.pieces.length === 0) {
        callbacks.setStatusText(extension === 'dxf'
          ? '❌ The DXF file does not contain valid pattern blocks.'
          : '❌ The XML file does not contain valid pattern pieces.');
        return;
      }

      pieces = converted.data.pieces.map((piece: NestingPiece): NestingPiece => ({
        ...piece,
        previewVertices: piece.previewVertices || piece['dxfRawVertices'] || piece.rawVertices,
        previewEntities: piece.previewEntities || piece['dxfPreviewEntities'] || [],
      }));
    } catch (error) {
      if (uploadId !== latestUploadId) return;
      const message = error instanceof Error ? error.message : String(error);
      callbacks.setStatusText(`❌ ${formatName} parsing error: ${message}`);
      return;
    }

    if (uploadId !== latestUploadId) return;

    const { uniqueMaterials, totalQuantity } = callbacks.onImport(pieces);
    callbacks.setStatusText(
      `✅ CAD IMPORT COMPLETE!\n` +
      `🔹 Extracted ${pieces.length} pattern shapes (${totalQuantity} total parts, mm).\n` +
      `🔹 Active material group: [${uniqueMaterials[0]}]`
    );
  };

  handleUpload.cancelPending = () => {
    latestUploadId += 1;
  };

  return handleUpload;
}

export const handleCadDirectUpload = createCadUploadHandler();
