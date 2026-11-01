<script lang="ts">
  import { onMount } from 'svelte'
  import type { ColumnInfo, CsvOptions, CsvPreview, ImportTarget } from '../../../shared/api'
  import { app, type Tab } from '../lib/state.svelte'

  let { tab }: { tab: Tab } = $props()

  const DELIMITERS: [string, string][] = [
    ['', 'Detect'],
    [',', 'Comma'],
    [';', 'Semicolon'],
    ['\t', 'Tab'],
    ['|', 'Pipe']
  ]

  let file = $state<{ token: string; name: string } | null>(null)
  let delimiter = $state('')
  let header = $state(true)
  let emptyAsNull = $state(true)
  let preview = $state<CsvPreview | null>(null)
  let mode = $state<'new' | 'existing'>('new')
  let newName = $state('')
  let newColumns = $state<{ name: string; type: string }[]>([])
  let existing = $state('')
  let existingColumns = $state<ColumnInfo[]>([])
  let mapping = $state<(string | null)[]>([])
  let busy = $state(false)

  let tableNames = $derived(tab.objects.filter((o) => o.type === 'table').map((o) => o.name))
  let options = $derived<CsvOptions>({ delimiter: delimiter || null, header, emptyAsNull })

  const close = () => (app.importing = false)

  onMount(() => {
    void app.run(async () => {
      file = await window.api.pickCsv()
      if (!file) return close()
      newName = file.name.replace(/[^\w]+/g, '_').replace(/^_+|_+$/g, '') || 'imported'
    }, true)
  })

  // Re-read the preview whenever the parsing options change.
  $effect(() => {
    if (!file) return
    const opts = $state.snapshot(options)
    void app.run(async () => {
      const p = await window.api.previewCsv(tab.tabId, file!.token, opts)
      preview = p
      newColumns = p.columns.map((name, i) => ({ name, type: p.types[i] }))
      autoMap()
    })
  })

  $effect(() => {
    if (mode !== 'existing' || !existing) return
    const name = existing
    void app.run(async () => {
      existingColumns = (await window.api.db(tab.tabId, 'tableInfo', { table: name })).columns.filter((c) => !c.generated)
      autoMap()
    })
  })

  /** Map CSV columns to table columns with the same name (case-insensitive). */
  function autoMap() {
    if (!preview) return
    mapping = preview.columns.map(
      (c) => existingColumns.find((x) => x.name.toLowerCase() === c.toLowerCase())?.name ?? null
    )
  }

  async function runImport() {
    if (!file || !preview) return
    const target: ImportTarget =
      mode === 'new'
        ? { kind: 'new', table: newName.trim(), columns: $state.snapshot(newColumns) }
        : { kind: 'existing', table: existing, mapping: $state.snapshot(mapping) }
    busy = true
    let rows = 0
    const ok = await app.mutate(
      async (id) => {
        rows = (await window.api.importCsv(id, file!.token, $state.snapshot(options), target)).rows
      },
      (t) => {
        t.mode = 'object'
        t.selected = target.table
      }
    )
    busy = false
    if (ok) {
      app.notify(`Imported ${rows.toLocaleString()} row${rows === 1 ? '' : 's'} into ${target.table}`)
      close()
    }
  }
</script>

