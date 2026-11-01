/** Quote an identifier for safe interpolation into SQL. */
export function quoteIdent(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"'
}
