export interface DxfGeometryPoint {
  x: number;
  y: number;
  z?: number;
  w?: number;
}

export interface DxfGeometryVertex extends DxfGeometryPoint {
  bulge?: number;
}

export interface NormalizedDxfPreviewEntity {
  type: string;
  points?: DxfGeometryPoint[];
  closed?: boolean;
  text?: string;
  position?: DxfGeometryPoint;
  rotation?: number;
  height?: number;
  width?: number;
}

export interface NativeDxfGeometryEntity {
  type?: string;
  vertices?: DxfGeometryVertex[];
  closed?: boolean;
  center?: DxfGeometryPoint;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  majorAxisEndPoint?: DxfGeometryPoint;
  axisRatio?: number;
  controlPoints?: DxfGeometryPoint[];
  fitPoints?: DxfGeometryPoint[];
  knotValues?: number[];
  degreeOfSplineCurve?: number;
  position?: DxfGeometryPoint;
  startPoint?: DxfGeometryPoint;
  periodic?: boolean;
  rational?: boolean;
  text?: string;
  textHeight?: number;
  height?: number;
  width?: number;
  attachmentPoint?: number;
  rotation?: number;
}
