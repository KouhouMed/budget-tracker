/**
 * A minimal XLSX writer — multi-sheet, with real numbers and real dates.
 *
 * **Why no dependency.** The candidates were SheetJS (~500 kB minified, and its
 * community build has not tracked the vendor's releases in years), ExcelJS
 * (~900 kB and a Node stream API), and `write-excel-file` (~40 kB, the lightest
 * that works). All three are heavier than the problem: an `.xlsx` is a ZIP of
 * four small XML files, and the only genuinely fiddly part — DEFLATE — is
 * avoidable, because ZIP's stored (uncompressed) method is part of the format
 * and Excel, LibreOffice, Numbers and Google Sheets all read it. What is left
 * is about two hundred lines with no supply chain, which matches how
 * `domain/recurrence.ts` and the PNG export already treat this trade-off.
 *
 * The cost is file size: a stored workbook is roughly the size of its XML,
 * three to five times a compressed one. For a ledger export measured in
 * hundreds of kilobytes that is not a cost worth a 500 kB dependency.
 *
 * **Numbers are numbers.** Every amount is written as `t="n"` with a numeric
 * format applied, so a spreadsheet sums the column instead of concatenating
 * text — which is the entire reason to produce XLSX rather than CSV. Amounts
 * arrive as exact minor units and are converted to a decimal *string* through
 * the money layer, then emitted verbatim into the XML; no float ever multiplies
 * or divides a monetary value here.
 */

import { toDecimalString } from '../money';
import type { CommodityUnit, Minor } from '../types';

export type CellValue =
  | { kind: 'text'; value: string }
  | { kind: 'number'; value: string; format: NumberFormat }
  | { kind: 'date'; value: string }
  | { kind: 'blank' };

/** The formats the workbook declares. Anything else is text. */
export const NUMBER_FORMATS = ['integer', 'decimal', 'money', 'percent'] as const;
export type NumberFormat = (typeof NUMBER_FORMATS)[number];

export interface SheetSpec {
  /** Excel limits a sheet name to 31 characters and forbids `[]:*?/\`. */
  name: string;
  columns: string[];
  rows: CellValue[][];
  /** Freeze the header row. On by default. */
  freezeHeader?: boolean;
}

export function text(value: string | null | undefined): CellValue {
  const s = value === null || value === undefined ? '' : String(value);
  return s === '' ? { kind: 'blank' } : { kind: 'text', value: s };
}

/** An exact minor amount as a spreadsheet number. */
export function money(minor: Minor | null, unit: CommodityUnit): CellValue {
  if (minor === null) return { kind: 'blank' };
  return { kind: 'number', value: toDecimalString(minor, unit.fraction), format: 'money' };
}

export function integer(value: number | null): CellValue {
  if (value === null || !Number.isFinite(value)) return { kind: 'blank' };
  return { kind: 'number', value: String(Math.round(value)), format: 'integer' };
}

/** A ratio 0–1 written as a percentage cell. */
export function percent(value: number | null): CellValue {
  if (value === null || !Number.isFinite(value)) return { kind: 'blank' };
  return { kind: 'number', value: value.toFixed(6), format: 'percent' };
}

export function decimal(value: number | null, places = 2): CellValue {
  if (value === null || !Number.isFinite(value)) return { kind: 'blank' };
  return { kind: 'number', value: value.toFixed(places), format: 'decimal' };
}

/**
 * A `YYYY-MM-DD` string as a real date cell.
 *
 * Excel counts days from 1899-12-30 (the famous 1900 leap-year bug is baked
 * into the format, so the epoch is the 30th, not the 31st). Integer arithmetic
 * only — the same calendar rules `domain/dates.ts` uses.
 */
export function date(value: string | null): CellValue {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return text(value);
  return { kind: 'date', value: String(excelSerial(value)) };
}

const EXCEL_EPOCH_DAYS = 25569; // days between 1899-12-30 and 1970-01-01

function excelSerial(iso: string): number {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000) + EXCEL_EPOCH_DAYS;
}

// ---------------------------------------------------------------------------
// XML
// ---------------------------------------------------------------------------

function escapeXml(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    // Control characters are illegal in XML 1.0 and Excel refuses the file.
    if (code < 0x20 && ch !== '\t' && ch !== '\n' && ch !== '\r') continue;
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (ch === '"') out += '&quot;';
    else if (ch === "'") out += '&apos;';
    else out += ch;
  }
  return out;
}

