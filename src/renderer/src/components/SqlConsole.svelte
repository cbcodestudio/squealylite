<script lang="ts">
  import { onMount } from 'svelte'
  import { basicSetup } from 'codemirror'
  import { sql, SQLite, type SQLNamespace } from '@codemirror/lang-sql'
  import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
  import { Compartment, Prec } from '@codemirror/state'
  import { EditorView, keymap, placeholder } from '@codemirror/view'
  import { tags } from '@lezer/highlight'
  import type { CellValue } from '../../../shared/api'
  import { displayValue } from '../../../shared/sql'
  import { app, type Tab } from '../lib/state.svelte'

  let { tab }: { tab: Tab } = $props()

  const MAX_ROWS = 1000
  const SLOW_MS = 5000
  /** Statements whose change count is meaningful (DDL always reports 0). */
  const DML = /^\s*(with\b[\s\S]*\b)?(insert|update|delete|replace)\b/i
  const RUN_KEY = navigator.platform.startsWith('Mac') ? '⌘↵' : 'Ctrl+↵'

  let host: HTMLDivElement
  let view: EditorView
  let slow = $state(false)
  const language = new Compartment()

  const theme = EditorView.theme({
    '&': { height: '100%', color: 'var(--fg)', backgroundColor: 'var(--bg)' },
    '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: '13px' },
    '.cm-gutters': { backgroundColor: 'var(--bg-alt)', color: 'var(--fg-muted)', borderRight: '1px solid var(--border)' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--bg-active) 40%, transparent)' },
    '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--fg)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--bg-active) !important' },
    '.cm-tooltip': { backgroundColor: 'var(--bg-alt)', border: '1px solid var(--border)' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--bg-active)', color: 'var(--fg)' }
  })

  const highlight = HighlightStyle.define([
    { tag: tags.keyword, color: 'var(--syn-keyword)' },
    { tag: [tags.string, tags.special(tags.string)], color: 'var(--syn-string)' },
    { tag: [tags.number, tags.bool, tags.null], color: 'var(--syn-number)' },
    { tag: [tags.lineComment, tags.blockComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
    { tag: [tags.typeName, tags.standard(tags.name)], color: 'var(--syn-type)' }
  ])

  /** Give autocomplete the current tables and their columns. */
  async function loadSchema() {
    const schema: SQLNamespace = {}
    const tables = tab.objects.filter((o) => o.type === 'table' || o.type === 'view')
    await Promise.all(
      tables.map(async (t) => {
        const info = await window.api.db(tab.tabId, 'tableInfo', { table: t.name })
        schema[t.name] = info.columns.map((c) => c.name)
      })
    )
    view.dispatch({ effects: language.reconfigure(sql({ dialect: SQLite, schema, upperCaseKeywords: true })) })
  }

  onMount(() => {
    view = new EditorView({
      parent: host,
      doc: tab.console.text,
      extensions: [
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                void run()
                return true
              }
            }
          ])
        ),
        basicSetup,
        language.of(sql({ dialect: SQLite, upperCaseKeywords: true })),
        syntaxHighlighting(highlight),
        theme,
        placeholder('Write SQL here. Ctrl/Cmd+Enter runs the selection, or everything.'),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) tab.console.text = u.state.doc.toString()
        })
      ]
    })
    void app.run(loadSchema)
    view.focus()
    return () => view.destroy()
  })

  async function run() {
    if (tab.console.running) return
    const sel = view.state.selection.main
    const text = sel.empty ? view.state.doc.toString() : view.state.sliceDoc(sel.from, sel.to)
    if (!text.trim()) return
    tab.console.running = true
    slow = false
    const timer = setTimeout(() => (slow = true), SLOW_MS)
    try {
      await app.mutate(async (id) => {
        tab.console.results = await window.api.db(id, 'execute', { sql: text, maxRows: MAX_ROWS })
      })
    } finally {
      clearTimeout(timer)
      tab.console.running = false
      slow = false
    }
    void app.run(loadSchema)
  }

  function cellClass(v: CellValue): string {
    if (v === null) return 'null'
    if (typeof v === 'number' || (typeof v === 'object' && v.$t === 'int')) return 'num'
    return ''
  }

  function firstLine(s: string): string {
    const line = s.split('\n')[0]
    return line.length > 100 || s.includes('\n') ? line.slice(0, 100) + ' …' : line
  }
