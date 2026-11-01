<script lang="ts">
  import { untrack } from 'svelte'
  import type { ColumnInfo } from '../../../shared/api'
  import { emptyColumn, FK_ACTIONS, type ColumnDef, type IndexDef, type SchemaDraft, type SchemaPlan } from '../../../shared/schema'
  import { app, type Tab } from '../lib/state.svelte'

  let { tab, table }: { tab: Tab; table: string | null } = $props()

  const TYPES = ['INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC', 'BOOLEAN', 'DATE', 'DATETIME', 'VARCHAR(255)']
  const COLLATIONS = ['BINARY', 'NOCASE', 'RTRIM']

  let original = $state<SchemaDraft | null>(null)
  let draft = $state<SchemaDraft | null>(null)
  let plan = $state<SchemaPlan | null>(null)
  /** Column whose foreign key editor is expanded. */
  let fkOpen = $state<ColumnDef | null>(null)
  /** Columns of tables referenced by foreign keys, for the column picker. */
  let refColumns = $state<Record<string, ColumnInfo[]>>({})

  let dirty = $derived(JSON.stringify(draft) !== JSON.stringify(original))
  let tableNames = $derived(tab.objects.filter((o) => o.type === 'table').map((o) => o.name))
  let singleIntegerPk = $derived.by(() => {
    if (!draft || draft.table.withoutRowid || draft.table.primaryKey.length !== 1) return false
    const c = draft.table.columns.find((x) => x.name === draft!.table.primaryKey[0])
    return c?.type.trim().toUpperCase() === 'INTEGER'
  })

  function newDraft(): SchemaDraft {
    return {
      table: {
        originalName: null,
        name: '',
        columns: [{ ...emptyColumn('id'), type: 'INTEGER' }],
        primaryKey: ['id'],
        autoincrement: false,
        constraints: [],
        withoutRowid: false,
        strict: false
      },
      indexes: []
    }
  }

  async function load() {
    const d = table ? await window.api.db(tab.tabId, 'getSchema', { table }) : newDraft()
    original = d
    draft = structuredClone(d)
    for (const c of d.table.columns) if (c.references) void loadRefColumns(c.references.table)
  }

  // Load on open, and again after undo/redo or other changes unless there are unsaved edits here.
  $effect(() => {
    void tab.version
    untrack(() => {
      if (!draft || !dirty) void app.run(load)
    })
  })

  async function loadRefColumns(name: string) {
    if (!name || refColumns[name] || !tableNames.includes(name)) return
    const info = await window.api.db(tab.tabId, 'tableInfo', { table: name })
    refColumns[name] = info.columns
  }

  // --- Column edits that must keep names elsewhere in sync -------------------------

  function renameColumn(c: ColumnDef, name: string) {
    const old = c.name
    c.name = name
    const t = draft!.table
    t.primaryKey = t.primaryKey.map((k) => (k === old ? name : k))
    for (const ix of draft!.indexes) for (const ic of ix.columns) if (ic.name === old) ic.name = name
  }

  function removeColumn(i: number) {
    const [c] = draft!.table.columns.splice(i, 1)
    const t = draft!.table
    t.primaryKey = t.primaryKey.filter((k) => k !== c.name)
    for (const ix of draft!.indexes) ix.columns = ix.columns.filter((ic) => ic.name !== c.name)
  }

  function moveColumn(i: number, by: number) {
    const cols = draft!.table.columns
    const j = i + by
    if (j < 0 || j >= cols.length) return
    ;[cols[i], cols[j]] = [cols[j], cols[i]]
  }

  function addColumn() {
    const cols = draft!.table.columns
    let n = cols.length + 1
    while (cols.some((c) => c.name === `column${n}`)) n++
    cols.push(emptyColumn(`column${n}`))
  }

  function togglePk(c: ColumnDef) {
    const t = draft!.table
    t.primaryKey = t.primaryKey.includes(c.name) ? t.primaryKey.filter((k) => k !== c.name) : [...t.primaryKey, c.name]
    if (!singleIntegerPk) t.autoincrement = false
  }

  function toggleFk(c: ColumnDef) {
    if (!c.references) {
      c.references = { table: tableNames[0] ?? '', column: null, onDelete: 'NO ACTION', onUpdate: 'NO ACTION' }
      void loadRefColumns(c.references.table)
    }
    fkOpen = fkOpen === c ? null : c
  }

  /** Text inputs map an empty field to "no value". */
  const orNull = (s: string) => (s.trim() === '' ? null : s)

  // --- Indexes ------------------------------------------------------------------------

  function addIndex() {
    const base = `${draft!.table.name || 'table'}_idx`
    let n = 1
    while (draft!.indexes.some((ix) => ix.name === `${base}${n}`)) n++
    draft!.indexes.push({
      originalName: null,
      name: `${base}${n}`,
      unique: false,
      columns: draft!.table.columns[0] ? [{ name: draft!.table.columns[0].name, desc: false }] : [],
      where: null,
      sql: null
    })
  }

  function addIndexColumn(ix: IndexDef, name: string) {
    if (name && !ix.columns.some((c) => c.name === name)) ix.columns.push({ name, desc: false })
  }

  // --- Review & apply ---------------------------------------------------------------

  async function review() {
    plan = (await app.run(() => window.api.db(tab.tabId, 'planSchema', { draft: $state.snapshot(draft!) }), true)) ?? null
  }

  async function applyChanges() {
    const d = $state.snapshot(draft!)
    plan = null
    const ok = await app.mutate(
      (id) => window.api.db(id, 'applySchema', { draft: d }),
      (t) => {
        t.creating = false
        t.selected = d.table.name
      }
    )
    // Reload to show the schema as SQLite now has it (the version effect skips dirty drafts).
    if (ok) await app.run(load)
  }

  async function dropTable() {
    if (!table || !confirm(`Drop table "${table}" and all its data? You can undo this until you close the file.`)) return
    await app.mutate(
      (id) => window.api.db(id, 'dropTable', { table: table! }),
      (t) => (t.selected = null)
    )
  }
