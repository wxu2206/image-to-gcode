import { PAGE_BREAK, type ExtractedDocument } from './types';

export type DocumentKind = 'docx' | 'pdf';
export const DOCUMENT_LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxXmlBytes: 12 * 1024 * 1024,
  maxPdfObjects: 50_000,
  maxPdfPages: 500,
  maxExtractedCharacters: 500_000,
  maxInflatedStreamBytes: 24 * 1024 * 1024,
  maxAggregateInflatedBytes: 48 * 1024 * 1024,
  maxPdfTokens: 2_000_000,
  maxPdfContentReferences: 10_000,
  maxPdfCmapOperations: 250_000,
  maxPdfCmapCharacters: 2_000_000,
  maxPdfFontReferences: 10_000,
  maxPdfPageTreeDepth: 128,
} as const;

const decoder = new TextDecoder();
const latinDecoder = new TextDecoder('windows-1252');
const pdfWhitespace = new Set([0, 9, 10, 12, 13, 32]);
const little16 = (data: Uint8Array, offset: number) => data[offset] | data[offset + 1] << 8;
const little32 = (data: Uint8Array, offset: number) => (data[offset] | data[offset + 1] << 8 | data[offset + 2] << 16 | data[offset + 3] << 24) >>> 0;

function decodeXmlEntities(value: string): string {
  const named: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  return value.replace(/&#x([0-9a-f]+);|&#(\d+);|&(lt|gt|quot|apos|amp);/gi, (match, hex?: string, dec?: string, entity?: string) => {
    if (hex !== undefined || dec !== undefined) {
      const code = hex !== undefined ? parseInt(hex, 16) : Number(dec);
      const valid = code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0xd7ff)
        || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
      return valid ? String.fromCodePoint(code) : '\uFFFD';
    }
    return entity ? (named[entity.toLowerCase()] ?? match) : match;
  });
}

function scanXmlTagEnd(source: string, start: number): number {
  let quote = '';
  for (let index = start; index < source.length; index += 1) {
    const ch = source[index];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return index;
    }
  }
  return -1;
}

function extractXmlTextNodes(fragment: string): string {
  let text = '';
  let cursor = 0;
  while (cursor < fragment.length) {
    const tagStart = fragment.indexOf('<', cursor);
    if (tagStart < 0) {
      text += fragment.slice(cursor);
      break;
    }
    text += fragment.slice(cursor, tagStart);
    const tagEnd = scanXmlTagEnd(fragment, tagStart + 1);
    if (tagEnd < 0) break;
    cursor = tagEnd + 1;
  }
  return text;
}

export function documentFileKind(file: Pick<File, 'name' | 'type'>): DocumentKind | null {
  const extension = file.name.split('.').pop()?.toLowerCase();
  const mime = file.type.toLowerCase();
  const generic = !mime || mime === 'application/octet-stream';
  if (extension === 'doc') throw new Error('Legacy .doc files are not supported. Convert the document to .docx, then import it again.');
  if (extension === 'docx') return generic || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ? 'docx' : null;
  if (extension === 'pdf') return generic || mime === 'application/pdf' ? 'pdf' : null;
  if (!file.name.includes('.')) {
    if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
    if (mime === 'application/pdf') return 'pdf';
  }
  return null;
}

export function validateDocumentFile(file: Pick<File, 'name' | 'type' | 'size'>): DocumentKind {
  const kind = documentFileKind(file);
  if (!kind) throw new Error('Choose a .docx or text-based .pdf document. Scanned PDFs require OCR first.');
  if (file.size === 0) throw new Error('The selected document is empty.');
  if (file.size > DOCUMENT_LIMITS.maxFileBytes) throw new Error('Choose a document smaller than 25 MB. Split larger documents before importing.');
  return kind;
}

export async function inflate(data: Uint8Array, format: 'deflate' | 'deflate-raw', maximum: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot decompress this document locally. Use a current browser or paste the text directly.');
  try {
    const compressed = new Uint8Array(data.byteLength);
    compressed.set(data);
    const stream = new Response(compressed.buffer).body!.pipeThrough(new DecompressionStream(format));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let byteLength = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maximum) {
        void reader.cancel().catch(() => {});
        throw new Error('The document expands beyond the safe processing limit.');
      }
      chunks.push(value);
    }
    const result = new Uint8Array(byteLength);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.includes('safe processing limit')) throw error;
    throw new Error('The document contains corrupt or unsupported compressed data.');
  }
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const minimum = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) if (little32(bytes, offset) === 0x06054b50) return offset;
  return -1;
}

