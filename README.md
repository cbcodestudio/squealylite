# SQLite Editor

A lightweight desktop app (macOS, Linux, Windows) for viewing and editing SQLite databases. Files are loaded fully into memory; nothing is written until you save.

- Browse tables, views, indexes and triggers; virtualized grid with sort, filter and search
- Edit cells, insert and delete rows, with undo/redo (survives saving)
- Schema editor: columns, types, keys, constraints, foreign keys, indexes, with an SQL preview before applying
- SQL console with autocomplete; each run is one undo step
- CSV import; CSV/JSON export of tables and queries, SQL (INSERT) export of tables; export the whole database as an SQL script

## Development

```sh
npm install
npm run dev          # run with hot reload
npm test             # unit tests (Vitest)
npm run test:e2e     # build, then end-to-end tests (Playwright driving Electron)
npm run typecheck
```

If Electron starts as plain Node from a VS Code terminal, `ELECTRON_RUN_AS_NODE` is set in your environment; the dev scripts and tests clear it, but run other Electron commands with `env -u ELECTRON_RUN_AS_NODE`.

## Packaging

```sh
npm run dist         # installers for the current OS into dist/
```

Builds a dmg on macOS, AppImage and deb on Linux, and an NSIS installer on Windows. Each platform must be built on that OS (or in CI). Before releasing:

- **deb** needs a `homepage` in `package.json`.
- **Icons**: add `build/icon.png` (1024×1024); the default Electron icon is used otherwise.
- **Signing**: builds are unsigned. macOS will require right-click → Open the first time, and Windows SmartScreen will warn.

## How it works

Each open database lives in its own worker thread (better-sqlite3) as an in-memory copy, so long queries never block the window. Saving uses SQLite's backup API, which writes transactionally and respects other connections. Schema changes use `ALTER TABLE` where SQLite supports it and otherwise the [12-step table rebuild](https://sqlite.org/lang_altertable.html#otheralter), in one transaction.