/** `0` → `A`, `26` → `AA`. */
export function columnName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const remainder = (n - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * Style indices, matching the order the stylesheet declares them.
 * 0 general, 1 header (bold), 2 date, 3 money, 4 integer, 5 decimal, 6 percent.
 */
const STYLE = { general: 0, header: 1, date: 2, money: 3, integer: 4, decimal: 5, percent: 6 };

const STYLE_FOR_FORMAT: Record<NumberFormat, number> = {
  money: STYLE.money,
  integer: STYLE.integer,
  decimal: STYLE.decimal,
  percent: STYLE.percent,
};

function sheetXml(sheet: SheetSpec): string {
  const rows: string[] = [];
  const freeze = sheet.freezeHeader !== false;

  const header = sheet.columns
    .map(
      (name, c) =>
        `<c r="${columnName(c)}1" s="${STYLE.header}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(name)}</t></is></c>`,
    )
    .join('');
  rows.push(`<row r="1">${header}</row>`);

  sheet.rows.forEach((row, r) => {
    const reference = r + 2;
    const cells = row
      .map((cell, c) => {
        const ref = `${columnName(c)}${reference}`;
        switch (cell.kind) {
          case 'blank':
            return '';
          case 'text':
            return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`;
          case 'number':
            return `<c r="${ref}" s="${STYLE_FOR_FORMAT[cell.format]}"><v>${cell.value}</v></c>`;
          case 'date':
            return `<c r="${ref}" s="${STYLE.date}"><v>${cell.value}</v></c>`;
        }
      })
      .join('');
    if (cells !== '') rows.push(`<row r="${reference}">${cells}</row>`);
  });

  // A width per column so the file opens readable rather than in a grid of
  // hashes — the point of exporting XLSX instead of CSV is that it is legible.
  const cols = sheet.columns
    .map((name, c) => `<col min="${c + 1}" max="${c + 1}" width="${widthFor(name)}" customWidth="1"/>`)
    .join('');

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    (freeze
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : '') +
    `<cols>${cols}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    `</worksheet>`
  );
}

function widthFor(header: string): number {
  return Math.min(46, Math.max(11, header.length + 4));
}

/** Excel rejects a workbook whose sheet names collide or carry `[]:*?/\`. */
export function safeSheetName(name: string, taken: ReadonlySet<string>): string {
  const base = String(name || 'Sheet')
    .replace(/[[\]:*?/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31);
  let candidate = base === '' ? 'Sheet' : base;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    const suffix = ` (${n++})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  return candidate;
}

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<numFmts count="2">` +
  `<numFmt numFmtId="164" formatCode="#,##0.00"/>` +
  `<numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/>` +
  `</numFmts>` +
  `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill>` +
  `<fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="7">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
  `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
  `</styleSheet>`;

/** Build the whole package and return its files, ready to zip. */
export function workbookFiles(sheets: readonly SheetSpec[]): Array<{ path: string; text: string }> {
  const used = new Set<string>();
  const named = sheets.map((sheet) => {
    const name = safeSheetName(sheet.name, used);
    used.add(name.toLowerCase());
    return { ...sheet, name };
  });

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    named
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join('') +
    `</Types>`;

  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbook =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    named
      .map(
        (sheet, i) =>
          `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
      )
      .join('') +
    `</sheets></workbook>`;

  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    named
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join('') +
    `<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  return [
    { path: '[Content_Types].xml', text: contentTypes },
    { path: '_rels/.rels', text: rootRels },
    { path: 'xl/workbook.xml', text: workbook },
    { path: 'xl/_rels/workbook.xml.rels', text: workbookRels },
    { path: 'xl/styles.xml', text: STYLES_XML },
    ...named.map((sheet, i) => ({
      path: `xl/worksheets/sheet${i + 1}.xml`,
      text: sheetXml(sheet),
    })),
  ];
}

// ---------------------------------------------------------------------------
// ZIP (stored entries only)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = ((CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a ZIP archive with every entry stored uncompressed.
 *
 * Method 0 is part of the ZIP specification, not a shortcut around it: every
 * reader supports it, and it removes DEFLATE — the only part of writing an
 * `.xlsx` that would justify a dependency.
 */
export function zip(files: ReadonlyArray<{ path: string; text: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.path);
    const data = encoder.encode(file.text);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true); // local file header
    localView.setUint16(4, 20, true); // version needed
    // Bit 11: the file name is UTF-8. Without it an accented sheet name in a
    // path would be read in the reader's own code page.
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true); // method 0 = stored
    localView.setUint16(10, 0, true); // time
    localView.setUint16(12, 0x21, true); // date: 1980-01-01, deterministic
    localView.setUint32(14, crc, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, 0, true);
    centralView.setUint16(14, 0x21, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length;
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/** The whole job: sheets in, `.xlsx` bytes out. */
export function buildXlsx(sheets: readonly SheetSpec[]): Uint8Array {
  return zip(workbookFiles(sheets));
}
