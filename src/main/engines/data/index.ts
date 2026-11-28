/**
 * Data conversion between JSON, CSV, TSV, YAML, TOML and XLSX.
 *
 * Fidelity rules:
 * - CSV/TSV cells are read as text. Only unambiguous values are typed: integers without leading
 *   zeros that fit in a double exactly, plain decimals, and true/false. "007", "+44…" and
 *   20-digit IDs stay strings.
 * - JSON integers that cannot be represented exactly keep their original digits as strings.
 * - Text cells that start with = + - @ TAB or CR are prefixed with ' when writing CSV/TSV/XLSX
 *   (OWASP CSV-injection guidance).
 */
import { promises as fs } from 'node:fs';
import Papa from 'papaparse';
import YAML from 'yaml';
import * as TOML from 'smol-toml';
import { LIMITS } from '@shared/constants';
import { extOf, normaliseExt } from '@shared/catalog';
import { decodeText, readFileLimited } from '../../security/files';
import { EngineError } from '../types';
import type { PureReporter } from '../pure-types';

export type Scalar = string | number | boolean | null;
export type Tree = Scalar | Tree[] | { [k: string]: Tree };

export interface Table {
  columns: string[];
  rows: Scalar[][];
}

export type DataModel = { kind: 'tree'; value: Tree } | { kind: 'table'; table: Table; sheets?: { name: string; table: Table }[] };

// ───────────────────────────── scalar handling ─────────────────────────────

const INT_RE = /^-?(0|[1-9]\d*)$/;
const DEC_RE = /^-?(0|[1-9]\d*)\.\d+$/;