{#if file}
  <div class="backdrop">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Import CSV">
      <h2>Import {file.name}</h2>

      <div class="row">
        <label>
          Delimiter
          <select bind:value={delimiter}>
            {#each DELIMITERS as [value, label] (value)}<option {value}>{label}</option>{/each}
          </select>
        </label>
        {#if preview && !delimiter}<span class="muted">detected {DELIMITERS.find(([v]) => v === preview!.delimiter)?.[1] ?? preview.delimiter}</span>{/if}
        <label><input type="checkbox" bind:checked={header} /> First row is a header</label>
        <label><input type="checkbox" bind:checked={emptyAsNull} /> Empty fields as NULL</label>
      </div>

      {#if preview}
        <div class="preview">
          <table>
            <thead>
              <tr>{#each preview.columns as c, i (i)}<th>{c}</th>{/each}</tr>
            </thead>
            <tbody>
              {#each preview.rows as r, ri (ri)}
                <tr>{#each preview.columns as _c, i (i)}<td>{r[i] ?? ''}</td>{/each}</tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="muted">Showing the first {preview.rows.length} rows.</p>

        <div class="row">
          <label><input type="radio" bind:group={mode} value="new" /> New table</label>
          <label>
            <input type="radio" bind:group={mode} value="existing" disabled={tableNames.length === 0} /> Existing table
          </label>
        </div>

        {#if mode === 'new'}
          <label class="row">Table name <input bind:value={newName} aria-label="New table name" /></label>
          <table class="columns">
            <thead><tr><th>CSV column</th><th>Column name</th><th>Type</th></tr></thead>
            <tbody>
              {#each newColumns as c, i (i)}
                <tr>
                  <td class="muted">{preview.columns[i]}</td>
                  <td><input bind:value={c.name} aria-label="Name for column {i + 1}" /></td>
                  <td>
                    <select bind:value={c.type} aria-label="Type for column {i + 1}">
                      {#each ['INTEGER', 'REAL', 'TEXT', 'NUMERIC', 'BLOB', ''] as t (t)}
                        <option value={t}>{t || '(none)'}</option>
                      {/each}
                    </select>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <label class="row">
            Table
            <select bind:value={existing} aria-label="Target table">
              <option value="" disabled>Choose…</option>
              {#each tableNames as n (n)}<option value={n}>{n}</option>{/each}
            </select>
          </label>
          {#if existing}
            <table class="columns">
              <thead><tr><th>CSV column</th><th>Imports into</th></tr></thead>
              <tbody>
                {#each preview.columns as c, i (i)}
                  <tr>
                    <td>{c}</td>
                    <td>
                      <select
                        value={mapping[i] ?? ''}
                        onchange={(e) => (mapping[i] = e.currentTarget.value || null)}
                        aria-label="Target for {c}"
                      >
                        <option value="">(skip)</option>
                        {#each existingColumns as x (x.name)}<option value={x.name}>{x.name}</option>{/each}
                      </select>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
        {/if}
      {/if}

      <div class="buttons">
        <span class="muted">The import runs in one transaction and can be undone.</span>
        <button onclick={close} disabled={busy}>Cancel</button>
        <button
          class="primary"
          onclick={runImport}
          disabled={busy || !preview || (mode === 'existing' && (!existing || mapping.every((m) => m === null)))}
        >
          {busy ? 'Importing…' : 'Import'}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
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
    width: min(820px, calc(100vw - 32px));
    max-height: calc(100vh - 48px);
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 16px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 12px 40px rgb(0 0 0 / 0.3);
  }
  h2 {
    margin: 0;
    font-size: 15px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  input:not([type='checkbox']):not([type='radio']),
  select {
    font: inherit;
    color: inherit;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 3px 6px;
  }
  .muted {
    color: var(--fg-muted);
    font-size: 12px;
    margin: 0;
  }
  .preview {
    max-height: 220px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 4px;
  }
  table {
    border-collapse: collapse;
    font-size: 12px;
  }
  .preview th,
  .preview td {
    padding: 3px 8px;
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: var(--mono);
  }
  .preview th {
    position: sticky;
    top: 0;
    background: var(--bg-alt);
    font-family: inherit;
    text-align: left;
  }
  .columns {
    align-self: flex-start;
  }
  .columns th {
    text-align: left;
    color: var(--fg-muted);
    font-weight: 600;
    padding: 2px 8px 2px 0;
  }
  .columns td {
    padding: 2px 8px 2px 0;
  }
  .buttons {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }
  .buttons .muted {
    margin-right: auto;
  }
  .primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
