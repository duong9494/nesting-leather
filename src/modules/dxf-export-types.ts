import type {
    DxfGeometryPoint,
    DxfGeometryVertex,
    NativeDxfGeometryEntity,
    NormalizedDxfPreviewEntity,
} from './dxf-geometry-contract';

export interface DxfPoint {
    x: DxfGeometryPoint['x'];
    y: DxfGeometryPoint['y'];
    z?: DxfGeometryPoint['z'];
    w?: DxfGeometryPoint['w'];
}

export interface DxfVertex extends DxfPoint, DxfGeometryVertex {
}

export interface NativeDxfExportEntity extends NativeDxfGeometryEntity {
    type: string;
}

export interface DxfPreviewEntity extends NormalizedDxfPreviewEntity {
    points?: DxfPoint[];
    position?: DxfPoint;
    nativeEntity?: NativeDxfExportEntity | null;
}

export interface DxfSourcePart {
    code?: string;
    rawVertices?: DxfPoint[];
    vertices?: DxfPoint[];
    polygon?: DxfPoint[];
    previewVertices?: DxfPoint[];
    previewEntities?: DxfPreviewEntity[];
}

export interface DxfPlacedPart {
    handle?: string;
    uid?: string;
    sheetIndex?: number;
    x: number;
    y: number;
    h: number;
    rotation: number;
    rotationCenter?: DxfPoint;
    paddingPX?: number;
    rawVertices?: DxfPoint[];
    previewEntities?: DxfPreviewEntity[];
    sourcePreviewEntities?: DxfPreviewEntity[];
}

export interface DxfExportConfig {
    sheetWidthMM: number;
    sheetHeightMM: number;
    CURRENT_SCALE: number;
    paddingMM: number;
    widthPX?: number;
}

export interface DxfExportResult {
    blob: Blob;
    filename: string;
}