function extractDocxText(body: string) {
  const lines: string[] = [];
  const paragraphStarts: number[] = [];
  let characters = 0;
  let sourcePages = 1;
  let value = '';
  let index = 0;
  function flushLine() {
    characters += value.length + Number(lines.length > 0);
    if (characters > DOCUMENT_LIMITS.maxExtractedCharacters) {
      throw new Error('The extracted document exceeds 500,000 characters. Split it before importing.');
    }
    lines.push(value);
    value = '';
  }
  while (index < body.length) {
    const open = body.indexOf('<', index);
    if (open < 0) break;
    const comment = body.startsWith('<!--', open);
    if (comment) {
      const end = body.indexOf('-->', open + 4);
      if (end < 0) break;
      index = end + 3;
      continue;
    }
    const tagEnd = scanXmlTagEnd(body, open + 1);
    if (tagEnd < 0) break;
    index = tagEnd + 1;
    const closing = body[open + 1] === '/';
    const rawHeader = body.slice(open + (closing ? 2 : 1), tagEnd);
    const selfClosing = rawHeader.trimEnd().endsWith('/');
    const nameEnd = rawHeader.search(/[\s/]/);
    const fullName = nameEnd < 0 ? rawHeader : rawHeader.slice(0, nameEnd);
    const attrs = nameEnd < 0 ? '' : rawHeader.slice(nameEnd);
    const local = fullName.slice(fullName.indexOf(':') + 1).toLowerCase();
    if (local === 'p') {
      if (closing) {
        const firstLine = paragraphStarts.pop();
        if (firstLine !== undefined && (value || firstLine === lines.length)) flushLine();
      } else {
        if (value) flushLine();
        if (selfClosing) flushLine();
        else paragraphStarts.push(lines.length);
      }
      continue;
    }
    if (closing || !paragraphStarts.length) continue;
    if (local === 't' && !selfClosing) {
      const close = new RegExp(`</${fullName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*>`, 'g');
      close.lastIndex = index;
      const end = close.exec(body);
      if (!end) break;
      value += decodeXmlEntities(extractXmlTextNodes(body.slice(index, end.index)));
      index = close.lastIndex;
    } else if (local === 'tab') value += '\t';
    else if (local === 'lastrenderedpagebreak' || (local === 'br' && /(?:\w+:)?type\s*=\s*["']page["']/i.test(attrs))) {
      value += PAGE_BREAK;
      sourcePages += 1;
      if (sourcePages > DOCUMENT_LIMITS.maxPdfPages) {
        throw new Error('This document has more than 500 source pages. Split it before importing.');
      }
    } else if (local === 'br' || local === 'cr') value += '\n';
    if (characters + value.length > DOCUMENT_LIMITS.maxExtractedCharacters) {
      throw new Error('The extracted document exceeds 500,000 characters. Split it before importing.');
    }
  }
  return { text: lines.join('\n'), sourcePages };
}

export async function extractDocx(bytes: Uint8Array): Promise<ExtractedDocument> {
  if (bytes.length < 4 || little32(bytes, 0) !== 0x04034b50) throw new Error('This .docx is corrupt or is not an Office Open XML document.');
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) throw new Error('This .docx is corrupt: its ZIP directory is missing.');
  const entries = little16(bytes, eocd + 10);
  if (entries > 10_000) throw new Error('This .docx is excessively complex and contains too many ZIP entries.');
  let offset = little32(bytes, eocd + 16);
  let xml: Uint8Array | null = null;
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > bytes.length || little32(bytes, offset) !== 0x02014b50) throw new Error('This .docx has a corrupt ZIP directory.');
    const flags = little16(bytes, offset + 8); const method = little16(bytes, offset + 10);
    const compressedSize = little32(bytes, offset + 20); const uncompressedSize = little32(bytes, offset + 24);
    const nameLength = little16(bytes, offset + 28); const extraLength = little16(bytes, offset + 30); const commentLength = little16(bytes, offset + 32);
    const localOffset = little32(bytes, offset + 42);
    const name = decoder.decode(bytes.slice(offset + 46, offset + 46 + nameLength));
    if (name === 'word/document.xml') {
      if (flags & 1) throw new Error('Password-protected .docx files cannot be imported. Remove encryption and try again.');
      if (uncompressedSize > DOCUMENT_LIMITS.maxXmlBytes) throw new Error('This .docx document body is too large to process safely.');
      if (localOffset + 30 > bytes.length || little32(bytes, localOffset) !== 0x04034b50) throw new Error('This .docx has a corrupt document entry.');
      const localNameLength = little16(bytes, localOffset + 26); const localExtraLength = little16(bytes, localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      if (start + compressedSize > bytes.length) throw new Error('This .docx document entry is truncated.');
      const compressed = bytes.slice(start, start + compressedSize);
      if (method === 0) {
        if (compressed.byteLength > DOCUMENT_LIMITS.maxXmlBytes) throw new Error('The document expands beyond the safe processing limit.');
        xml = compressed;
      }
      else if (method === 8) xml = await inflate(compressed, 'deflate-raw', DOCUMENT_LIMITS.maxXmlBytes);
      else throw new Error(`This .docx uses unsupported ZIP compression method ${method}.`);
      break;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (!xml) throw new Error('This .docx has no main document body. It may be corrupt or use an unsupported format.');
  const source = decoder.decode(xml);
  if (/<!DOCTYPE/i.test(source)) throw new Error('This .docx contains a disallowed document type declaration.');
  const { text, sourcePages } = extractDocxText(source);
  if (!text.trim()) throw new Error('No text was found in this .docx. It may contain only images, drawings, or unsupported embedded objects.');
  return { text, sourcePages, warnings: ['Imported as plain text. The selected writing font replaces document fonts; exact document formatting is not preserved.'] };
}

type PdfCmap = { map: Map<number, string>; twoByte: boolean };
type PdfObject = { body: string; stream?: Uint8Array };
type PdfDecodeContext = { cache: WeakMap<PdfObject, string>; cmapCache: WeakMap<PdfObject, PdfCmap>; inflatedBytes: number; cmapOperations: number; cmapCharacters: number; fontReferences: number };

function scanPdfObjects(bytes: Uint8Array): { source: string; objects: Map<number, PdfObject> } {
  const source = latinDecoder.decode(bytes);
  const objects = new Map<number, PdfObject>();
  const header = /(?:^|[\r\n])[ \t\f]*(\d+)[ \t\f]+(\d+)[ \t\f]+obj\b/g;
  // Index scalar lengths so forward references have the same byte-accurate
  // boundaries as direct lengths. Confirm the terminator before using either.
  const lengths = new Map<string, number>();
  const scalar = /(?:^|[\r\n])[ \t\f]*(\d+)[ \t\f]+(\d+)[ \t\f]+obj[\t\r\n\f ]+(\d+)[\t\r\n\f ]+endobj\b/g;
  for (const match of source.matchAll(scalar)) {
    if (lengths.size >= DOCUMENT_LIMITS.maxPdfObjects) throw new Error('This PDF is excessively complex and contains too many objects.');
    lengths.set(`${match[1]} ${match[2]}`, Number(match[3]));
  }

  const bodyEnd = />>[\t\r\n\f ]*stream[\t ]*(?:\r\n|\r|\n)|\bendobj\b/g;
  const terminator = /(?:\r\n|\n|\r)?endstream[\t\r\n\f ]+endobj\b/y;
  const recovery = /(?:\r\n|\n|\r)endstream[\t\r\n\f ]+endobj\b/g;
  let count = 0;
  for (let match = header.exec(source); match; match = header.exec(source)) {
    count += 1;
    if (count > DOCUMENT_LIMITS.maxPdfObjects) throw new Error('This PDF is excessively complex and contains too many objects.');
    const id = Number(match[1]);
    const start = header.lastIndex;
    bodyEnd.lastIndex = start;
    const end = bodyEnd.exec(source);
    if (!end) throw new Error('This PDF contains an unterminated object.');
    if (end[0] === 'endobj') {
      objects.set(id, { body: source.slice(start, end.index) });
      header.lastIndex = bodyEnd.lastIndex;
      continue;
    }
    const body = source.slice(start, end.index + 2);
    const streamStart = bodyEnd.lastIndex;
    const length = /\/Length[\t\r\n\f ]+(\d+)(?:[\t\r\n\f ]+(\d+)[\t\r\n\f ]+R\b)?/.exec(body);
    const declared = length?.[2] ? lengths.get(`${length[1]} ${length[2]}`) : Number(length?.[1]);
    let streamEnd = streamStart + (declared ?? NaN);
    terminator.lastIndex = streamEnd;
    if (Number.isSafeInteger(streamEnd) && streamEnd <= bytes.length && terminator.test(source)) {
      header.lastIndex = terminator.lastIndex;
    } else {
      // Some producers omit or misreport Length. Recover only at a matched
      // stream/object terminator, never at a bare keyword within binary data.
      recovery.lastIndex = streamStart;
      const fallback = recovery.exec(source);
      if (!fallback) throw new Error('This PDF contains an unterminated stream.');
      streamEnd = fallback.index;
      header.lastIndex = recovery.lastIndex;
    }
    objects.set(id, { body, stream: bytes.subarray(streamStart, streamEnd) });
  }
  if (!count) throw new Error('This PDF is corrupt or uses an unsupported object structure.');
  return { source, objects };
}

function decodeAscii85(bytes: Uint8Array, limit: number): Uint8Array {
  const output = new Uint8Array(Math.min(limit, bytes.length * 4));
  let written = 0;
  let count = 0;
  let value = 0;
  const write = (word: number, length: number) => {
    if (word > 0xffffffff) throw new Error('A PDF ASCII85 stream contains an invalid value.');
    if (written + length > limit) throw new Error('The document expands beyond the safe processing limit.');
    for (let index = 0; index < length; index += 1) output[written++] = word >>> (24 - 8 * index);
  };
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (pdfWhitespace.has(byte)) continue;
    if (byte === 126 && bytes[index + 1] === 62) {
      if (count === 1) break;
      if (count > 1) {
        for (let pad = count; pad < 5; pad += 1) value = value * 85 + 84;
        write(value, count - 1);
      }
      return output.subarray(0, written);
    }
    if (byte === 122 && count === 0) {
      write(0, 4);
      continue;
    }
    if (byte < 33 || byte > 117) break;
    value = value * 85 + byte - 33;
    count += 1;
    if (count === 5) {
      write(value, 4);
      value = count = 0;
    }
  }
  throw new Error('A PDF ASCII85 stream is malformed.');
}

function decodeAsciiHex(bytes: Uint8Array): Uint8Array {
  const source = latinDecoder.decode(bytes);
  const end = source.indexOf('>');
  const hex = source.slice(0, end >= 0 ? end : undefined).split('\0').join('').replace(/[\t\r\n\f ]/g, '');
  if (end < 0 || /[^0-9a-f]/i.test(hex)) throw new Error('A PDF ASCII hex stream is malformed.');
  const output = new Uint8Array(Math.ceil(hex.length / 2));
  for (let index = 0; index < hex.length; index += 2) {
    output[index / 2] = parseInt(hex[index] + (hex[index + 1] ?? '0'), 16);
  }
  return output;
}

async function decodedPdfStream(object: PdfObject, context: PdfDecodeContext): Promise<string> {
  if (!object.stream) return '';
  const cached = context.cache.get(object);
  if (cached !== undefined) return cached;
  let bytes = object.stream;
  const filter = /\/Filter\b[\t\r\n\f ]*(\[[^\]]*\]|\/[\w]+)/.exec(object.body);
  const filters = filter?.[1].match(/\/[\w]+/g) ?? [];
  if ((/\/Filter\b/.test(object.body) && !filters.length) || filters.length > 8
    || (filter && filter[1].replace(/\/\w+|[\s[\]]/g, ''))) {
    throw new Error('A PDF text stream uses an unsupported compression filter.');
  }
  for (const name of filters) {
    if (name === '/FlateDecode' || name === '/Fl') bytes = await inflate(bytes, 'deflate', DOCUMENT_LIMITS.maxInflatedStreamBytes);
    else if (name === '/ASCII85Decode' || name === '/A85') bytes = decodeAscii85(bytes, DOCUMENT_LIMITS.maxInflatedStreamBytes);
    else if (name === '/ASCIIHexDecode' || name === '/AHx') bytes = decodeAsciiHex(bytes);
    else throw new Error('A PDF text stream uses an unsupported compression filter.');
  }
  if (bytes.length > DOCUMENT_LIMITS.maxInflatedStreamBytes) throw new Error('A PDF content stream is too large to process safely.');
  context.inflatedBytes += bytes.byteLength;
  if (context.inflatedBytes > DOCUMENT_LIMITS.maxAggregateInflatedBytes) throw new Error('PDF streams expand beyond the aggregate safe processing limit.');
  const decoded = latinDecoder.decode(bytes);
  context.cache.set(object, decoded);
  return decoded;
}

