import { cleanPolygonVertices } from './geometry-cleaner';
import type { NestingPart } from '../workers/nesting-contracts';
import {
  getBounds,
  getElementTransform,
  getSignedArea,
  parsePathData,
} from './xml-svg-geometry';
import type { Point } from './xml-svg-geometry';

export { parsePathData, parseTransform } from './xml-svg-geometry';

interface XmlPiece extends NestingPart {
  uid: string;
  code: string;
  index: number;
  name: string;
  polygon: Point[];
  rawVertices: Point[];
  vertices: Point[];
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
  nestingEnables: Record<string, string>;
  previewVertices: Point[];
  previewEntities: unknown[];
}

interface XmlConversionResult {
  succeed: true;
  message: string;
  traceid: string;
  data: {
    pieces: XmlPiece[];
    units: 'mm';
    filename: string;
    status: 'Completed';
    createdat: string;
  };
}

function getLocalName(element: Element | null | undefined): string {
  return String(element?.localName || element?.nodeName || '')
    .split(':')
    .pop()
    ?.toLowerCase() || '';
}

function getChildElement(parent: Element | null, name: string): Element | null {
  return Array.from(parent?.children || []).find((child) => getLocalName(child) === name.toLowerCase()) || null;
}

function getDescendantElements(
  parent: Element,
  name: string,
  matches: Element[] = []
): Element[] {
  for (const child of Array.from(parent?.children || [])) {
    if (getLocalName(child) === name.toLowerCase()) matches.push(child);
    getDescendantElements(child, name, matches);
  }
  return matches;
}

function getChildText(parent: Element, name: string): string {
  return getChildElement(parent, name)?.textContent?.trim() || '';
}

function getPieceVertices(piece: Element, pieceLabel: string): {
  vertices: Point[];
  width: number;
  height: number;
} {
  const shape = getChildElement(piece, 'SHAPE');
  const svg = getChildElement(shape, 'svg');
  const paths = svg ? getDescendantElements(svg, 'path') : [];
  if (paths.length !== 1) {
    throw new Error(`${pieceLabel} must contain exactly one SVG path for its outer contour.`);
  }

  const pathData = paths[0].getAttribute('d') || '';
  if (!pathData.trim()) throw new Error(`${pieceLabel} has an empty SVG contour.`);

  const matrix = getElementTransform(paths[0]);
  const transformed = parsePathData(pathData).map((point) => ({
    x: matrix.a * point.x + matrix.c * point.y + matrix.e,
    y: matrix.b * point.x + matrix.d * point.y + matrix.f,
  }));
  const cleaned = cleanPolygonVertices(transformed, 0.000001);
  if (cleaned.length < 3) throw new Error(`${pieceLabel} does not contain a valid polygon.`);
  if (getSignedArea(cleaned) < 0) cleaned.reverse();

  const bounds = getBounds(cleaned);
  return {
    vertices: cleaned.map((point) => ({
      x: point.x - bounds.minX,
      y: point.y - bounds.minY,
    })),
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
  };
}

function getXmlDocument(xmlContent: string): Document {
  if (typeof DOMParser !== 'function') {
    throw new Error('XML import requires browser XML parsing support.');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(xmlContent)) {
    throw new Error('XML files with document type or entity declarations are not supported.');
  }

  const document = new DOMParser().parseFromString(xmlContent, 'application/xml');
  const parserErrors = document.getElementsByTagName('parsererror');
  if (parserErrors.length > 0) {
    throw new Error(parserErrors[0].textContent || 'The XML document is malformed.');
  }
  return document;
}

function getSourcePieces(xmlContent: string): Element[] {
  if (typeof xmlContent !== 'string' || !xmlContent.trim()) {
    throw new TypeError('XML content is required.');
  }

  const document = getXmlDocument(xmlContent);
  const root = document.documentElement;
  if (getLocalName(root) !== 'style') {
    throw new Error('Unsupported XML format: expected a STYLE root element.');
  }

  const sourcePieces = Array.from(root.children || [])
    .filter((child) => getLocalName(child) === 'piece');
  if (sourcePieces.length === 0) {
    throw new Error('The XML file does not contain any pattern pieces.');
  }

  const declaredPieceCount = Number(getChildText(root, 'PIECES'));
  if (Number.isFinite(declaredPieceCount) && declaredPieceCount > 0 &&
      declaredPieceCount !== sourcePieces.length) {
    throw new Error(
      `The XML declares ${declaredPieceCount} pieces but contains ${sourcePieces.length}.`
    );
  }

  return sourcePieces;
}

function parseXmlPiece(sourcePiece: Element, index: number, codes: Set<string>): XmlPiece {
  const unique = getChildText(sourcePiece, 'UNIQUE');
  const sourceCode = getChildText(sourcePiece, 'CODE');
  const code = unique || sourceCode || `XML_${String(index + 1).padStart(4, '0')}`;
  if (codes.has(code)) throw new Error(`The XML contains duplicate piece identifier "${code}".`);
  codes.add(code);

  const name = getChildText(sourcePiece, 'NAME') || unique || code;
  const material = getChildText(sourcePiece, 'MATERIAL') || 'Default';
  const rawQuantity = getChildText(sourcePiece, 'QUANTITY') || '1';
  const quantity = Number(rawQuantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error(`Piece "${code}" has an invalid quantity "${rawQuantity}".`);
  }

  const { vertices, width, height } = getPieceVertices(sourcePiece, `Piece "${code}"`);
  const area = Math.abs(getSignedArea(vertices));
  if (!Number.isFinite(area) || area <= 0 || width <= 0 || height <= 0) {
    throw new Error(`Piece "${code}" has invalid SVG geometry.`);
  }

  const nesting = getChildElement(sourcePiece, 'NESTING_ENABLES');
  const nestingEnables: Record<string, string> = nesting
    ? Object.fromEntries(Array.from(nesting.attributes || []).map((attribute) => [
      attribute.name.toLowerCase(),
      attribute.value,
    ]))
    : {};

  return {
    uid: `xml_${code}_${index}`,
    code,
    index,
    name: name.toUpperCase(),
    polygon: vertices,
    rawVertices: vertices,
    vertices,
    length: width,
    width: height,
    area,
    material,
    pieceinfo: {
      piecename: name.toUpperCase(),
      quantity,
      material,
      mirror: String(nestingEnables['opposite'] || '').toLowerCase() === 'true',
    },
    orientation: 'free',
    nestingEnables,
    previewVertices: vertices,
    previewEntities: [],
  };
}

function createXmlConversionResult(
  pieces: XmlPiece[],
  originalFilename: string
): XmlConversionResult {
  return {
    succeed: true,
    message: 'Message.Success',
    traceid: `xml_parsed_${Date.now().toString(36)}`,
    data: {
      pieces,
      units: 'mm',
      filename: originalFilename,
      status: 'Completed',
      createdat: new Date().toISOString(),
    },
  };
}

export function convertXmlToDxfResJson(
  xmlContent: string,
  originalFilename = 'pattern.xml'
): XmlConversionResult {
  const sourcePieces = getSourcePieces(xmlContent);
  const codes = new Set<string>();
  const pieces = sourcePieces.map((sourcePiece, index) => parseXmlPiece(sourcePiece, index, codes));

  return createXmlConversionResult(pieces, originalFilename);
}
