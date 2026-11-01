const KEYWORDS = new Set(
  `ABORT ACTION ADD AFTER ALL ALTER ALWAYS AND AS ASC AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CHECK
  COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS DEFAULT DEFERRABLE DEFERRED DELETE DESC DISTINCT DROP EACH
  ELSE END ESCAPE EXCEPT EXISTS FAIL FOR FOREIGN FROM GENERATED GLOB GROUP HAVING IF IGNORE IMMEDIATE IN INDEX
  INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS JOIN KEY LEFT LIKE LIMIT MATCH NO NOT NULL OF OFFSET ON OR ORDER
  OUTER PRAGMA PRIMARY RECURSIVE REFERENCES RENAME REPLACE RESTRICT ROLLBACK ROW ROWID SELECT SET STORED STRICT TABLE
  TEMP TEMPORARY THEN TO TRIGGER UNION UNIQUE UPDATE USING VALUES VIEW VIRTUAL WHEN WHERE WITH WITHOUT`.split(/\s+/)
)
const TYPES = new Set(
  'INTEGER INT TEXT REAL BLOB NUMERIC VARCHAR CHAR BOOLEAN DATE DATETIME DOUBLE FLOAT DECIMAL'.split(' ')
)

const TOKEN =
  /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^']|'')*'?)|("(?:[^"]|"")*"?|`(?:[^`]|``)*`?|\[[^\]]*\]?)|(\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b)|([A-Za-z_][\w$]*)/gi

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

/** HTML for SQL with keywords, types, strings, numbers and comments wrapped in spans. All text is escaped. */
export function highlightSql(sql: string): string {
  let out = ''
  let last = 0
  for (const m of sql.matchAll(TOKEN)) {
    const [text, comment, str, , num, word] = m
    out += escape(sql.slice(last, m.index))
    const upper = word?.toUpperCase()
    const cls = comment
      ? 'c'
      : str
        ? 's'
        : num
          ? 'n'
          : upper && KEYWORDS.has(upper)
            ? 'k'
            : upper && TYPES.has(upper)
              ? 't'
              : null
    out += cls ? `<span class="sql-${cls}">${escape(text)}</span>` : escape(text)
    last = m.index + text.length
  }
  return out + escape(sql.slice(last))
}
