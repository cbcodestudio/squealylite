<script lang="ts">
  import { onMount } from 'svelte'
  import type { ColumnInfo, CsvOptions, CsvPreview, ImportTarget } from '../../../shared/api'
  import { app, type Tab } from '../lib/state.svelte'
  import Icon from './Icon.svelte'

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
      <div class="dialog-header">
        <div class="head">
          <span class="head-icon"><Icon name="import" /></span>
          <div>
            <h2>Import {file.name}</h2>
            <p>Review how the file is read, then choose where the rows go.</p>
          </div>
        </div>
      </div>

      <div class="dialog-body">
        <div class="options">
          <label class="field">
            <span class="field-label">Delimiter</span>
            <select bind:value={delimiter}>
              {#each DELIMITERS as [value, label] (value)}<option {value}>{label}</option>{/each}
            </select>
          </label>
          {#if preview && !delimiter}
            <span class="badge accent detected">
              detected {DELIMITERS.find(([v]) => v === preview!.delimiter)?.[1] ?? preview.delimiter}
            </span>
          {/if}
          <label class="check"><input type="checkbox" bind:checked={header} /> First row is a header</label>
          <label class="check"><input type="checkbox" bind:checked={emptyAsNull} /> Empty fields as NULL</label>
        </div>

        {#if preview}
          <div class="preview">
            <table class="data-table">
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
          <p class="caption">Previewing the first {preview.rows.length} rows.</p>

          <div class="segmented target" role="radiogroup" aria-label="Import into">
            <label class:on={mode === 'new'}>
              <input type="radio" bind:group={mode} value="new" /> <Icon name="plus" size={14} /> New table
            </label>
            <label class:on={mode === 'existing'} class:disabled={tableNames.length === 0}>
              <input type="radio" bind:group={mode} value="existing" disabled={tableNames.length === 0} />
              <Icon name="table" size={14} /> Existing table
            </label>
          </div>

          {#if mode === 'new'}
            <label class="field">
              <span class="field-label">Table name</span>
              <input class="table-name" bind:value={newName} aria-label="New table name" />
            </label>
            <table class="mapping">
              <thead><tr><th>CSV column</th><th>Column name</th><th>Type</th></tr></thead>
              <tbody>
                {#each newColumns as c, i (i)}
                  <tr>
                    <td class="source">{preview.columns[i]}</td>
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
            <label class="field">
              <span class="field-label">Table</span>
              <select class="table-name" bind:value={existing} aria-label="Target table">
                <option value="" disabled>Choose…</option>
                {#each tableNames as n (n)}<option value={n}>{n}</option>{/each}
              </select>
            </label>
            {#if existing}
              <table class="mapping">
                <thead><tr><th>CSV column</th><th>Imports into</th></tr></thead>
                <tbody>
                  {#each preview.columns as c, i (i)}
                    <tr>
                      <td class="source">{c}</td>
                      <td>
                        <select value={mapping[i] ?? ''} onchange={(e) => (mapping[i] = e.currentTarget.value || null)} aria-label="Target for {c}">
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
      </div>

      <div class="dialog-footer">
        <span class="spacer">Runs in one transaction and can be undone.</span>
        <button class="btn" onclick={close} disabled={busy}>Cancel</button>
        <button
          class="btn primary"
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
  .dialog {
    width: min(820px, 100%);
  }
  .head {
    display: flex;
    gap: 12px;
  }
  .head-icon {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
    flex-shrink: 0;
  }
  .options {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 18px;
  }
  .options .check {
    height: var(--control-h);
  }
  .detected {
    align-self: center;
    margin-top: 18px;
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
  .table-name {
    width: 280px;
  }
  .preview {
    max-height: 230px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
  }
  .caption {
    margin-top: -8px;
    color: var(--fg-faint);
    font-size: 12px;
  }
  .target {
    align-self: flex-start;
  }
  .target label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 12px;
    border-radius: 6px;
    color: var(--fg-muted);
    font-weight: 500;
  }
  .target label.on {
    background: var(--raised);
    color: var(--fg);
    box-shadow:
      var(--shadow-sm),
      0 0 0 1px var(--border);
  }
  .target label:has(input:focus-visible) {
    box-shadow: 0 0 0 3px var(--accent-ring);
  }
  .target label.disabled {
    opacity: 0.45;
  }
  .target input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .mapping {
    align-self: flex-start;
    border-collapse: collapse;
  }
  .mapping th {
    padding: 0 16px 6px 0;
    text-align: left;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--fg-muted);
  }
  .mapping td {
    padding: 3px 16px 3px 0;
  }
  .mapping input,
  .mapping select {
    width: 200px;
  }
  .source {
    font: 12px var(--mono);
    color: var(--fg-muted);
    min-width: 120px;
  }
</style>