function refs(source: string, maximum: number = DOCUMENT_LIMITS.maxPdfObjects): number[] {
  const result: number[] = [];
  const pattern = /(\d+)\s+\d+\s+R/g;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (result.length >= maximum) throw new Error('A PDF reference list exceeds the safe processing limit.');
    result.push(Number(match[1]));
  }
  return result;
}

function extractBracketedBlock(source: string, openPattern: RegExp, closeToken: string): string | null {
  const match = openPattern.exec(source);
  if (!match) return null;
  const start = match.index + match[0].length;
  const end = source.indexOf(closeToken, start);
  return end >= start ? source.slice(start, end) : null;
}

function extractDelimitedSections(source: string, startToken: string, endToken: string): string[] {
  const sections: string[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf(startToken, cursor);
    if (start < 0) break;
    const bodyStart = start + startToken.length;
    const end = source.indexOf(endToken, bodyStart);
    if (end < 0) break;
    sections.push(source.slice(bodyStart, end));
    cursor = end + endToken.length;
  }
  return sections;
}

function pageOrder(objects: Map<number, PdfObject>): number[] {
  const catalog = [...objects.entries()].find(([, object]) => /\/Type\s*\/Catalog\b/.test(object.body));
  const root = catalog?.[1].body.match(/\/Pages\s+(\d+)\s+\d+\s+R/)?.[1];
  const result: number[] = []; const visited = new Set<number>();
  const visit = (id: number, depth: number) => {
    if (depth > DOCUMENT_LIMITS.maxPdfPageTreeDepth) throw new Error('PDF page tree exceeds the safe nesting limit.');
    if (visited.has(id)) return; visited.add(id);
    const object = objects.get(id); if (!object) return;
    if (/\/Type\s*\/Page\b/.test(object.body) && !/\/Type\s*\/Pages\b/.test(object.body)) { result.push(id); return; }
    const kids = extractBracketedBlock(object.body, /\/Kids\s*\[/, ']');
    if (kids) for (const child of refs(kids)) visit(child, depth + 1);
  };
  if (root) visit(Number(root), 0);
  if (!result.length) for (const [id, object] of objects) if (/\/Type\s*\/Page\b/.test(object.body) && !/\/Type\s*\/Pages\b/.test(object.body)) result.push(id);
  return result;
}

function unicodeFromHex(hex: string): string {
  const clean = hex.replace(/\s/g, '');
  if (clean.length % 4 === 0) {
    let result = '';
    for (let index = 0; index < clean.length; index += 4) result += String.fromCharCode(parseInt(clean.slice(index, index + 4), 16));
    return result;
  }
  return String.fromCharCode(parseInt(clean, 16));
}

async function parseCmapObject(cmapObject: PdfObject, context: PdfDecodeContext): Promise<PdfCmap> {
  const cached = context.cmapCache.get(cmapObject);
  if (cached) return cached;
  const cmap = await decodedPdfStream(cmapObject, context);
  const map = new Map<number, string>();
  let twoByte = false;
  for (const section of extractDelimitedSections(cmap, 'beginbfchar', 'endbfchar')) {
    for (const pair of section.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      context.cmapOperations += 1;
      if (context.cmapOperations > DOCUMENT_LIMITS.maxPdfCmapOperations) throw new Error('PDF Unicode maps exceed the safe processing limit.');
      if (pair[2].length > 4_096) throw new Error('A PDF Unicode mapping exceeds the safe processing limit.');
      const code = parseInt(pair[1], 16);
      const value = unicodeFromHex(pair[2]);
      context.cmapCharacters += value.length;
      if (context.cmapCharacters > DOCUMENT_LIMITS.maxPdfCmapCharacters) throw new Error('PDF Unicode maps exceed the safe character limit.');
      if (code > 255) twoByte = true;
      map.set(code, value);
    }
  }
  for (const section of extractDelimitedSections(cmap, 'beginbfrange', 'endbfrange')) {
    for (const range of section.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const from = parseInt(range[1], 16); const to = parseInt(range[2], 16); const base = parseInt(range[3], 16);
      if (![from, to, base].every(Number.isSafeInteger) || from < 0 || to < from || to > 0xffffffff || base + (to - from) > 0xffff) {
        throw new Error('A PDF Unicode map contains an invalid range.');
      }
      if (to - from > 2_048) throw new Error('A PDF Unicode range exceeds the safe processing limit.');
      context.cmapOperations += to - from + 1;
      context.cmapCharacters += to - from + 1;
      if (context.cmapOperations > DOCUMENT_LIMITS.maxPdfCmapOperations || context.cmapCharacters > DOCUMENT_LIMITS.maxPdfCmapCharacters) {
        throw new Error('PDF Unicode maps exceed the safe processing limit.');
      }
      if (to > 255) twoByte = true;
      for (let code = from; code <= to; code += 1) map.set(code, String.fromCharCode(base + code - from));
    }
  }
  const parsed: PdfCmap = { map, twoByte };
  context.cmapCache.set(cmapObject, parsed);
  return parsed;
}

const emptyCmap: PdfCmap = { map: new Map(), twoByte: false };

async function fontMaps(page: PdfObject, objects: Map<number, PdfObject>, context: PdfDecodeContext): Promise<Map<string, PdfCmap>> {
  const bodies: string[] = [page.body];
  let inherited = page; const seenParents = new Set<number>();
  for (let depth = 0; depth < 32; depth += 1) {
    const parentId = Number(inherited.body.match(/\/Parent\s+(\d+)\s+\d+\s+R/)?.[1]);
    if (!parentId || seenParents.has(parentId)) break;
    seenParents.add(parentId); const parent = objects.get(parentId); if (!parent) break;
    bodies.push(parent.body); inherited = parent;
  }
  let resourceRef: string | undefined;
  for (const body of bodies) {
    resourceRef = body.match(/\/Resources\s+(\d+)\s+\d+\s+R/)?.[1];
    if (resourceRef) break;
  }
  if (resourceRef) {
    const resourceObject = objects.get(Number(resourceRef));
    if (resourceObject) bodies.push(resourceObject.body);
  }
  let fontBlock: string | null = null;
  for (const body of bodies) {
    fontBlock = extractBracketedBlock(body, /\/Font\s*<</, '>>');
    const indirect = /\/Font[\t\r\n\f ]+(\d+)[\t\r\n\f ]+\d+[\t\r\n\f ]+R\b/.exec(body);
    if (indirect) fontBlock = objects.get(Number(indirect[1]))?.body ?? null;
    if (fontBlock !== null) break;
  }
  const scanSources = fontBlock !== null ? [fontBlock] : bodies;
  const result = new Map<string, PdfCmap>();
  for (const source of scanSources) {
    for (const match of source.matchAll(/\/([\w.+-]+)\s+(\d+)\s+\d+\s+R/g)) {
      context.fontReferences += 1;
      if (context.fontReferences > DOCUMENT_LIMITS.maxPdfFontReferences) throw new Error('PDF font references exceed the safe processing limit.');
      const font = objects.get(Number(match[2]));
      const unicodeRef = font?.body.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/)?.[1];
      const cmapObject = unicodeRef ? objects.get(Number(unicodeRef)) : undefined;
      result.set(match[1], cmapObject ? await parseCmapObject(cmapObject, context) : emptyCmap);
    }
  }
  return result;
}

