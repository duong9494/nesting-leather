import * as THREE from 'three';
import { NURBSCurve } from 'three/addons/curves/NURBSCurve.js';

export interface DxfPoint {
  x: number;
  y: number;
  z?: number;
  w?: number;
}

interface DxfVertex extends DxfPoint {
  bulge?: number;
  [key: string]: unknown;
}

interface DxfGeometry {
  points: DxfPoint[];
  closed: boolean | undefined;
}

export interface NativeDxfEntity {
  type?: string;
  vertices?: DxfVertex[];
  closed?: boolean;
  center?: DxfPoint;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  majorAxisEndPoint?: DxfPoint;
  axisRatio?: number;
  controlPoints?: DxfPoint[];
  fitPoints?: DxfPoint[];
  knotValues?: number[];
  degreeOfSplineCurve?: number;
  position?: DxfPoint;
  startPoint?: DxfPoint;
  periodic?: boolean;
  rational?: boolean;
  text?: string;
  textHeight?: number;
  height?: number;
  width?: number;
  attachmentPoint?: number;
  rotation?: number;
}

export interface DxfEntity {
  type?: string;
  nativeEntity?: NativeDxfEntity | null;
  points?: DxfPoint[];
  closed?: boolean;
}

const sampledNativeGeometry = new WeakMap<NativeDxfEntity, DxfGeometry>();

/**
 * Thuật toán băm mịn đường gấp khúc có chứa cung tròn (Bulge Polyline)
 * Trong DXF, thuộc tính 'bulge' (độ phồng) dùng để biến một đoạn thẳng thành một cung tròn.
 * @param {Array} vertices - Danh sách các đỉnh của đường gấp khúc
 * @param {Boolean} closed - Vòng lặp kín hay mở
 */
function sampleBulgePolyline(vertices: DxfVertex[], closed: boolean | undefined): DxfPoint[] {
  if (vertices.length < 2) return vertices;
  const points = [{ x: vertices[0].x, y: vertices[0].y }];
  // Nếu là hình kín (ví dụ hình chữ nhật bo góc), số đoạn bằng số đỉnh. Nếu mở thì bằng số đỉnh - 1.
  const segmentCount = closed ? vertices.length : vertices.length - 1;

  for (let index = 0; index < segmentCount; index += 1) {
    const start = vertices[index];
    const end = vertices[(index + 1) % vertices.length]; // Điểm cuối segment (vòng về 0 nếu là đoạn cuối hình kín)
    const bulge = Number(start.bulge) || 0;

    // Trường hợp 1: Không có độ phồng (bulge = 0) -> Đây là đoạn thẳng thuần túy
    if (Math.abs(bulge) < 1e-10) {
      if (!closed || index < segmentCount - 1) points.push({ x: end.x, y: end.y });
      continue;
    }

    // Trường hợp 2: Có độ phồng -> Tính toán toán học để băm cung tròn này thành các đoạn thẳng nhỏ
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const chord = Math.hypot(dx, dy); // Độ dài dây cung nối điểm đầu và điểm cuối
    if (!chord) continue;

    // Áp dụng lượng giác hình học AutoCAD:
    const sweep = 4 * Math.atan(bulge); // Góc quét của cung tròn (tính bằng radian)
    const radius = chord * (1 + bulge * bulge) / (4 * Math.abs(bulge)); // Bán kính cung tròn
    const offset = chord * (1 - bulge * bulge) / (4 * bulge); // Khoảng cách từ tâm đến dây cung
    
    // Tìm tọa độ tâm đường tròn (CenterX, CenterY)
    const centerX = (start.x + end.x) / 2 - dy / chord * offset;
    const centerY = (start.y + end.y) / 2 + dx / chord * offset;
    
    // Tính góc xuất phát từ tâm đến điểm đầu
    const startAngle = Math.atan2(start.y - centerY, start.x - centerX);
    
    // Tự động tính số bước băm (steps) dựa trên độ dài cung: Cung càng dài, băm càng nhiều chi tiết (tối thiểu 8, tối đa 240)
    const steps = Math.max(8, Math.min(240, Math.ceil(radius * Math.abs(sweep) / 0.5)));

    // Tiến hành băm cung tròn thành chuỗi các điểm thẳng nhỏ nối đuôi nhau
    for (let step = 1; step <= steps; step += 1) {
      if (closed && index === segmentCount - 1 && step === steps) continue;
      const angle = startAngle + sweep * step / steps;
      points.push({
        x: centerX + radius * Math.cos(angle),
        y: centerY + radius * Math.sin(angle),
      });
    }
  }
  return points;
}

