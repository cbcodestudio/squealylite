import Database from 'better-sqlite3'

/**
 * Load a database file fully into memory.
 *
 * The file is opened read-only through SQLite rather than read from disk directly,
 * so pages still sitting in a -wal file are included in the snapshot.
 */
export function loadIntoMemory(path: string): Database.Database {
  const disk = new Database(path, { readonly: true, fileMustExist: true })
  let buf: Buffer
  try {
    // Reading the schema first surfaces "file is not a database"; serialize()
    // alone misreports that as "out of memory".
    disk.pragma('schema_version')
    buf = disk.serialize()
  } finally {
    disk.close()
  }

  // Header bytes 18/19 are the file format write/read versions; 2 means WAL,
  // which an in-memory database cannot use. 1 is the rollback journal format.
  if (buf.length >= 20 && (buf[18] === 2 || buf[19] === 2)) {
    buf[18] = 1
    buf[19] = 1
  }
  return openImage(buf)
}

/** Open a serialized database image as an in-memory database. */
export function openImage(buf: Buffer): Database.Database {
  // An empty database serializes to zero bytes, which can't be deserialized.
  return configure(new Database(buf.length === 0 ? ':memory:' : buf))
}

function configure(db: Database.Database): Database.Database {
  db.pragma('foreign_keys = ON')
  return db
}

/**
 * Write the in-memory database to `path` using the SQLite backup API.
 * The copy happens inside a transaction on the destination, so it respects
 * the destination's journal mode and locks and is crash-safe.
 */
export async function saveToFile(db: Database.Database, path: string): Promise<void> {
  await db.backup(path)
}
