// --- File: modules/geometry-cleaner.ts ---

export interface PolygonVertex {
    x: number;
    y: number;
}

/**
 * Hàm lọc và làm sạch các đỉnh đa giác bị trùng lặp hoặc quá sát nhau (< 0.05mm)
 * Giúp triệt tiêu lỗi vector siêu ngắn gây lỗi tính toán lượng giác và răng cưa Canvas.
 */
export function cleanPolygonVertices(
    vertices: PolygonVertex[] | null | undefined,
    tolerance = 0.05
): PolygonVertex[] {
    if (!vertices || vertices.length < 3) return [];
    
    // Khởi tạo mảng chứa đỉnh sạch với đỉnh đầu tiên
    const cleaned = [vertices[0]];
    const sqTolerance = tolerance * tolerance;

    for (let i = 1; i < vertices.length; i++) {
        const p1 = cleaned[cleaned.length - 1];
        const p2 = vertices[i];
        const sqDist = (p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2;
        
        // Chỉ giữ lại các đỉnh có khoảng cách thực tế lớn hơn sai số cho phép
        if (sqDist > sqTolerance) {
            cleaned.push(p2);
        }
    }
    
    // Kiểm tra và khử trùng lặp giữa điểm cuối cùng và điểm đầu tiên của đa giác khép kín
    if (cleaned.length > 2) {
        const pFirst = cleaned[0];
        const pLast = cleaned[cleaned.length - 1];
        const sqDistArr = (pFirst.x - pLast.x) ** 2 + (pFirst.y - pLast.y) ** 2;
        if (sqDistArr <= sqTolerance) {
            cleaned.pop(); // Loại bỏ điểm cuối bị trùng lặp
        }
    }
    return cleaned;
}