</script>

{#if draft}
  {@const t = draft.table}
  <div class="editor">
    <section class="options">
      <label class="name">
        Table name
        <input bind:value={t.name} placeholder="new_table" aria-label="Table name" />
      </label>
      <label title="Store rows by primary key instead of rowid">
        <input type="checkbox" bind:checked={t.withoutRowid} /> WITHOUT ROWID
      </label>
      <label title="Enforce column types">
        <input type="checkbox" bind:checked={t.strict} /> STRICT
      </label>
      <label title="Never reuse rowids (single INTEGER primary key only)">
        <input type="checkbox" bind:checked={t.autoincrement} disabled={!singleIntegerPk} /> AUTOINCREMENT
      </label>
      {#if table}
        <button class="danger" onclick={dropTable}>Drop table…</button>
      {/if}
    </section>

    <section>
      <h2>Columns</h2>
      <table class="grid">
        <thead>
          <tr>
            <th></th>
            <th>Name</th>
            <th>Type</th>
            <th title="Primary key">PK</th>
            <th title="Not null">NN</th>
            <th title="Unique">UQ</th>
            <th>Default</th>
            <th>Check</th>
            <th>Collate</th>
            <th>Foreign key</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {#each t.columns as c, i (c)}
            <tr class:new={c.originalName === null}>
              <td class="move">
                <button onclick={() => moveColumn(i, -1)} disabled={i === 0} aria-label="Move {c.name} up">↑</button>
                <button onclick={() => moveColumn(i, 1)} disabled={i === t.columns.length - 1} aria-label="Move {c.name} down">↓</button>
              </td>
              <td>
                <input
                  value={c.name}
                  oninput={(e) => renameColumn(c, e.currentTarget.value)}
                  aria-label="Column name"
                  title={c.originalName && c.originalName !== c.name ? `Renamed from ${c.originalName}` : undefined}
                />
              </td>
              <td><input bind:value={c.type} list="sql-types" class="type" aria-label="{c.name} type" /></td>
              <td class="check">
                <input
                  type="checkbox"
                  checked={t.primaryKey.includes(c.name)}
                  onchange={() => togglePk(c)}
                  disabled={!!c.generated}
                  aria-label="{c.name} primary key"
                />
                {#if t.primaryKey.length > 1 && t.primaryKey.includes(c.name)}
                  <sup>{t.primaryKey.indexOf(c.name) + 1}</sup>
                {/if}
              </td>
              <td class="check"><input type="checkbox" bind:checked={c.notNull} aria-label="{c.name} not null" /></td>
              <td class="check"><input type="checkbox" bind:checked={c.unique} aria-label="{c.name} unique" /></td>
              <td>
                {#if c.generated}
                  <span class="generated" title="Generated column">= {c.generated.expr} ({c.generated.stored ? 'stored' : 'virtual'})</span>
                {:else}
                  <input
                    value={c.defaultValue ?? ''}
                    oninput={(e) => (c.defaultValue = orNull(e.currentTarget.value))}
                    placeholder="none"
                    title="SQL value, e.g. 0, 'text' or (datetime('now'))"
                    aria-label="{c.name} default"
                  />
                {/if}
              </td>
              <td>
                <input
                  value={c.check ?? ''}
                  oninput={(e) => (c.check = orNull(e.currentTarget.value))}
                  placeholder="none"
                  aria-label="{c.name} check"
                />
              </td>
              <td>
                <select
                  value={c.collate ?? ''}
                  onchange={(e) => (c.collate = orNull(e.currentTarget.value))}
                  aria-label="{c.name} collation"
                >
                  <option value="">default</option>
                  {#each COLLATIONS as coll (coll)}<option value={coll}>{coll}</option>{/each}
                  {#if c.collate && !COLLATIONS.includes(c.collate.toUpperCase())}<option value={c.collate}>{c.collate}</option>{/if}
                </select>
              </td>
              <td>
                <button class="fk" onclick={() => toggleFk(c)} aria-expanded={fkOpen === c}>
                  {c.references ? `→ ${c.references.table}${c.references.column ? '.' + c.references.column : ''}` : 'none'}
                </button>
              </td>
              <td><button class="remove" onclick={() => removeColumn(i)} aria-label="Remove column {c.name}">×</button></td>
            </tr>
            {#if fkOpen === c && c.references}
              {@const ref = c.references}
              <tr class="fk-row">
                <td></td>
                <td colspan="10">
                  <label>
                    References
                    <select bind:value={ref.table} onchange={() => { ref.column = null; void loadRefColumns(ref.table) }} aria-label="Referenced table">
                      {#each tableNames as n (n)}<option value={n}>{n}</option>{/each}
                      {#if !tableNames.includes(ref.table)}<option value={ref.table}>{ref.table}</option>{/if}
                    </select>
                  </label>
                  <label>
                    column
                    <select
                      value={ref.column ?? ''}
                      onchange={(e) => (ref.column = orNull(e.currentTarget.value))}
                      aria-label="Referenced column"
                    >
                      <option value="">(primary key)</option>
                      {#each refColumns[ref.table] ?? [] as rc (rc.name)}<option value={rc.name}>{rc.name}</option>{/each}
                      {#if ref.column && !(refColumns[ref.table] ?? []).some((rc) => rc.name === ref.column)}
                        <option value={ref.column}>{ref.column}</option>
                      {/if}
                    </select>
                  </label>
                  <label>
                    on delete
                    <select bind:value={ref.onDelete} aria-label="On delete">
                      {#each FK_ACTIONS as a (a)}<option value={a}>{a}</option>{/each}
                    </select>
                  </label>
                  <label>
                    on update
                    <select bind:value={ref.onUpdate} aria-label="On update">
                      {#each FK_ACTIONS as a (a)}<option value={a}>{a}</option>{/each}
                    </select>
                  </label>
                  <button onclick={() => { c.references = null; fkOpen = null }}>Remove foreign key</button>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
      <button onclick={addColumn}>+ Column</button>
      <datalist id="sql-types">
        {#each TYPES as ty (ty)}<option value={ty}></option>{/each}
      </datalist>
    </section>

    <section>
      <h2>Table constraints</h2>
      {#each t.constraints as _s, i (i)}
        <div class="line">
          <input class="sql" bind:value={t.constraints[i]} aria-label="Constraint {i + 1}" />
          <button class="remove" onclick={() => t.constraints.splice(i, 1)} aria-label="Remove constraint">×</button>
        </div>
      {/each}
      <button onclick={() => t.constraints.push('CHECK ()')}>+ Constraint</button>
    </section>

    <section>
      <h2>Indexes</h2>
      {#each draft.indexes as ix, i (ix)}
        <div class="index">
          {#if ix.sql !== null}
            <code title="This index uses expressions or collations and can only be kept or dropped">{ix.sql}</code>
          {:else}
            <input bind:value={ix.name} aria-label="Index name" />
            <label><input type="checkbox" bind:checked={ix.unique} /> UNIQUE</label>
            <span class="chips">
              {#each ix.columns as ic, ci (ic.name)}
                <span class="chip">
                  {ic.name}
                  <button onclick={() => (ic.desc = !ic.desc)} title="Toggle sort order">{ic.desc ? 'DESC' : 'ASC'}</button>
                  <button class="remove" onclick={() => ix.columns.splice(ci, 1)} aria-label="Remove {ic.name} from index">×</button>
                </span>
              {/each}
              <select
                value=""
                onchange={(e) => {
                  addIndexColumn(ix, e.currentTarget.value)
                  e.currentTarget.value = ''
                }}
                aria-label="Add column to index"
              >
                <option value="">+ column</option>
                {#each t.columns.filter((c) => !ix.columns.some((x) => x.name === c.name)) as c (c)}
                  <option value={c.name}>{c.name}</option>
                {/each}
              </select>
            </span>
            <input
              class="where"
              value={ix.where ?? ''}
              oninput={(e) => (ix.where = orNull(e.currentTarget.value))}
              placeholder="WHERE (optional)"
              aria-label="Index condition"
            />
          {/if}
          <button class="remove" onclick={() => draft!.indexes.splice(i, 1)} aria-label="Remove index {ix.name}">×</button>
        </div>
      {/each}
      <button onclick={addIndex}>+ Index</button>
    </section>
  </div>

  <footer class="actions">
    <button onclick={() => (draft = structuredClone($state.snapshot(original)))} disabled={!dirty}>Revert</button>
    <button class="primary" onclick={review} disabled={!dirty && table !== null}>
      {table ? 'Review changes…' : 'Review & create…'}
    </button>
  </footer>

  {#if plan}
    <div class="backdrop">
      <div class="dialog" role="dialog" aria-modal="true" aria-label="Review schema changes">
        <h2>{plan.statements.length === 0 ? 'No changes' : 'SQL to run'}</h2>
        {#if plan.rebuild}
          <p class="note">
            SQLite can't make this change in place, so the table will be rebuilt: its rows are copied into a new
            table, then indexes and triggers are recreated. The whole change runs in one transaction.
          </p>
        {/if}
        <pre>{plan.statements.join(';\n\n')}{plan.statements.length > 0 ? ';' : ''}</pre>
        <div class="buttons">
          <button onclick={() => (plan = null)}>Cancel</button>
          <button class="primary" onclick={applyChanges} disabled={plan.statements.length === 0}>Apply</button>
        </div>
      </div>
    </div>
  {/if}
{/if}

<style>
  .editor {
    flex: 1;
    overflow: auto;
    padding: 0 12px 12px;
  }
  section {
    margin-bottom: 18px;
  }
  h2 {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--fg-muted);
    margin: 0 0 6px;
  }
  input,
  select {
    font: inherit;
    color: inherit;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 3px 6px;
  }
  input[type='checkbox'] {
    padding: 0;
  }
  .options {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
  }
  .options .name {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .danger {
    margin-left: auto;
    color: var(--danger);
  }
  .grid {
    border-collapse: collapse;
    margin-bottom: 8px;
  }
  .grid th {
    text-align: left;
    font-weight: 600;
    font-size: 12px;
    padding: 2px 4px;
    color: var(--fg-muted);
  }
  .grid td {
    padding: 2px 4px;
    vertical-align: middle;
  }
  .grid input:not([type='checkbox']) {
    width: 130px;
  }
  .grid input.type {
    width: 140px;
  }
  .grid tr.new input:not([type='checkbox']) {
    border-color: var(--accent);
  }
  .check {
    text-align: center;
  }
  .move button,
  .remove {
    border: none;
    background: none;
    padding: 0 4px;
    color: var(--fg-muted);
  }
  .fk {
    min-width: 90px;
    text-align: left;
    padding: 2px 8px;
  }
  .fk-row td {
    padding: 4px 4px 10px;
  }
  .fk-row label {
    margin-right: 12px;
  }
  .generated {
    font-family: var(--mono);
    font-size: 12px;
    color: var(--fg-muted);
  }
  sup {
    color: var(--accent);
  }
  .line,
  .index {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  .sql,
  .where {
    font-family: var(--mono);
    font-size: 12px;
  }
  .sql {
    width: 480px;
  }
  .where {
    width: 220px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 1px 2px 1px 8px;
    background: var(--bg-alt);
    border: 1px solid var(--border);
    border-radius: 12px;
  }
  .chip button {
    border: none;
    background: none;
    padding: 0 4px;
    font-size: 10px;
    color: var(--fg-muted);
  }
  code {
    font-family: var(--mono);
    font-size: 12px;
    color: var(--fg-muted);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 8px 12px;
    border-top: 1px solid var(--border);
    background: var(--bg-alt);
  }
  .primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  .primary:hover {
    background: var(--accent);
    filter: brightness(1.1);
  }
  button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgb(0 0 0 / 0.35);
  }
  .dialog {
    width: min(760px, calc(100vw - 32px));
    max-height: calc(100vh - 64px);
    display: flex;
    flex-direction: column;
    padding: 16px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 12px 40px rgb(0 0 0 / 0.3);
  }
  .note {
    margin: 0 0 10px;
    color: var(--fg-muted);
  }
  .dialog pre {
    flex: 1;
    overflow: auto;
    margin: 0 0 12px;
    padding: 12px;
    font-family: var(--mono);
    font-size: 12px;
    background: var(--bg-alt);
    border: 1px solid var(--border);
    border-radius: 4px;
    white-space: pre-wrap;
  }
  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
