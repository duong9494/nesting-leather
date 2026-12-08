export interface DxfPoint {
    x: number;
    y: number;
    z?: number;
    [key: string]: unknown;
}

export interface DxfVertex extends DxfPoint {
    bulge?: number;
}

export interface NativeDxfExportEntity {
    type: string;
    text?: string;
    height?: number;
    width?: number;
    vertices?: DxfVertex[];
    position?: DxfPoint;
    center?: DxfPoint;
    radius?: number;
    startAngle?: number;
    endAngle?: number;
    closed?: boolean;
    majorAxisEndPoint?: DxfPoint;
    axisRatio?: number;
    controlPoints?: DxfPoint[];
    fitPoints?: DxfPoint[];
    knotValues?: number[];
    degreeOfSplineCurve?: number;
    periodic?: boolean;
    rational?: boolean;
    rotation?: number;
}

export interface DxfPreviewEntity {
    type: string;
    points?: DxfPoint[];
    closed?: boolean;
    text?: string;
    position?: DxfPoint;
    rotation?: number;
    height?: number;
    width?: number;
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
