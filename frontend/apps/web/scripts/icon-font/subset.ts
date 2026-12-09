/**
 * A dependency-free subsetter for the Material Symbols icon font, which draws an icon for the
 * ligature of its name (the text `map` becomes the map glyph through the font's GSUB table).
 *
 * The subset keeps the glyphs of the letters, digits and underscore and the ligatures of the
 * requested names, renumbers the glyphs and writes a WOFF2 file with untransformed tables, which
 * Node's built-in Brotli can produce. `build-icon-font.ts` runs it; `README.md` next to the
 * committed font says when.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, brotliDecompressSync, constants, inflateSync } from 'node:zlib';

export type FontTables = Map<string, Buffer>;

const NAME_PATTERN = /^[a-z0-9_]+$/;

/** Reads the tables of a WOFF 1 file (zlib per table). */
export function readWoff(file: Buffer): FontTables {
  if (file.toString('latin1', 0, 4) !== 'wOFF') throw new Error('not a WOFF file');
  const tables: FontTables = new Map();
  for (let i = 0; i < file.readUInt16BE(12); i += 1) {
    const entry = 44 + i * 20;
    const offset = file.readUInt32BE(entry + 4);
    const compressed = file.readUInt32BE(entry + 8);
    const length = file.readUInt32BE(entry + 12);
    const data = file.subarray(offset, offset + compressed);
    tables.set(file.toString('latin1', entry, entry + 4), compressed < length ? inflateSync(data) : Buffer.from(data));
  }
  return tables;
}

const KNOWN_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

function readBase128(file: Buffer, at: { offset: number }): number {
  let value = 0;
  for (let i = 0; i < 5; i += 1) {
    const byte = file[at.offset++];
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return value;
  }
  throw new Error('bad UIntBase128');
}

function writeBase128(value: number): number[] {
  const bytes = [value & 0x7f];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
}

/**
 * Reads a WOFF2 file. Transformed tables (a compressor's glyf, loca or hmtx) are left out, which
 * is enough to read a character map; files written by {@link writeWoff2} come back whole.
 */
export function readWoff2(file: Buffer): FontTables {
  if (file.toString('latin1', 0, 4) !== 'wOF2') throw new Error('not a WOFF2 file');
  const at = { offset: 48 };
  const directory: Array<{ tag: string; length: number; transformed: boolean }> = [];
  for (let i = 0; i < file.readUInt16BE(12); i += 1) {
    const flags = file[at.offset++];
    let tag = KNOWN_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 63) {
      tag = file.toString('latin1', at.offset, at.offset + 4);
      at.offset += 4;
    }
    const transform = flags >> 6;
    const transformed = tag === 'glyf' || tag === 'loca' ? transform !== 3 : transform !== 0;
    const length = readBase128(file, at);
    directory.push({ tag, length: transformed ? readBase128(file, at) : length, transformed });
  }
  const stream = brotliDecompressSync(file.subarray(at.offset, at.offset + file.readUInt32BE(20)));
  const tables: FontTables = new Map();
  let offset = 0;
  for (const { tag, length, transformed } of directory) {
    if (!transformed) tables.set(tag, stream.subarray(offset, offset + length));
    offset += length;
  }
  return tables;
}

const pad4 = (length: number) => (length + 3) & ~3;