/** Types a text cell only when doing so cannot lose information. */
export function inferScalar(s: string): Scalar {
  if (s === '') return '';
  if (INT_RE.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : s;
  }
  if (DEC_RE.test(s) && s.length <= 17) {
    const n = Number(s);
    return String(n) === s ? n : s;
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  return s;
}

const FORMULA_START = /^[=+\-@\t\r]/;

/** Neutralises spreadsheet formula injection in text cells. */
export function escapeFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

function scalarToText(v: Tree | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// ───────────────────────────── flatten / unflatten ─────────────────────────────

export function flatten(value: Tree, prefix = '', out: Record<string, Scalar> = {}): Record<string, Scalar> {
  if (value === null || typeof value !== 'object') {
    out[prefix || 'value'] = value;
    return out;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) out[prefix || 'value'] = '';
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
    return out;
  }
  const entries = Object.entries(value);
  if (entries.length === 0 && prefix) out[prefix] = '';
  for (const [k, v] of entries) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

const PATH_TOKEN = /([^.[\]]+)|\[(\d+)\]/g;

function parsePath(path: string): (string | number)[] | null {
  const tokens: (string | number)[] = [];
  let consumed = 0;
  for (const m of path.matchAll(PATH_TOKEN)) {
    if (m[1] !== undefined) tokens.push(m[1]);
    else tokens.push(Number(m[2]));
    consumed += m[0].length;
  }
  const dots = (path.match(/\./g) ?? []).length;
  return consumed + dots === path.length && tokens.length ? tokens : null;
}

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/** Rebuilds nested objects from "a.b[0].c" style columns. Returns null if the headers are not paths. */
export function unflatten(row: Record<string, Scalar>): Tree | null {
  const root: Record<string, Tree> = Object.create(null);
  for (const [path, value] of Object.entries(row)) {
    const tokens = parsePath(path);
    if (!tokens || tokens.some((t) => typeof t === 'string' && UNSAFE_KEYS.has(t))) return null;
    let node: Record<string, Tree> | Tree[] = root;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      const last = i === tokens.length - 1;
      const nextIsIndex = typeof tokens[i + 1] === 'number';
      const container = node as Record<string | number, Tree>;
      if (last) container[t] = value;
      else {
        if (container[t] === undefined || container[t] === null || typeof container[t] !== 'object') {
          container[t] = nextIsIndex ? [] : Object.create(null);
        }
        node = container[t] as Record<string, Tree> | Tree[];
      }
    }
  }
  return JSON.parse(JSON.stringify(root));
}

// ───────────────────────────── model conversions ─────────────────────────────

export function tableToTree(t: Table): Tree {
  const nested = t.columns.some((c) => c.includes('.') || /\[\d+\]/.test(c));
  return t.rows.map((r) => {
    const flat: Record<string, Scalar> = {};
    t.columns.forEach((c, i) => (flat[c] = r[i] ?? ''));
    if (nested) {
      const u = unflatten(flat);
      if (u) return u;
    }
    const obj: Record<string, Tree> = {};
    for (const [k, v] of Object.entries(flat)) obj[k] = v;
    return obj;
  });
}

export function treeToTable(value: Tree): Table {
  let records: Tree[];
  if (Array.isArray(value)) records = value;
  else if (value && typeof value === 'object') {
    // An object whose values are all arrays of objects (e.g. {"users": [...]}) uses the single array.
    const vals = Object.values(value);
    records = vals.length === 1 && Array.isArray(vals[0]) ? (vals[0] as Tree[]) : [value];
  } else records = [value];
  const columns: string[] = [];
  const seen = new Set<string>();
  const flats = records.map((r) => {
    const f = flatten(r);
    for (const k of Object.keys(f)) {
      if (!seen.has(k)) {
        seen.add(k);
        columns.push(k);
      }
    }
    return f;
  });
  return { columns, rows: flats.map((f) => columns.map((c) => (c in f ? f[c]! : ''))) };
}

function dedupeHeaders(headers: string[]): string[] {
  const used = new Map<string, number>();
  return headers.map((h, i) => {
    let name = h.trim() || `column_${i + 1}`;
    const n = used.get(name) ?? 0;
    used.set(name, n + 1);
    if (n > 0) name = `${name}_${n + 1}`;
    return name;
  });
}

// ───────────────────────────── readers ─────────────────────────────

function parseJsonPreservingBigInts(text: string): Tree {
  try {
    return JSON.parse(text, function (this: unknown, _key: string, value: unknown, context?: { source?: string }) {
      if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)) {
        return context.source;
      }
      return value;
    } as (this: unknown, key: string, value: unknown) => unknown) as Tree;
  } catch (e) {
    throw new EngineError(`Invalid JSON: ${(e as Error).message}`, 'BAD_INPUT');
  }
}

function parseDelimited(text: string, delimiter: string): Table {
  const res = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: 'greedy', dynamicTyping: false });
  if (res.errors.length && !res.data.length) throw new EngineError(`Invalid ${delimiter === '\t' ? 'TSV' : 'CSV'}: ${res.errors[0]!.message}`, 'BAD_INPUT');
  const rows = res.data;
  if (rows.length > LIMITS.dataRows) throw new EngineError('Too many rows', 'TOO_LARGE');
  if (!rows.length) return { columns: [], rows: [] };
  const columns = dedupeHeaders(rows[0]!);
  return {
    columns,
    rows: rows.slice(1).map((r) => columns.map((_, i) => inferScalar(r[i] ?? '')))
  };
}

async function readXlsx(path: string): Promise<{ name: string; table: Table }[]> {
  const buf = await readFileLimited(path, 100 * 1024 * 1024);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch (e) {
    throw new EngineError(`Unreadable or corrupted XLSX: ${(e as Error).message}`, 'BAD_INPUT');
  }
  const sheets: { name: string; table: Table }[] = [];
  let cells = 0;
  wb.eachSheet((ws) => {
    const raw: Scalar[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals: Scalar[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        if (++cells > LIMITS.xlsxCells) throw new EngineError('Spreadsheet is too large', 'TOO_LARGE');
        vals[col - 1] = cellToScalar(cell);
      });
      raw.push(vals);
    });
    if (!raw.length) return;
    const width = Math.max(...raw.map((r) => r.length));
    const columns = dedupeHeaders(Array.from({ length: width }, (_, i) => scalarToText(raw[0]![i] ?? '')));
    sheets.push({ name: ws.name, table: { columns, rows: raw.slice(1).map((r) => columns.map((_, i) => r[i] ?? '')) } });
  });
  return sheets;
}