type PdfToken = { kind: 'string'; bytes: number[] } | { kind: 'name' | 'word'; value: string } | { kind: 'array-start' | 'array-end' };
export function tokenizePdfContent(source: string, maximumTokens: number = DOCUMENT_LIMITS.maxPdfTokens): PdfToken[] {
  const tokens: PdfToken[] = [];
  let index = 0;
  while (index < source.length && tokens.length < maximumTokens) {
    const character = source[index];
    if (/\s/.test(character)) { index += 1; continue; }
    if (character === '%') { while (index < source.length && source[index] !== '\n' && source[index] !== '\r') index += 1; continue; }
    if (character === '[' || character === ']') { tokens.push({ kind: character === '[' ? 'array-start' : 'array-end' }); index += 1; continue; }
    if (character === '(') {
      const bytes: number[] = []; let depth = 1; index += 1;
      while (index < source.length && depth) {
        const next = source.charCodeAt(index++);
        if (next === 0x5c) {
          if (index >= source.length) break;
          const escaped = source.charCodeAt(index++);
          const simple: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
          if (simple[escaped] !== undefined) bytes.push(simple[escaped]);
          else if (escaped >= 48 && escaped <= 55) { let octal = String.fromCharCode(escaped); for (let count = 0; count < 2 && /[0-7]/.test(source[index] ?? ''); count += 1) octal += source[index++]; bytes.push(parseInt(octal, 8)); }
          else if (escaped !== 10 && escaped !== 13) bytes.push(escaped);
        } else if (next === 0x28) { depth += 1; bytes.push(next); }
        else if (next === 0x29) { depth -= 1; if (depth) bytes.push(next); }
        else bytes.push(next & 255);
      }
      tokens.push({ kind: 'string', bytes }); continue;
    }
    if ((character === '<' || character === '>') && source[index + 1] === character) {
      tokens.push({ kind: 'word', value: character + character });
      index += 2;
      continue;
    }
    if (character === '<') {
      const end = source.indexOf('>', index + 1); if (end < 0) break;
      let hex = source.slice(index + 1, end).split('\0').join('').replace(/[\t\r\n\f ]/g, '');
      if (/[^0-9a-f]/i.test(hex)) throw new Error('A PDF content stream contains an invalid hexadecimal string.');
      if (hex.length % 2) hex += '0';
      const bytes: number[] = []; for (let cursor = 0; cursor < hex.length; cursor += 2) bytes.push(parseInt(hex.slice(cursor, cursor + 2), 16));
      tokens.push({ kind: 'string', bytes }); index = end + 1; continue;
    }
    let end = index + 1; while (end < source.length && !/\s/.test(source[end]) && !'[]()<>'.includes(source[end])) end += 1;
    const value = source.slice(index, end); tokens.push({ kind: character === '/' ? 'name' : 'word', value }); index = end;
  }
  if (index < source.length) throw new Error('A PDF content stream exceeds the safe token limit.');
  return tokens;
}