function checksum(data: Buffer): number {
  const padded = Buffer.alloc(pad4(data.length));
  data.copy(padded);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

/** Writes a WOFF2 file with untransformed tables; head's checkSumAdjustment is set first. */
export function writeWoff2(input: FontTables): Buffer {
  const tags = [...input.keys()].sort();
  const head = Buffer.from(input.get('head')!);
  head.writeUInt32BE(0, 8);
  const tables = new Map(input).set('head', head);
  let sfntSize = 12 + 16 * tags.length;
  let sum = 0;
  for (const tag of tags) {
    sfntSize += pad4(tables.get(tag)!.length);
    sum = (sum + checksum(tables.get(tag)!)) >>> 0;
  }
  // The sfnt header and directory are part of the font's checksum; their sum is computed the same
  // way a decoder rebuilds them (tables in tag order, each at a 4-byte boundary).
  const sfntHeader = Buffer.alloc(12 + 16 * tags.length);
  sfntHeader.writeUInt32BE(0x00010000, 0);
  sfntHeader.writeUInt16BE(tags.length, 4);
  const entrySelector = Math.floor(Math.log2(tags.length));
  sfntHeader.writeUInt16BE(2 ** entrySelector * 16, 6);
  sfntHeader.writeUInt16BE(entrySelector, 8);
  sfntHeader.writeUInt16BE(tags.length * 16 - 2 ** entrySelector * 16, 10);
  let tableOffset = sfntHeader.length;
  tags.forEach((tag, i) => {
    const data = tables.get(tag)!;
    sfntHeader.write(tag, 12 + i * 16, 'latin1');
    sfntHeader.writeUInt32BE(checksum(data), 16 + i * 16);
    sfntHeader.writeUInt32BE(tableOffset, 20 + i * 16);
    sfntHeader.writeUInt32BE(data.length, 24 + i * 16);
    tableOffset += pad4(data.length);
  });
  head.writeUInt32BE((0xb1b0afba - ((sum + checksum(sfntHeader)) >>> 0)) >>> 0, 8);

  const directory: number[] = [];
  for (const tag of tags) {
    const known = KNOWN_TAGS.indexOf(tag);
    const transform = tag === 'glyf' || tag === 'loca' ? 3 : 0;
    directory.push((transform << 6) | (known >= 0 ? known : 63));
    if (known < 0) directory.push(...Buffer.from(tag, 'latin1'));
    directory.push(...writeBase128(tables.get(tag)!.length));
  }
  const compressed = brotliCompressSync(Buffer.concat(tags.map((tag) => tables.get(tag)!)), {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_FONT,
      [constants.BROTLI_PARAM_QUALITY]: 11,
    },
  });
  const length = pad4(48 + directory.length + compressed.length);
  const out = Buffer.alloc(length);
  out.write('wOF2', 0, 'latin1');
  out.writeUInt32BE(0x00010000, 4);
  out.writeUInt32BE(length, 8);
  out.writeUInt16BE(tags.length, 12);
  out.writeUInt32BE(sfntSize, 16);
  out.writeUInt32BE(compressed.length, 20);
  out.writeUInt16BE(1, 24);
  Buffer.from(directory).copy(out, 48);
  compressed.copy(out, 48 + directory.length);
  return out;
}

/** Character code to glyph id, from the Windows Unicode cmap subtable (format 4 or 12). */
/** The code points a font maps to a glyph. */
export function characterSet(tables: FontTables): Set<number> {
  return new Set(readCmap(tables.get('cmap')!).keys());
}

function readCmap(cmap: Buffer): Map<number, number> {
  const map = new Map<number, number>();
  for (let i = 0; i < cmap.readUInt16BE(2); i += 1) {
    const offset = cmap.readUInt32BE(8 + i * 8);
    const format = cmap.readUInt16BE(offset);
    if (format === 4 && map.size === 0) {
      const segments = cmap.readUInt16BE(offset + 6) / 2;
      const ends = offset + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const rangeOffsets = deltas + segments * 2;
      for (let s = 0; s < segments; s += 1) {
        const start = cmap.readUInt16BE(starts + s * 2);
        const end = cmap.readUInt16BE(ends + s * 2);
        const delta = cmap.readUInt16BE(deltas + s * 2);
        const rangeOffset = cmap.readUInt16BE(rangeOffsets + s * 2);
        for (let code = start; code <= end && code !== 0xffff; code += 1) {
          let glyph = code;
          if (rangeOffset !== 0) {
            glyph = cmap.readUInt16BE(rangeOffsets + s * 2 + rangeOffset + (code - start) * 2);
            if (glyph === 0) continue;
          }
          map.set(code, (glyph + delta) & 0xffff);
        }
      }
    } else if (format === 12) {
      map.clear();
      for (let g = 0; g < cmap.readUInt32BE(offset + 12); g += 1) {
        const group = offset + 16 + g * 12;
        const first = cmap.readUInt32BE(group + 8);
        for (let code = cmap.readUInt32BE(group); code <= cmap.readUInt32BE(group + 4); code += 1) {
          map.set(code, first + code - cmap.readUInt32BE(group));
        }
      }
      return map;
    }
  }
  return map;
}

interface Ligature {
  readonly first: number;
  readonly components: readonly number[];
  readonly glyph: number;
}