interface CellLike {
  value: unknown;
  text: string;
  numFmt?: string;
}

function cellToScalar(cell: CellLike): Scalar {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    // Number formats such as "00000" are how Excel stores zero-padded IDs. Keep the displayed text.
    if (cell.numFmt && /^0+$/.test(cell.numFmt)) return cell.text;
    return Number.isFinite(v) ? v : String(v);
  }
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().replace(/T00:00:00\.000Z$/, '');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('result' in o) return cellToScalar({ value: o.result, text: cell.text });
    if ('richText' in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join('');
    if ('text' in o) return String(o.text);
    if ('error' in o) return String(o.error);
  }
  return cell.text ?? '';
}

export async function readData(path: string): Promise<DataModel> {
  const ext = normaliseExt(extOf(path));
  if (ext === 'xlsx') {
    const sheets = await readXlsx(path);
    if (!sheets.length) return { kind: 'table', table: { columns: [], rows: [] } };
    return { kind: 'table', table: sheets[0]!.table, sheets };
  }
  const text = decodeText(await readFileLimited(path, LIMITS.textBytes));
  switch (ext) {
    case 'json':
      return { kind: 'tree', value: parseJsonPreservingBigInts(text) };
    case 'csv': {
      // Some "CSV" files exported in Europe use semicolons.
      const nl = text.indexOf('\n');
      const firstLine = text.slice(0, nl < 0 ? 2000 : nl);
      const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
      return { kind: 'table', table: parseDelimited(text, delimiter) };
    }
    case 'tsv':
      return { kind: 'table', table: parseDelimited(text, '\t') };
    case 'yaml':
      try {
        const docs = YAML.parseAllDocuments(text, { prettyErrors: true });
        const errors = docs.flatMap((d) => d.errors);
        if (errors.length) throw errors[0];
        const values = docs.map((d) => d.toJS({ maxAliasCount: 100 }) as Tree);
        return { kind: 'tree', value: values.length === 1 ? values[0]! : values };
      } catch (e) {
        throw new EngineError(`Invalid YAML: ${(e as Error).message}`, 'BAD_INPUT');
      }
    case 'toml':
      try {
        return { kind: 'tree', value: normaliseTomlValue(TOML.parse(text)) };
      } catch (e) {
        throw new EngineError(`Invalid TOML: ${(e as Error).message}`, 'BAD_INPUT');
      }
    default:
      throw new EngineError(`Unsupported data format ${ext}`, 'BAD_INPUT');
  }
}

function normaliseTomlValue(v: unknown): Tree {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && v && 'toISOString' in v && typeof (v as Date).toISOString === 'function') return (v as Date).toISOString();
  if (Array.isArray(v)) return v.map(normaliseTomlValue);
  if (typeof v === 'object') {
    const o: Record<string, Tree> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) o[k] = normaliseTomlValue(val);
    return o;
  }
  return v as Scalar;
}

// ───────────────────────────── writers ─────────────────────────────

function stripNulls(v: Tree, onDrop: () => void): Tree | undefined {
  if (v === null) {
    onDrop();
    return undefined;
  }
  if (Array.isArray(v)) return v.map((x) => stripNulls(x, onDrop)).filter((x) => x !== undefined) as Tree[];
  if (typeof v === 'object') {
    const o: Record<string, Tree> = {};
    for (const [k, val] of Object.entries(v)) {
      const s = stripNulls(val, onDrop);
      if (s !== undefined) o[k] = s;
    }
    return o;
  }
  return v;
}

