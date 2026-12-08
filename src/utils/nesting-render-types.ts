export interface GeometryPoint {
  x: number;
  y: number;
}

export interface RenderConfig {
  CURRENT_SCALE: number;
  paddingPX: number;
  widthPX: number;
  heightPX: number;
}

export interface DxfPreviewEntity {
  text?: unknown;
  position?: GeometryPoint;
  rotation?: unknown;
  height?: unknown;
  type?: string;
  nativeEntity?: { type?: string } | null;
  points?: GeometryPoint[];
  closed?: boolean;
}

export interface RenderPart {
  rawVertices?: GeometryPoint[] | null;
  x?: unknown;
  y?: unknown;
  paddingPX?: number;
  color?: unknown;
  rotation?: unknown;
  rotationCenter?: unknown;
  geometryPreRotated?: unknown;
  previewEntities?: DxfPreviewEntity[] | null;
  [key: string]: unknown;
}

export interface PreviewBounds {
  minX: number;
  minY: number;
  scale: number;
  padding: number;
}