/** The ligature substitutions of the font in lookup order (type 4, also inside type 7). */
function readLigatures(gsub: Buffer): { ligatures: Ligature[]; lookupFlag: number; featureTag: string } {
  const featureList = gsub.readUInt16BE(6);
  const lookupList = gsub.readUInt16BE(8);
  const ligatures: Ligature[] = [];
  let lookupFlag = 0;
  for (let l = 0; l < gsub.readUInt16BE(lookupList); l += 1) {
    const lookup = lookupList + gsub.readUInt16BE(lookupList + 2 + l * 2);
    lookupFlag = gsub.readUInt16BE(lookup + 2);
    for (let s = 0; s < gsub.readUInt16BE(lookup + 4); s += 1) {
      let subtable = lookup + gsub.readUInt16BE(lookup + 6 + s * 2);
      let type = gsub.readUInt16BE(lookup);
      if (type === 7) {
        type = gsub.readUInt16BE(subtable + 2);
        subtable += gsub.readUInt32BE(subtable + 4);
      }
      if (type !== 4) continue;
      const coverage = readCoverage(gsub, subtable + gsub.readUInt16BE(subtable + 2));
      coverage.forEach((first, index) => {
        const set = subtable + gsub.readUInt16BE(subtable + 6 + index * 2);
        for (let k = 0; k < gsub.readUInt16BE(set); k += 1) {
          const ligature = set + gsub.readUInt16BE(set + 2 + k * 2);
          const count = gsub.readUInt16BE(ligature + 2);
          const components = Array.from({ length: count - 1 }, (_, c) => gsub.readUInt16BE(ligature + 4 + c * 2));
          ligatures.push({ first, components, glyph: gsub.readUInt16BE(ligature) });
        }
      });
    }
  }
  return { ligatures, lookupFlag, featureTag: gsub.toString('latin1', featureList + 2, featureList + 6) };
}

function readCoverage(data: Buffer, offset: number): number[] {
  const glyphs: number[] = [];
  const count = data.readUInt16BE(offset + 2);
  if (data.readUInt16BE(offset) === 1) {
    for (let i = 0; i < count; i += 1) glyphs.push(data.readUInt16BE(offset + 4 + i * 2));
  } else {
    for (let i = 0; i < count; i += 1) {
      const range = offset + 4 + i * 6;
      for (let g = data.readUInt16BE(range); g <= data.readUInt16BE(range + 2); g += 1) glyphs.push(g);
    }
  }
  return glyphs;
}

/** Spells a ligature with the characters of its glyphs, or gives undefined. */
function speller(tables: FontTables): (ligature: Ligature) => string | undefined {
  const charOf = new Map<number, string>();
  for (const [code, glyph] of readCmap(tables.get('cmap')!)) {
    // Upper-case letters share the lower-case glyphs; the names are spelled in lower case.
    const char = String.fromCharCode(code);
    if (NAME_PATTERN.test(char)) charOf.set(glyph, char);
  }
  return ({ first, components }) => {
    const chars = [first, ...components].map((g) => charOf.get(g));
    return chars.every((c) => c !== undefined) ? chars.join('') : undefined;
  };
}

/** The icon names the font draws, with the glyph each one becomes. */
export function ligatureNames(tables: FontTables): Map<string, number> {
  const spell = speller(tables);
  const names = new Map<string, number>();
  for (const ligature of readLigatures(tables.get('GSUB')!).ligatures) {
    const name = spell(ligature);
    if (name !== undefined && !names.has(name)) names.set(name, ligature.glyph);
  }
  return names;
}

function glyphData(tables: FontTables, glyph: number): Buffer {
  const loca = tables.get('loca')!;
  const long = tables.get('head')!.readInt16BE(50) === 1;
  const start = long ? loca.readUInt32BE(glyph * 4) : loca.readUInt16BE(glyph * 2) * 2;
  const end = long ? loca.readUInt32BE(glyph * 4 + 4) : loca.readUInt16BE(glyph * 2 + 2) * 2;
  return tables.get('glyf')!.subarray(start, end);
}

/** Calls `visit` with the offset of every component glyph id of a composite glyph. */
function forEachComponent(glyph: Buffer, visit: (offset: number) => void): void {
  if (glyph.length === 0 || glyph.readInt16BE(0) >= 0) return;
  let offset = 10;
  for (;;) {
    const flags = glyph.readUInt16BE(offset);
    visit(offset + 2);
    offset += 4 + (flags & 0x0001 ? 4 : 2);
    if (flags & 0x0008) offset += 2;
    else if (flags & 0x0040) offset += 4;
    else if (flags & 0x0080) offset += 8;
    if (!(flags & 0x0020)) return;
  }
}

function u16(...values: number[]): Buffer {
  const buffer = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => buffer.writeUInt16BE(value & 0xffff, i * 2));
  return buffer;
}

