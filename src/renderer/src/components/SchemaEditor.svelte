<script lang="ts">
  import { untrack } from 'svelte'
  import type { ColumnInfo } from '../../../shared/api'
  import { emptyColumn, FK_ACTIONS, type ColumnDef, type IndexDef, type SchemaDraft, type SchemaPlan } from '../../../shared/schema'
  import { highlightSql } from '../lib/highlight'
  import { app, type Tab } from '../lib/state.svelte'
  import Icon from './Icon.svelte'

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
        t.mode = 'object'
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
    <section class="card options">
      <label class="field name">
        <span class="field-label">Table name</span>
        <input bind:value={t.name} placeholder="new_table" aria-label="Table name" />
      </label>
      <div class="flags">
        <label class="check" title="Store rows by primary key instead of rowid">
          <input type="checkbox" bind:checked={t.withoutRowid} /> WITHOUT ROWID
        </label>
        <label class="check" title="Enforce column types">
          <input type="checkbox" bind:checked={t.strict} /> STRICT
        </label>
        <label class="check" title="Never reuse rowids (single INTEGER primary key only)">
          <input type="checkbox" bind:checked={t.autoincrement} disabled={!singleIntegerPk} /> AUTOINCREMENT
        </label>
      </div>
      {#if table}
        <button class="btn danger sm drop" onclick={dropTable}><Icon name="trash" size={14} /> Drop table…</button>
      {/if}
    </section>

    <section class="card">
      <header class="card-header">
        <h2>Columns</h2>
        <span class="count">{t.columns.length}</span>
        <button class="btn sm" onclick={addColumn}><Icon name="plus" size={14} /> Add column</button>
      </header>
      <div class="table-scroll">
        <table class="grid">
          <thead>
            <tr>
              <th class="move-col"></th>
              <th>Name</th>
              <th>Type</th>
              <th class="flag" title="Primary key">PK</th>
              <th class="flag" title="Not null">NN</th>
              <th class="flag" title="Unique">UQ</th>
              <th>Default</th>
              <th>Check</th>
              <th>Collate</th>
              <th>Foreign key</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {#each t.columns as c, i (c)}
              <tr class:new={c.originalName === null} class:renamed={c.originalName !== null && c.originalName !== c.name}>
                <td class="move">
                  <button class="btn ghost icon sm" onclick={() => moveColumn(i, -1)} disabled={i === 0} aria-label="Move {c.name} up">
                    <Icon name="chevron-up" size={14} />
                  </button>
                  <button
                    class="btn ghost icon sm"
                    onclick={() => moveColumn(i, 1)}
                    disabled={i === t.columns.length - 1}
                    aria-label="Move {c.name} down"
                  >
                    <Icon name="chevron-down" size={14} />
                  </button>
                </td>
                <td>
                  <input
                    class="col-name"
                    value={c.name}
                    oninput={(e) => renameColumn(c, e.currentTarget.value)}
                    aria-label="Column name"
                    title={c.originalName && c.originalName !== c.name ? `Renamed from ${c.originalName}` : undefined}
                  />
                </td>
                <td><input bind:value={c.type} list="sql-types" class="type" placeholder="any" aria-label="{c.name} type" /></td>
                <td class="flag">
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
                <td class="flag"><input type="checkbox" bind:checked={c.notNull} aria-label="{c.name} not null" /></td>
                <td class="flag"><input type="checkbox" bind:checked={c.unique} aria-label="{c.name} unique" /></td>
                <td>
                  {#if c.generated}
                    <span class="generated" title="Generated column">= {c.generated.expr} <em>{c.generated.stored ? 'stored' : 'virtual'}</em></span>
                  {:else}
                    <input
                      class="mono"
                      value={c.defaultValue ?? ''}
                      oninput={(e) => (c.defaultValue = orNull(e.currentTarget.value))}
                      placeholder="—"
                      title="SQL value, e.g. 0, 'text' or (datetime('now'))"
                      aria-label="{c.name} default"
                    />
                  {/if}
                </td>
                <td>
                  <input
                    class="mono"
                    value={c.check ?? ''}
                    oninput={(e) => (c.check = orNull(e.currentTarget.value))}
                    placeholder="—"
                    aria-label="{c.name} check"
                  />
                </td>
                <td>
                  <select value={c.collate ?? ''} onchange={(e) => (c.collate = orNull(e.currentTarget.value))} aria-label="{c.name} collation">
                    <option value="">default</option>
                    {#each COLLATIONS as coll (coll)}<option value={coll}>{coll}</option>{/each}
                    {#if c.collate && !COLLATIONS.includes(c.collate.toUpperCase())}<option value={c.collate}>{c.collate}</option>{/if}
                  </select>
                </td>
                <td>
                  <button class="fk" class:set={!!c.references} onclick={() => toggleFk(c)} aria-expanded={fkOpen === c}>
                    {#if c.references}
                      <Icon name="link" size={13} />
                      {c.references.table}{c.references.column ? '.' + c.references.column : ''}
                    {:else}
                      <span class="none">None</span>
                    {/if}
                  </button>
                </td>
                <td>
                  <button class="btn ghost icon sm remove" onclick={() => removeColumn(i)} aria-label="Remove column {c.name}">
                    <Icon name="trash" size={14} />
                  </button>
                </td>
              </tr>
              {#if fkOpen === c && c.references}
                {@const ref = c.references}
                <tr class="fk-row">
                  <td></td>
                  <td colspan="10">
                    <div class="fk-editor">
                      <label class="field">
                        <span class="field-label">References table</span>
                        <select
                          bind:value={ref.table}
                          onchange={() => {
                            ref.column = null
                            void loadRefColumns(ref.table)
                          }}
                          aria-label="Referenced table"
                        >
                          {#each tableNames as n (n)}<option value={n}>{n}</option>{/each}
                          {#if !tableNames.includes(ref.table)}<option value={ref.table}>{ref.table}</option>{/if}
                        </select>
                      </label>
                      <label class="field">
                        <span class="field-label">Column</span>
                        <select value={ref.column ?? ''} onchange={(e) => (ref.column = orNull(e.currentTarget.value))} aria-label="Referenced column">
                          <option value="">(primary key)</option>
                          {#each refColumns[ref.table] ?? [] as rc (rc.name)}<option value={rc.name}>{rc.name}</option>{/each}
                          {#if ref.column && !(refColumns[ref.table] ?? []).some((rc) => rc.name === ref.column)}
                            <option value={ref.column}>{ref.column}</option>
                          {/if}
                        </select>
                      </label>
                      <label class="field">
                        <span class="field-label">On delete</span>
                        <select bind:value={ref.onDelete} aria-label="On delete">
                          {#each FK_ACTIONS as a (a)}<option value={a}>{a}</option>{/each}
                        </select>
                      </label>
                      <label class="field">
                        <span class="field-label">On update</span>
                        <select bind:value={ref.onUpdate} aria-label="On update">
                          {#each FK_ACTIONS as a (a)}<option value={a}>{a}</option>{/each}
                        </select>
                      </label>
                      <button
                        class="btn ghost sm"
                        onclick={() => {
                          c.references = null
                          fkOpen = null
                        }}
                      >
                        Remove foreign key
                      </button>
                    </div>
                  </td>
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>
      </div>
      <datalist id="sql-types">
        {#each TYPES as ty (ty)}<option value={ty}></option>{/each}
      </datalist>
    </section>

    <section class="card">
      <header class="card-header">
        <h2>Indexes</h2>
        <span class="count">{draft.indexes.length}</span>
        <button class="btn sm" onclick={addIndex}><Icon name="plus" size={14} /> Add index</button>
      </header>
      {#if draft.indexes.length === 0}
        <p class="empty">No indexes. Add one to speed up lookups or enforce uniqueness across columns.</p>
      {/if}
      {#each draft.indexes as ix, i (ix)}
        <div class="index">
          {#if ix.sql !== null}
            <code class="verbatim" title="This index uses expressions or collations and can only be kept or dropped">{ix.sql}</code>
          {:else}
            <input class="ix-name" bind:value={ix.name} aria-label="Index name" />
            <label class="check"><input type="checkbox" bind:checked={ix.unique} /> UNIQUE</label>
            <span class="chips">
              {#each ix.columns as ic, ci (ic.name)}
                <span class="chip">
                  {ic.name}
                  <button class="dir" onclick={() => (ic.desc = !ic.desc)} title="Toggle sort order">{ic.desc ? 'DESC' : 'ASC'}</button>
                  <button class="chip-x" onclick={() => ix.columns.splice(ci, 1)} aria-label="Remove {ic.name} from index">
                    <Icon name="x" size={12} />
                  </button>
                </span>
              {/each}
              <select
                class="add-col"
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
              class="where mono"
              value={ix.where ?? ''}
              oninput={(e) => (ix.where = orNull(e.currentTarget.value))}
              placeholder="WHERE (optional)"
              aria-label="Index condition"
            />
          {/if}
          <button class="btn ghost icon sm remove" onclick={() => draft!.indexes.splice(i, 1)} aria-label="Remove index {ix.name}">
            <Icon name="trash" size={14} />
          </button>
        </div>
      {/each}
    </section>

    <section class="card">
      <header class="card-header">
        <h2>Table constraints</h2>
        <span class="count">{t.constraints.length}</span>
        <button class="btn sm" onclick={() => t.constraints.push('CHECK ()')}><Icon name="plus" size={14} /> Add constraint</button>
      </header>
      {#if t.constraints.length === 0}
        <p class="empty">Multi-column UNIQUE, CHECK and FOREIGN KEY constraints go here as SQL.</p>
      {/if}
      {#each t.constraints as _s, i (i)}
        <div class="line">
          <input class="sql mono" bind:value={t.constraints[i]} aria-label="Constraint {i + 1}" />
          <button class="btn ghost icon sm remove" onclick={() => t.constraints.splice(i, 1)} aria-label="Remove constraint">
            <Icon name="trash" size={14} />
          </button>
        </div>
      {/each}
    </section>
  </div>

  <footer class="actions">
    <span class="state">
      {#if dirty && table}<span class="dot"></span> Unsaved schema changes{:else if !table}Define the table, then review the SQL{/if}
    </span>
    <button class="btn" onclick={() => (draft = structuredClone($state.snapshot(original)))} disabled={!dirty}>Revert</button>
    <button class="btn primary" onclick={review} disabled={!dirty && table !== null}>
      {table ? 'Review changes…' : 'Review & create…'}
    </button>
  </footer>

  {#if plan}
    <div class="backdrop">
      <div class="dialog" role="dialog" aria-modal="true" aria-label="Review schema changes">
        <div class="dialog-header">
          <h2>{plan.statements.length === 0 ? 'No changes' : 'Review SQL'}</h2>
          <p>
            {#if plan.rebuild}
              SQLite can't make this change in place, so the table will be rebuilt: its rows are copied into a new
              table, then indexes and triggers are recreated. The whole change runs in one transaction.
            {:else if plan.statements.length > 0}
              These statements run in one transaction. You can undo the change afterwards.
            {:else}
              The draft matches the current schema.
            {/if}
          </p>
        </div>
        <div class="dialog-body">
          <pre class="code">{@html highlightSql(plan.statements.map((st) => st + ';').join('\n\n'))}</pre>
        </div>
        <div class="dialog-footer">
          <button class="btn" onclick={() => (plan = null)}>Cancel</button>
          <button class="btn primary" onclick={applyChanges} disabled={plan.statements.length === 0}>Apply</button>
        </div>
      </div>
    </div>
  {/if}
{/if}

<style>
  .editor {
    flex: 1;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 4px 20px 20px;
  }
  .card {
    background: var(--raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-sm);
  }
  .card-header {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 12px 0 16px;
    border-bottom: 1px solid var(--border);
  }
  .card-header h2 {
    font-size: 13px;
    font-weight: 600;
  }
  .card-header .count {
    color: var(--fg-faint);
    font-size: 12px;
  }
  .card-header .btn {
    margin-left: auto;
  }
  .empty {
    padding: 14px 16px;
    color: var(--fg-faint);
  }

  /* Table options */
  .options {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 20px;
    padding: 14px 16px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .field-label {
    font-size: 11.5px;
    font-weight: 500;
    color: var(--fg-muted);
  }
  .name input {
    width: 260px;
    font-weight: 500;
  }
  .flags {
    display: flex;
    gap: 18px;
    height: var(--control-h);
    align-items: center;
    font-size: 12px;
    font-weight: 500;
    color: var(--fg-muted);
  }
  .drop {
    margin-left: auto;
    align-self: center;
  }

  /* Columns grid: inputs read as plain text until hovered or focused. */
  .table-scroll {
    overflow-x: auto;
  }
  .grid {
    width: 100%;
    border-collapse: collapse;
  }
  .grid th {
    height: 32px;
    padding: 0 13px;
    text-align: left;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--fg-muted);
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }
  .grid td {
    height: 38px;
    padding: 0 4px;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  .grid tbody tr:last-child td {
    border-bottom: none;
  }
  .grid tbody tr:hover td {
    background: color-mix(in srgb, var(--surface) 60%, transparent);
  }
  .grid input:not([type='checkbox']),
  .grid select {
    height: 28px;
    width: 124px;
    border-color: transparent;
    background-color: transparent;
  }
  .grid input:not([type='checkbox']):hover,
  .grid select:hover {
    border-color: var(--border-strong);
    background-color: var(--bg);
  }
  .grid input:not([type='checkbox']):focus,
  .grid select:focus {
    background-color: var(--bg);
  }
  .grid .col-name {
    font-weight: 500;
  }
  .grid .type {
    width: 116px;
    text-transform: uppercase;
    font-size: 12px;
    letter-spacing: 0.02em;
    color: var(--syn-type);
  }
  .grid select {
    width: 100px;
  }
  .mono {
    font-family: var(--mono) !important;
    font-size: 12px !important;
  }
  .flag,
  th.flag {
    width: 40px;
    text-align: center;
  }
  .move-col {
    width: 56px;
  }
  .move {
    white-space: nowrap;
  }
  .move .btn {
    width: 22px;
    height: 22px;
  }
  tr.new td:first-child {
    box-shadow: inset 3px 0 var(--success);
  }
  tr.renamed td:first-child {
    box-shadow: inset 3px 0 var(--accent-solid);
  }
  sup {
    color: var(--accent);
    font-weight: 700;
    margin-left: 1px;
  }
  .generated {
    display: inline-block;
    padding: 0 9px;
    font: 12px var(--mono);
    color: var(--fg-muted);
  }
  .generated em {
    font: italic 11px var(--font);
    color: var(--fg-faint);
  }
  .fk {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    max-width: 160px;
    padding: 0 8px;
    border-radius: var(--radius);
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .fk:hover {
    background: var(--hover);
  }
  .fk.set {
    color: var(--accent);
    background: var(--accent-soft);
    font-weight: 500;
  }
  .fk .none {
    color: var(--fg-faint);
  }
  .remove {
    color: var(--fg-faint);
  }
  .remove:not(:disabled):hover {
    color: var(--danger);
    background: var(--danger-soft);
  }
  .fk-row td {
    height: auto;
    background: var(--surface);
  }
  .fk-editor {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 14px;
    padding: 12px 6px 14px;
  }
  .fk-editor select {
    width: 160px;
    background-color: var(--bg);
  }

  /* Indexes and constraints */
  .index,
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px 12px 10px 16px;
    border-bottom: 1px solid var(--border);
  }
  .index:last-child,
  .line:last-child {
    border-bottom: none;
  }
  .ix-name {
    width: 200px;
    font-weight: 500;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 26px;
    padding: 0 3px 0 9px;
    border-radius: 999px;
    background: var(--surface-2);
    font-weight: 500;
    font-size: 12px;
  }
  .chip .dir {
    padding: 0 5px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--accent);
    border-radius: 4px;
  }
  .chip .dir:hover {
    background: var(--accent-soft);
  }
  .chip-x {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    color: var(--fg-faint);
  }
  .chip-x:hover {
    background: var(--pressed);
    color: var(--fg);
  }
  .add-col {
    height: 26px;
    border-style: dashed;
    border-radius: 999px;
    font-size: 12px;
    background-color: transparent;
    color: var(--fg-muted);
  }
  .where {
    flex: 1;
    min-width: 180px;
  }
  .verbatim {
    flex: 1;
    font: 12px var(--mono);
    color: var(--fg-muted);
  }
  .index .remove,
  .line .remove {
    margin-left: auto;
  }
  .sql {
    flex: 1;
  }

  /* Footer */
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 20px;
    border-top: 1px solid var(--border);
    background: var(--surface);
  }
  .state {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-right: auto;
    color: var(--fg-muted);
    font-size: 12px;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent-solid);
  }
  .dialog pre.code {
    font-size: 12px;
  }
</style>