function toDelimited(t: Table, delimiter: string): string {
  const data = [t.columns.map(escapeFormula), ...t.rows.map((r) => r.map((c) => (typeof c === 'string' ? escapeFormula(c) : scalarToText(c))))];
  return Papa.unparse(data, { delimiter, newline: '\r\n', quotes: false, escapeFormulae: false });
}

async function toXlsx(sheets: { name: string; table: Table }[]): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Orbit';
  const usedNames = new Set<string>();
  for (const { name, table } of sheets) {
    let sheetName = name.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sheet1';
    while (usedNames.has(sheetName.toLowerCase())) sheetName = `${sheetName.slice(0, 28)}_${usedNames.size}`;
    usedNames.add(sheetName.toLowerCase());
    const ws = wb.addWorksheet(sheetName);
    if (table.columns.length) {
      const header = ws.addRow(table.columns.map(escapeFormula));
      header.font = { bold: true };
      ws.views = [{ state: 'frozen', ySplit: 1 }];
    }
    for (const r of table.rows) {
      const row = ws.addRow(r.map((c) => (typeof c === 'string' ? escapeFormula(c) : c === null ? '' : c)));
      // Strings stay text cells. Mark long digit strings explicitly so Excel never shows them in scientific notation.
      row.eachCell((cell) => {
        if (typeof cell.value === 'string' && /^\d{12,}$/.test(cell.value)) cell.numFmt = '@';
      });
    }
    table.columns.forEach((c, i) => {
      const width = Math.min(60, Math.max(c.length, ...table.rows.slice(0, 200).map((r) => scalarToText(r[i]).length)) + 2);
      ws.getColumn(i + 1).width = width;
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function writeData(model: DataModel, format: string, outPath: string, r: PureReporter): Promise<void> {
  const f = normaliseExt(format);
  const tree = (): Tree => {
    if (model.kind === 'tree') return model.value;
    if (model.sheets && model.sheets.length > 1) {
      const o: Record<string, Tree> = {};
      for (const s of model.sheets) o[s.name] = tableToTree(s.table);
      return o;
    }
    return tableToTree(model.table);
  };
  const table = (): Table => {
    if (model.kind === 'table') {
      if (model.sheets && model.sheets.length > 1) r.warn(`Only the first sheet ("${model.sheets[0]!.name}") was converted.`);
      return model.table;
    }
    return treeToTable(model.value);
  };
  let out: string | Buffer;
  switch (f) {
    case 'json':
      out = JSON.stringify(tree(), null, 2) + '\n';
      break;
    case 'yaml':
      out = YAML.stringify(tree(), { lineWidth: 0, aliasDuplicateObjects: false });
      break;
    case 'toml': {
      let t = tree();
      if (t === null || typeof t !== 'object' || Array.isArray(t)) t = { items: Array.isArray(t) ? t : [t] };
      let dropped = 0;
      t = stripNulls(t, () => dropped++) ?? {};
      if (dropped) r.warn(`${dropped} null value(s) were omitted (TOML has no null).`);
      try {
        out = TOML.stringify(t as Record<string, unknown>) + '\n';
      } catch (e) {
        throw new EngineError(`This data cannot be represented as TOML: ${(e as Error).message}`, 'UNSUPPORTED');
      }
      break;
    }
    case 'csv':
      out = '﻿' + toDelimited(table(), ',');
      break;
    case 'tsv':
      out = toDelimited(table(), '\t');
      break;
    case 'xlsx':
      out = await toXlsx(model.kind === 'table' && model.sheets?.length ? model.sheets : [{ name: 'Sheet1', table: table() }]);
      break;
    default:
      throw new EngineError(`Unsupported data format ${format}`, 'BAD_OPTION');
  }
  await fs.writeFile(outPath, out);
}

export async function convertDataFile(input: string, format: string, outPath: string, r: PureReporter): Promise<void> {
  const model = await readData(input);
  r.progress(0.5);
  await writeData(model, format, outPath, r);
  r.progress(1);
}