/** A font that draws only the given icon names; throws for a name the font does not have. */
export function subsetIconFont(source: FontTables, names: readonly string[]): FontTables {
  const all = ligatureNames(source);
  const missing = names.filter((name) => !all.has(name));
  if (missing.length > 0) throw new Error(`not in the icon font: ${missing.join(', ')}`);
  const cmap = readCmap(source.get('cmap')!);
  const chars = new Set(names.join(''));
  const { ligatures, lookupFlag, featureTag } = readLigatures(source.get('GSUB')!);
  const charGlyphs = new Set([...chars].map((c) => cmap.get(c.charCodeAt(0))!));
  const wanted = new Set(names.map((name) => all.get(name)!));
  const requested = new Set(names);
  const spell = speller(source);
  const kept = ligatures.filter((l) => requested.has(spell(l) ?? ''));

  const keep = new Set<number>([0, ...charGlyphs, ...wanted]);
  const pending = [...keep];
  while (pending.length > 0) {
    const data = glyphData(source, pending.pop()!);
    forEachComponent(data, (o) => {
      const component = data.readUInt16BE(o);
      if (!keep.has(component)) {
        keep.add(component);
        pending.push(component);
      }
    });
  }
  const order = [...keep].sort((a, b) => a - b);
  const newId = new Map(order.map((old, i) => [old, i]));

  const glyphs = order.map((old) => {
    const data = Buffer.from(glyphData(source, old));
    forEachComponent(data, (o) => data.writeUInt16BE(newId.get(data.readUInt16BE(o))!, o));
    return Buffer.concat([data, Buffer.alloc(pad4(data.length) - data.length)]);
  });
  const loca = Buffer.alloc((order.length + 1) * 4);
  let position = 0;
  glyphs.forEach((g, i) => {
    loca.writeUInt32BE(position, i * 4);
    position += g.length;
  });
  loca.writeUInt32BE(position, order.length * 4);

  const sourceHmtx = source.get('hmtx')!;
  const metrics = source.get('hhea')!.readUInt16BE(34);
  const hmtx = Buffer.concat(
    order.map((old) => {
      const advance = sourceHmtx.readUInt16BE(Math.min(old, metrics - 1) * 4);
      const lsb = old < metrics ? sourceHmtx.readInt16BE(old * 4 + 2) : sourceHmtx.readInt16BE(metrics * 4 + (old - metrics) * 2);
      return u16(advance, lsb);
    }),
  );
  const hhea = Buffer.from(source.get('hhea')!);
  hhea.writeUInt16BE(order.length, 34);
  const maxp = Buffer.from(source.get('maxp')!);
  maxp.writeUInt16BE(order.length, 4);
  const head = Buffer.from(source.get('head')!);
  head.writeInt16BE(1, 50);
  const post = Buffer.from(source.get('post')!.subarray(0, 32));
  post.writeUInt32BE(0x00030000, 0);

  return new Map(source)
    .set('glyf', Buffer.concat(glyphs))
    .set('loca', loca)
    .set('hmtx', hmtx)
    .set('hhea', hhea)
    .set('maxp', maxp)
    .set('head', head)
    .set('post', post)
    .set('cmap', buildCmap([...chars].map((c) => [c.charCodeAt(0), newId.get(cmap.get(c.charCodeAt(0))!)!])))
    .set('GSUB', buildGsub(kept.map((l) => ({ first: newId.get(l.first)!, components: l.components.map((c) => newId.get(c)!), glyph: newId.get(l.glyph)! })), lookupFlag, featureTag));
}

/** A cmap with one format 4 subtable, shared by the Unicode and Windows Unicode records. */
function buildCmap(pairs: Array<[number, number]>): Buffer {
  pairs.sort((a, b) => a[0] - b[0]);
  const segments = [...pairs, [0xffff, 0] as [number, number]];
  const count = segments.length;
  const entrySelector = Math.floor(Math.log2(count));
  const searchRange = 2 ** entrySelector * 2;
  const subtable = Buffer.concat([
    u16(4, 16 + count * 8, 0, count * 2, searchRange, entrySelector, count * 2 - searchRange),
    u16(...segments.map(([code]) => code)),
    u16(0),
    u16(...segments.map(([code]) => code)),
    u16(...segments.map(([code, glyph]) => (code === 0xffff ? 1 : glyph - code))),
    u16(...segments.map(() => 0)),
  ]);
  const header = Buffer.concat([u16(0, 2, 0, 3), Buffer.alloc(4), u16(3, 1), Buffer.alloc(4)]);
  header.writeUInt32BE(20, 8);
  header.writeUInt32BE(20, 16);
  return Buffer.concat([header, subtable]);
}