function decodePdfBytes(bytes: number[], cmap: PdfCmap | undefined, maximum: number): string {
  if (cmap && cmap.map.size) {
    const map = cmap.map;
    let result = '';
    const twoByte = cmap.twoByte;
    for (let index = 0; index < bytes.length; index += twoByte ? 2 : 1) {
      const code = twoByte ? (bytes[index] << 8) | (bytes[index + 1] ?? 0) : bytes[index];
      const value = map.get(code) ?? '\uFFFD';
      if (result.length + value.length > maximum) throw new Error('The extracted PDF text exceeds 500,000 characters. Split it before importing.');
      result += value;
    }
    return result;
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    if (Math.floor((bytes.length - 2) / 2) > maximum) throw new Error('The extracted PDF text exceeds 500,000 characters. Split it before importing.');
    let result = ''; for (let index = 2; index + 1 < bytes.length; index += 2) result += String.fromCharCode(bytes[index] << 8 | bytes[index + 1]); return result;
  }
  if (bytes.length > maximum) throw new Error('The extracted PDF text exceeds 500,000 characters. Split it before importing.');
  return latinDecoder.decode(new Uint8Array(bytes));
}

function extractContentText(content: string, maps: Map<string, PdfCmap>, budget: { remaining: number }): string {
  const tokens = tokenizePdfContent(content, budget.remaining); const stack: PdfToken[] = [];
  budget.remaining -= tokens.length;
  let text = ''; let font = ''; let inText = false; let array: PdfToken[] | null = null;
  let arrayDepth = 0;
  const newline = () => { if (text && !text.endsWith('\n')) text += '\n'; };
  const append = (token: PdfToken | undefined) => { if (token?.kind === 'string') text += decodePdfBytes(token.bytes, maps.get(font), DOCUMENT_LIMITS.maxExtractedCharacters - text.length); };
  const pushStack = (token: PdfToken) => {
    stack.push(token);
    if (stack.length > 500) stack.splice(0, stack.length - 100);
  };
  for (const token of tokens) {
    if (token.kind === 'array-start') {
      if (arrayDepth === 0) array = [];
      arrayDepth += 1;
      continue;
    }
    if (token.kind === 'array-end') {
      if (arrayDepth > 0) arrayDepth -= 1;
      continue;
    }
    if (arrayDepth > 0) {
      if (arrayDepth === 1 && token.kind === 'string') array?.push(token);
      continue;
    }
    if (token.kind !== 'word' || !['BT','ET','Tf','Tj','TJ',"'",'"','T*','Td','TD'].includes(token.value)) { pushStack(token); continue; }
    const operator = token.value;
    const operands = array;
    array = null;
    if (operator === 'BT') { inText = true; stack.length = 0; continue; }
    if (operator === 'ET') { if (inText) newline(); inText = false; stack.length = 0; continue; }
    if (!inText) { stack.length = 0; continue; }
    if (operator === 'Tf') { const name = [...stack].reverse().find((item) => item.kind === 'name'); if (name?.kind === 'name') font = name.value.slice(1); }
    else if (operator === 'Tj') append([...stack].reverse().find((item) => item.kind === 'string'));
    else if (operator === 'TJ') { for (const item of operands ?? []) append(item); }
    else if (operator === "'" || operator === '"') { newline(); append([...stack].reverse().find((item) => item.kind === 'string')); }
    else if (operator === 'T*' || operator === 'TD') newline();
    else if (operator === 'Td') { let vertical = 0; for (const item of stack) if (item.kind === 'word' && Number.isFinite(Number(item.value))) vertical = Number(item.value); if (Math.abs(vertical) > 0.01) newline(); }
    stack.length = 0;
  }
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function scanPdfTrailers(source: string): string {
  const sections: string[] = [];
  const pattern = /trailer\s*<</g;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index + match[0].length;
    const end = source.indexOf('>>', start);
    if (end < 0) break;
    sections.push(source.slice(start, end));
    pattern.lastIndex = end + 2;
  }
  return sections.join('\n');
}

