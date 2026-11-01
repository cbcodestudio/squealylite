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