/** A GSUB with one ligature lookup under the source's feature, for the DFLT and latn scripts. */
function buildGsub(ligatures: Ligature[], lookupFlag: number, featureTag: string): Buffer {
  const firsts = [...new Set(ligatures.map((l) => l.first))].sort((a, b) => a - b);
  const sets = firsts.map((first) => {
    const members = ligatures.filter((l) => l.first === first);
    const bodies = members.map((l) => u16(l.glyph, l.components.length + 1, ...l.components));
    const offsets: number[] = [];
    let offset = 2 + members.length * 2;
    for (const body of bodies) {
      offsets.push(offset);
      offset += body.length;
    }
    return Buffer.concat([u16(members.length, ...offsets), ...bodies]);
  });
  const coverage = u16(1, firsts.length, ...firsts);
  const setOffsets: number[] = [];
  let offset = 6 + firsts.length * 2 + coverage.length;
  for (const set of sets) {
    setOffsets.push(offset);
    offset += set.length;
  }
  const substitution = Buffer.concat([u16(1, 6 + firsts.length * 2, firsts.length, ...setOffsets), coverage, ...sets]);
  const lookupList = Buffer.concat([u16(1, 4), u16(4, lookupFlag, 1, 8), substitution]);
  const langSys = u16(0, 0xffff, 1, 0);
  // ScriptList: two records, each script table is only its default LangSys (offset 4).
  const script = Buffer.concat([u16(4, 0), langSys]);
  const scriptList = Buffer.concat([u16(2), Buffer.from('DFLT', 'latin1'), u16(14), Buffer.from('latn', 'latin1'), u16(14 + script.length), script, script]);
  const featureList = Buffer.concat([u16(1), Buffer.from(featureTag, 'latin1'), u16(8), u16(0, 1, 0)]);
  const header = u16(1, 0, 10, 10 + scriptList.length, 10 + scriptList.length + featureList.length);
  return Buffer.concat([header, scriptList, featureList, lookupList]);
}

/**
 * The source with the text of its line and block comments replaced by spaces; string and template
 * literals stay as they are, so a `//` in a URL or a `/*` in a string is not taken for a comment.
 * Template expressions (`${...}`) are read as code. Regular expression literals are not
 * recognised; an unescaped `//` cannot occur in one outside a character class.
 */
export function withoutComments(source: string): string {
  let out = '';
  let i = 0;
  // One entry per open template expression: the number of `{` still open inside it.
  const templateBraces: number[] = [];
  const blank = (text: string) => text.replace(/[^\r\n]/g, ' ');
  const readTemplate = () => {
    // From just after an opening backtick or a closing `}` of an expression.
    while (i < source.length) {
      const char = source[i];
      if (char === '\\') {
        out += source.slice(i, i + 2);
        i += 2;
      } else if (char === '`') {
        out += char;
        i += 1;
        return;
      } else if (char === '$' && source[i + 1] === '{') {
        out += '${';
        i += 2;
        templateBraces.push(0);
        return;
      } else {
        out += char;
        i += 1;
      }
    }
  };
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
    } else if (char === "'" || char === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== char && source[j] !== '\n') {
        j += source[j] === '\\' ? 2 : 1;
      }
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (char === '`') {
      out += char;
      i += 1;
      readTemplate();
    } else if (templateBraces.length > 0 && (char === '{' || char === '}')) {
      out += char;
      i += 1;
      const depth = templateBraces.length - 1;
      if (char === '{') {
        templateBraces[depth] += 1;
      } else if (templateBraces[depth] > 0) {
        templateBraces[depth] -= 1;
      } else {
        templateBraces.pop();
        readTemplate();
      }
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

/**
 * Every string literal of the app's source that is an icon name of the full font. Names reach
 * `<Icon name>` through props, maps and ternaries, so the scan does not look for `<Icon` but for
 * the literals the names come from; a word that is also an icon name only costs one glyph.
 * Comments are left out (withoutComments): an icon named in a comment ships no glyph.
 */
export function iconNamesInSource(roots: readonly string[], fontNames: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  const visit = (file: string) => {
    if (statSync(file).isDirectory()) {
      for (const entry of readdirSync(file)) if (entry !== 'node_modules') visit(path.join(file, entry));
      return;
    }
    if (!/\.tsx?$/.test(file) || /\.(test|spec)\.tsx?$/.test(file)) return;
    const source = withoutComments(readFileSync(file, 'utf8'));
    for (const match of source.matchAll(/(['"`])([a-z0-9_]+)\1/g)) {
      if (fontNames.has(match[2])) found.add(match[2]);
    }
  };
  roots.forEach(visit);
  return [...found].sort();
}