</script>

<div class="console">
  <div class="toolbar">
    <h1>SQL console</h1>
    <span class="hint">Results are capped at {MAX_ROWS.toLocaleString()} rows. Each run can be undone as one step.</span>
    <button class="primary" onclick={run} disabled={tab.console.running}>
      {tab.console.running ? 'Running…' : 'Run'} <kbd>{RUN_KEY}</kbd>
    </button>
  </div>
  <div class="editor" bind:this={host}></div>
  {#if slow}
    <p class="slow" role="status">
      Still running. SQLite can't interrupt a query in progress; closing this tab stops it but discards unsaved changes.
    </p>
  {/if}
  <div class="results" aria-label="Results">
    {#each tab.console.results as r, i (i)}
      <section class="result">
        <header>
          <code>{firstLine(r.sql)}</code>
          <span class="meta">
            {#if r.kind === 'rows'}
              {r.rows.length.toLocaleString()}{r.truncated ? '+' : ''} row{r.rows.length === 1 ? '' : 's'}
            {:else if r.kind === 'changes' && DML.test(r.sql)}
              {r.changes.toLocaleString()} row{r.changes === 1 ? '' : 's'} changed
            {:else if r.kind === 'changes'}
              done
            {:else}
              failed
            {/if}
            · {r.ms} ms
            {#if r.kind === 'rows'}
              · <button class="link" onclick={() => app.exportRows({ kind: 'sql', sql: r.sql }, 'csv', 'query')}>CSV</button>
              <button class="link" onclick={() => app.exportRows({ kind: 'sql', sql: r.sql }, 'json', 'query')}>JSON</button>
            {/if}
          </span>
        </header>
        {#if r.kind === 'error'}
          <p class="error" role="alert">{r.message}</p>
        {:else if r.kind === 'rows'}
          <div class="table-wrap">
            <table>
              <thead>
                <tr>{#each r.columns as c, ci (ci)}<th>{c}</th>{/each}</tr>
              </thead>
              <tbody>
                {#each r.rows as row, ri (ri)}
                  <tr>
                    {#each row as v, ci (ci)}<td class={cellClass(v)}>{displayValue(v)}</td>{/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          {#if r.truncated}<p class="meta">Showing the first {MAX_ROWS.toLocaleString()} rows.</p>{/if}
        {/if}
      </section>
    {/each}
  </div>
</div>

<style>
  .console {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .toolbar {
    display: flex;
    align-items: baseline;
    gap: 12px;
    padding: 12px 12px 8px;
  }
  h1 {
    font-size: 16px;
    margin: 0;
  }
  .hint,
  .meta {
    color: var(--fg-muted);
    font-size: 12px;
  }
  .primary {
    margin-left: auto;
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  .primary:disabled {
    opacity: 0.6;
  }
  kbd {
    font: inherit;
    font-size: 11px;
    opacity: 0.8;
    margin-left: 4px;
  }
  .editor {
    height: 35%;
    min-height: 100px;
    resize: vertical;
    overflow: hidden;
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
  }
  .slow {
    margin: 0;
    padding: 6px 12px;
    color: var(--danger);
    border-bottom: 1px solid var(--border);
  }
  .results {
    flex: 1;
    overflow: auto;
    padding: 8px 12px;
  }
  .result {
    margin-bottom: 16px;
  }
  .result header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 4px;
  }
  .result code {
    font-family: var(--mono);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .link {
    border: none;
    background: none;
    padding: 0 2px;
    color: var(--accent);
    font-size: 12px;
  }
  .error {
    margin: 0;
    color: var(--danger);
    font-family: var(--mono);
    font-size: 12px;
  }
  .table-wrap {
    max-height: 360px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 4px;
  }
  table {
    border-collapse: collapse;
    font-family: var(--mono);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--bg-alt);
    font-family: system-ui, sans-serif;
    font-weight: 600;
    text-align: left;
  }
  th,
  td {
    padding: 3px 8px;
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    max-width: 400px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .num {
    text-align: right;
  }
  .null {
    color: var(--fg-muted);
    font-style: italic;
  }
</style>