export async function extractPdf(bytes: Uint8Array): Promise<ExtractedDocument> {
  const header = latinDecoder.decode(bytes.slice(0, 1024));
  if (!header.includes('%PDF-')) throw new Error('This file is not a valid PDF.');
  const { source, objects } = scanPdfObjects(bytes);
  const decodeContext: PdfDecodeContext = { cache: new WeakMap(), cmapCache: new WeakMap(), inflatedBytes: 0, cmapOperations: 0, cmapCharacters: 0, fontReferences: 0 };
  const trailer = scanPdfTrailers(source);
  if (/\/Encrypt\b/.test(trailer) || [...objects.values()].some((object) => /\/Encrypt\b/.test(object.body))) throw new Error('Encrypted or password-protected PDFs cannot be imported. Remove encryption and try again.');
  // PDF 1.5+ commonly packs page, resource, and font dictionaries into object
  // streams. Expand those bounded dictionaries; stream objects themselves are
  // never permitted inside ObjStm containers by the PDF specification.
  for (const object of [...objects.values()]) {
    if (!/\/Type\s*\/ObjStm\b/.test(object.body)) continue;
    const count = Number(object.body.match(/\/N\s+(\d+)/)?.[1]);
    const first = Number(object.body.match(/\/First\s+(\d+)/)?.[1]);
    if (!Number.isInteger(count) || count < 0 || count > 10_000 || !Number.isInteger(first) || first < 0) throw new Error('A PDF object stream is malformed or excessively complex.');
    const content = await decodedPdfStream(object, decodeContext);
    const header = content.slice(0, first).trim().split(/\s+/).map(Number);
    if (header.length < count * 2 || header.some((value) => !Number.isInteger(value) || value < 0)) throw new Error('A PDF object stream has a corrupt index.');
    for (let index = 0; index < count; index += 1) {
      const id = header[index * 2]; const start = first + header[index * 2 + 1];
      const end = index + 1 < count ? first + header[(index + 1) * 2 + 1] : content.length;
      if (start > end || end > content.length) throw new Error('A PDF object stream has corrupt object offsets.');
      if (!objects.has(id)) objects.set(id, { body: content.slice(start, end) });
    }
    if (objects.size > DOCUMENT_LIMITS.maxPdfObjects) throw new Error('This PDF is excessively complex and contains too many objects.');
  }
  const pages = pageOrder(objects);
  if (!pages.length) throw new Error('No pages were found in this PDF. It may be corrupt.');
  if (pages.length > DOCUMENT_LIMITS.maxPdfPages) throw new Error('This PDF has more than 500 pages. Split it before importing.');
  const extracted: string[] = []; const empty: number[] = []; const tokenBudget = { remaining: DOCUMENT_LIMITS.maxPdfTokens };
  let extractedCharacters = 0;
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const page = objects.get(pages[pageIndex])!; const maps = await fontMaps(page, objects, decodeContext);
    const contentParts: string[] = []; let contentLength = 0;
    const contentMatch = page.body.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/)?.[1];
    for (const reference of refs(contentMatch ?? '', DOCUMENT_LIMITS.maxPdfContentReferences)) {
      const object = objects.get(reference);
      if (!object) continue;
      const decoded = await decodedPdfStream(object, decodeContext);
      contentLength += decoded.length + 1;
      if (contentLength > DOCUMENT_LIMITS.maxAggregateInflatedBytes) throw new Error('PDF page content expands beyond the aggregate safe processing limit.');
      contentParts.push(decoded, '\n');
    }
    const content = contentParts.join('');
    const value = extractContentText(content, maps, tokenBudget);
    if (!value) empty.push(pageIndex + 1);
    extracted.push(value);
    extractedCharacters += value.length;
    if (extractedCharacters > DOCUMENT_LIMITS.maxExtractedCharacters) throw new Error('The extracted PDF text exceeds 500,000 characters. Split it before importing.');
  }
  if (empty.length === pages.length) throw new Error('No selectable text was found. Scanned PDFs require OCR before import.');
  const warnings = ['Imported as plain text. The selected writing font replaces document fonts; exact PDF formatting is not preserved.'];
  if (empty.length) warnings.push(`No selectable text was found on PDF page${empty.length === 1 ? '' : 's'} ${empty.join(', ')}. Scanned pages require OCR.`);
  const text = extracted.join(PAGE_BREAK);
  if (text.length > DOCUMENT_LIMITS.maxExtractedCharacters) throw new Error('The extracted PDF text exceeds 500,000 characters. Split it before importing.');
  return { text, sourcePages: pages.length, warnings };
}

export async function extractDocument(kind: DocumentKind, buffer: ArrayBuffer): Promise<ExtractedDocument> {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength > DOCUMENT_LIMITS.maxFileBytes) throw new Error('Choose a document smaller than 25 MB.');
  return kind === 'docx' ? extractDocx(bytes) : extractPdf(bytes);
}
