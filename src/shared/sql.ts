/** Quote an identifier for safe interpolation into SQL. */
export function quoteIdent(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"'
}

/** Text shown for a cell in the grid. */
export function displayValue(v: import('./api').CellValue): string {
  if (v === null) return 'NULL'
  if (typeof v === 'number' || typeof v === 'string') return String(v)
  if (v.$t === 'int') return v.v
  return `<blob ${v.size} bytes>`
}

export type Affinity = 'INTEGER' | 'TEXT' | 'BLOB' | 'REAL' | 'NUMERIC'

/** Column affinity from a declared type, per https://sqlite.org/datatype3.html#determination_of_column_affinity */
export function affinity(declaredType: string): Affinity {
  const t = declaredType.toUpperCase()
  if (t.includes('INT')) return 'INTEGER'
  if (t.includes('CHAR') || t.includes('CLOB') || t.includes('TEXT')) return 'TEXT'
  if (t === '' || t.includes('BLOB')) return 'BLOB'
  if (t.includes('REAL') || t.includes('FLOA') || t.includes('DOUB')) return 'REAL'
  return 'NUMERIC'
}

const INT_RE = /^[+-]?\d+$/
const REAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

/**
 * Convert text typed into a cell into the value to store. TEXT columns keep
 * strings; elsewhere numeric-looking input is stored as a number so columns
 * without a declared type don't silently turn numbers into text.
 */
export function parseInput(text: string, declaredType: string): import('./api').EditValue {
  if (affinity(declaredType) === 'TEXT') return text
  const s = text.trim()
  if (INT_RE.test(s)) {
    const n = BigInt(s)
    if (n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(n)
    if (n >= -(2n ** 63n) && n < 2n ** 63n) return { $t: 'int', v: n.toString() }
    return text
  }
  if (REAL_RE.test(s) && Number.isFinite(Number(s))) return Number(s)
  return text
}

/** Text shown in the editor for an existing value. */
export function editText(v: import('./api').CellValue): string {
  if (v === null) return ''
  if (typeof v === 'object') return v.$t === 'int' ? v.v : ''
  return String(v)
}
