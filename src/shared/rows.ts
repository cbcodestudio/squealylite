import type { CellValue, EditValue, RowKey, TableInfo } from './api'

/** Primary key columns' indexes in TableInfo.columns, in PK order. */
export function pkIndexes(info: TableInfo): number[] {
  return info.columns
    .map((c, i) => ({ pk: c.pk, i }))
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.i)
}

/** Whether rows of this table can be edited from the grid. */
export function isEditable(info: TableInfo): boolean {
  return info.kind === 'table' && (info.rowidAlias !== null || pkIndexes(info).length > 0)
}

function asKeyValue(v: CellValue): EditValue | undefined {
  // BLOB keys only carry a preview, so they can't identify a row.
  return typeof v === 'object' && v !== null && v.$t === 'blob' ? undefined : v
}

/** Build the key for a grid row (rowid first if present, then columns). Null if the row can't be identified. */
export function rowKey(info: TableInfo, row: CellValue[]): RowKey | null {
  if (info.rowidAlias) return { rowid: row[0] as EditValue }
  const idx = pkIndexes(info)
  if (idx.length === 0) return null
  const pk = idx.map((i) => asKeyValue(row[i]))
  return pk.some((v) => v === undefined) ? null : { pk: pk as EditValue[] }
}
