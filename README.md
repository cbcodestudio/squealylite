<p align="center"><img src="assets/squealy.png" alt="Squealy, the Squealy Lite mascot" width="180"></p>

# Squealy Lite

**[Download](https://squealylite.cbcodestudio.com/)** for macOS, Windows and Linux.

A lightweight desktop app (macOS, Linux, Windows) for viewing and editing SQLite databases. Files are loaded fully into memory; nothing is written until you save.

- Browse tables, views, indexes and triggers; virtualized grid with sort, filter and search
- Edit cells, insert and delete rows, with undo/redo (survives saving)
- Schema editor: columns, types, keys, constraints, foreign keys, indexes, with an SQL preview before applying
- SQL console with autocomplete; each run is one undo step
- Live reload: when another program changes an open file, it reloads (one undo step) and the changed cells briefly highlight; unsaved edits are never replaced without asking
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

Builds a dmg on macOS, AppImage and deb on Linux, and an NSIS installer plus a portable zip on Windows. Each platform must be built on that OS (or in CI). File names carry no version (`Squealy-Lite-<os>-<arch>.<ext>`) so the landing page can link to `releases/latest/download/<name>`.

- **Signing**: builds are not signed with a certificate. macOS builds are ad-hoc signed, so the first launch needs *Open Anyway* in System Settings → Privacy & Security; Windows SmartScreen will warn.
- **Icon**: `build/icon.png` (1024×1024) is generated from the mascot in `assets/squealy.png`.

## Releasing

Push a version tag; the [Release workflow](.github/workflows/release.yml) runs the tests, builds on Linux, macOS (Apple silicon and Intel) and Windows, sets the app version from the tag, and publishes the installers as a GitHub release:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

Running the workflow by hand from the Actions tab builds the installers as workflow artifacts without publishing a release.

## Landing page

The site in [`site/`](site/) is served at https://squealylite.cbcodestudio.com and deployed to GitHub Pages by the [Pages workflow](.github/workflows/pages.yml) whenever it changes on `master`. The custom domain is set in the repository's Pages settings (a `CNAME` file is ignored when Pages deploys from Actions); DNS has a CNAME record pointing `squealylite.cbcodestudio.com` at `chrisbeaver.github.io`. For search engines it has a sitemap (`sitemap.xml`, listed in `robots.txt`), schema.org `SoftwareApplication` data, and a social preview card (`img/social-card.png`, 1200×630). The site is served from the domain's root, so links use root-relative or plain relative paths; `404.html` sends old `/sqlite-editor/…` links to the right page. Its download buttons always point at the latest release. The screenshots in `site/img/` are taken from the real app with Playwright.

## How it works

Each open database lives in its own worker thread (better-sqlite3) as an in-memory copy, so long queries never block the window. Saving uses SQLite's backup API, which writes transactionally and respects other connections. Open files are watched (folder change events, backed by one-second polling for network shares and WSL's `/mnt` drives, plus the `-wal` file, where WAL-mode commits land). When the file changes and there are no unsaved edits, it is reloaded as one undoable step; back-to-back reloads fold into one step, so a busy writer can't push your edits out of the undo history. With unsaved edits, a banner offers to reload or keep them, and saving warns before overwriting the other program's changes. The app's own saves are not treated as outside changes.

Schema changes use `ALTER TABLE` where SQLite supports it and otherwise the [12-step table rebuild](https://sqlite.org/lang_altertable.html#otheralter), in one transaction.
