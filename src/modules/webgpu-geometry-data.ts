import type { RasterizedPart } from '../workers/nesting-contracts';

interface GeometryPart {
    vertices: Array<{ x: number; y: number }>;
    width: number;
    height: number;
}

function getGeometryPart(part: RasterizedPart | null | undefined): GeometryPart {
    const vertices = part?.rawVertices || [];
    if (vertices.length < 3) return { vertices: [], width: 0, height: 0 };

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const vertex of vertices) {
        minX = Math.min(minX, vertex.x);
        minY = Math.min(minY, vertex.y);
        maxX = Math.max(maxX, vertex.x);
        maxY = Math.max(maxY, vertex.y);
    }

    return {
        vertices: vertices.map((vertex) => ({ x: vertex.x - minX, y: vertex.y - minY })),
        width: maxX - minX,
        height: maxY - minY,
    };
}

export function createGeometryUploadData(
    parts: Array<RasterizedPart | null | undefined>
): Float32Array {
    const geometryParts = parts.map(getGeometryPart);
    const metadataLength = 1 + geometryParts.length * 4;
    const requiredLength = metadataLength + geometryParts.reduce(
        (total, part) => total + part.vertices.length * 2,
        0
    );
    const data = new Float32Array(requiredLength);
    data[0] = geometryParts.length;

    let vertexOffset = metadataLength;
    for (let index = 0; index < geometryParts.length; index += 1) {
        const geometry = geometryParts[index];
        const metadataOffset = 1 + index * 4;
        data[metadataOffset] = vertexOffset;
        data[metadataOffset + 1] = geometry.vertices.length;
        data[metadataOffset + 2] = geometry.width;
        data[metadataOffset + 3] = geometry.height;
        for (const vertex of geometry.vertices) {
            data[vertexOffset++] = vertex.x;
            data[vertexOffset++] = vertex.y;
        }
    }

    return data;
}