/**
 * Bộ biên dịch thực thể gốc (Native Entity): Nhận diện loại hình học DXF và chuyển về dạng danh sách điểm mượt
 * @param {Object} native - Đối tượng hình học thô từ parser file DXF
 */
function sampleNativeEntity(native: NativeDxfEntity | null | undefined): DxfGeometry | null {
  if (!native) return null;
  if (native && sampledNativeGeometry.has(native)) {
    return sampledNativeGeometry.get(native) ?? null;
  }

  // 🔥 BỘ LỌC CHẶN HATCH CHỦ ĐỘNG: Bỏ qua nếu là thực thể tô bóng mảng đặc/vật liệu
  if (native?.type === 'HATCH') {
    return null;
  }
  // 1. Nếu là ĐOẠN THẲNG (LINE) -> Giữ nguyên các đỉnh, không cần làm mịn
  if (native.type === 'LINE' && native.vertices && native.vertices.length > 1) {
    return { points: native.vertices, closed: false };
  }
  
  // 2. Nếu là ĐƯỜNG GẤP KHÚC (LWPOLYLINE) -> Chạy bộ lọc làm mịn độ phồng (hàm bên trên)
  if (native.type === 'LWPOLYLINE' && native.vertices && native.vertices.length > 1) {
    const geometry = { points: sampleBulgePolyline(native.vertices, native.closed), closed: native.closed };
    sampledNativeGeometry.set(native, geometry);
    return geometry;
  }
  
  // 3. Nếu là CUNG TRÒN (ARC) hoặc HÌNH TRÒN (CIRCLE)
  if (
    (native.type === 'ARC' || native.type === 'CIRCLE') &&
    native.center &&
    typeof native.radius === 'number' &&
    native.radius > 0
  ) {
    const center = native.center;
    const radius = native.radius;
    const startAngle = native.type === 'CIRCLE' ? 0 : (native.startAngle || 0) * Math.PI / 180;
    
    // Tính góc quét (sweep). Nếu là hình tròn khép kín thì góc quét là 2 * PI (360 độ)
    let sweep = native.type === 'CIRCLE'
      ? Math.PI * 2
      : ((Number(native.endAngle) - Number(native.startAngle)) * Math.PI / 180) % (Math.PI * 2);
    if (native.type === 'ARC' && sweep <= 0) sweep += Math.PI * 2;
    
    // Tự động tính toán số phân đoạn băm mịn dựa trên bán kính thực tế (tối thiểu 24, tối đa 360 đoạn)
    const steps = Math.max(24, Math.min(360, Math.ceil(radius * Math.abs(sweep) / 0.5)));
    
    const geometry = {
      points: Array.from({ length: steps + (native.type === 'CIRCLE' ? 0 : 1) }, (_, index) => {
        const angle = startAngle + sweep * index / steps;
        return {
          x: center.x + radius * Math.cos(angle),
          y: center.y + radius * Math.sin(angle),
        };
      }),
      closed: native.type === 'CIRCLE',
    };
    sampledNativeGeometry.set(native, geometry);
    return geometry;
  }
  
  // 4. Nếu là HÌNH ELLIPSE hoặc CUNG ELLIPSE
  if (native.type === 'ELLIPSE' && native.center && native.majorAxisEndPoint) {
    const center = native.center;
    const axis = native.majorAxisEndPoint; // Vector bán trục lớn
    const ratio = native.axisRatio || 1; // Tỷ lệ trục nhỏ / trục lớn
    const start = native.startAngle || 0;
    const end = native.endAngle ?? Math.PI * 2;
    
    let sweep = (end - start) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    
    const major = Math.hypot(axis.x, axis.y); // Độ dài bán trục lớn
    const isClosed = Math.abs(sweep - Math.PI * 2) < 1e-8; // Kiểm tra ellipse kín hay mở
    const steps = Math.max(32, Math.min(360, Math.ceil(major * Math.abs(sweep) / 0.5)));
    
    const geometry = {
      points: Array.from({ length: steps + (isClosed ? 0 : 1) }, (_, index) => {
        const angle = start + sweep * index / steps;
        const majorDistance = Math.cos(angle);
        const minorDistance = Math.sin(angle) * ratio;
        // Áp dụng phép xoay hệ tọa độ dựa trên vector bán trục lớn để vẽ Ellipse nghiêng bất kỳ góc nào
        return {
          x: center.x + axis.x * majorDistance - axis.y * minorDistance,
          y: center.y + axis.y * majorDistance + axis.x * minorDistance,
        };
      }),
      closed: isClosed,
    };
    sampledNativeGeometry.set(native, geometry);
    return geometry;
  }
  
  // 5. Nếu là ĐƯỜNG CONG NÚT (SPLINE) - Loại hình học phức tạp nhất trong cơ khí
  if (
    native.type === 'SPLINE' &&
    native.controlPoints &&
    native.controlPoints.length > 1 &&
    native.knotValues &&
    native.knotValues.length > native.controlPoints.length
  ) {
    try {
      // Xác định bậc của spline (thường là bậc 3 - Cubic Spline)
      const degree = Math.min(
        Math.max(1, Number(native.degreeOfSplineCurve) || 3),
        native.controlPoints.length - 1
      );
      // Sử dụng thư viện toán NURBSCurve của Three.js để tính toán giải thuật đường cong phi tuyến chuyên nghiệp
      const curve = new NURBSCurve(
        degree,
        native.knotValues,
        native.controlPoints.map((point) => new THREE.Vector4(point.x, point.y, point.z || 0, point.w || 1)),
        degree,
        native.knotValues.length - degree - 1
      );
      // Băm mịn đường cong spline (mỗi điểm kiểm soát nhân thêm 16 phân đoạn nhỏ)
      const points = curve.getPoints(Math.max(64, native.controlPoints.length * 16))
        .map(({ x, y }) => ({ x, y }));
      if (points.length > 1) {
        const geometry = { points, closed: native.closed };
        sampledNativeGeometry.set(native, geometry);
        return geometry;
      }
    } catch (error) {
      // Bản vá an toàn: Nếu tính toán NURBS lỗi do file DXF lỗi cấu trúc nút, hệ thống không bị crash mà chỉ đưa ra cảnh báo
      console.warn('Unable to render DXF spline as NURBS; using sampled preview points.', error);
    }
  }
  
  // 6. Nếu là ĐIỂM (POINT) đơn lẻ -> Trả về mảng chứa đúng 1 tọa độ đơn độc
  if (native.type === 'POINT' && native.position) {
    return { points: [native.position], closed: false };
  }
  
  return null; // Không thuộc các loại hình học trên
}

/**
 * HÀM EXPORT CHÍNH: Lấy thông tin hình học hoàn chỉnh của một thực thể DXF
 * Hàm này sẽ cố gắng giải mã cấu trúc nativeEntity phức tạp trước. 
 * Nếu không thành công, nó sẽ dùng làm fallback dữ liệu thô 'entity.points' có sẵn.
 */
export function getDxfEntityGeometry(entity: DxfEntity): DxfGeometry {
  // 🔥 BỎ QUA CHỦ ĐỘNG: Kiểm tra cả gốc cấp đối tượng bao ngoài entity
  if (entity?.type === 'HATCH' || entity?.nativeEntity?.type === 'HATCH') {
    return { points: [], closed: false };
  }

  return sampleNativeEntity(entity.nativeEntity) || {
    points: entity.points || [],
    closed: Boolean(entity.closed),
  };
}