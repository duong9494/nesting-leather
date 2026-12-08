import type {
    DxfGeometryPoint,
    NormalizedDxfPreviewEntity,
} from './dxf-geometry-contract';

export interface Point2D {
    x: DxfGeometryPoint['x'];
    y: DxfGeometryPoint['y'];
}

export interface BulgeVertex extends Point2D {
    bulge?: number;
}

export type DxfPair = [string, string];

export interface DxfEntityRecord {
    type: string;
    pairs: DxfPair[];
}

export interface Contour {
    points: Point2D[];
    closed: boolean;
}

export interface DxfPreviewEntity extends NormalizedDxfPreviewEntity {
    [key: string]: unknown;
}

export interface DxfMetadata {
    pieceName: string;
    materialName: string;
    quantity: number;
}

export interface InsertTransform {
    blockName: string;
    x: number;
    y: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    rowCount: number;
    columnCount: number;
    rowSpacing: number;
    columnSpacing: number;
}

export interface PieceTransform {
    x?: number;
    y?: number;
    rotation?: number;
    scaleX?: number;
    scaleY?: number;
}

export interface InsertInstance extends PieceTransform {
    x: number;
    y: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
}

export interface BlockMetadata {
    name: string;
    material: string;
    quantity: number;
}

export interface NormalizedDxfGeometry {
    blocksGeometry: Record<string, Point2D[]>;
    blocksContours: Record<string, Point2D[][]>;
    blocksContourOrigins: Record<string, Point2D>;
    blocksPreviewEntities: Record<string, DxfPreviewEntity[]>;
    blocksMetaInfo: Record<string, BlockMetadata>;
    insertCounts: Record<string, number>;
    insertInstances: Record<string, InsertInstance[]>;
}

export type ParsedDxfGeometry = NormalizedDxfGeometry;

export interface NestingPieceData {
    uid: string;
    code: string;
    index: number;
    name: string;
    polygon: Point2D[];
    rawVertices: Point2D[];
    vertices: Point2D[];
    length: number;
    width: number;
    area: number;
    material: string;
    pieceinfo: {
        piecename: string;
        quantity: number;
        material: string;
        mirror: boolean;
    };
    orientation: 'free';
    [key: string]: unknown;
}

export interface DxfResJson {
    succeed: true;
    message: string;
    traceid: string;
    data: {
        pieces: NestingPieceData[];
        units: 'Unitless';
        filename: string;
        status: 'Completed';
        createdat: string;
    };
}
