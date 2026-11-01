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
  import Icon from './Icon.svelte'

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
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: '13px', lineHeight: '1.65' },
    '.cm-content': { padding: '10px 0' },
    '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--fg-faint)', border: 'none' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 16px' },
    '.cm-activeLine': { backgroundColor: 'var(--hover)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--fg-muted)' },
    '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--accent-solid)', borderLeftWidth: '2px' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--accent-ring) !important' },
    '.cm-matchingBracket': { backgroundColor: 'var(--accent-soft)', outline: '1px solid var(--accent-ring)' },
    '.cm-placeholder': { color: 'var(--fg-faint)' },
    '.cm-tooltip': {
      backgroundColor: 'var(--raised)',
      border: '1px solid var(--border)',
      borderRadius: '8px',
      boxShadow: 'var(--shadow-md)',
      overflow: 'hidden'
    },
    '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', fontSize: '12px', padding: '4px' },
    '.cm-tooltip-autocomplete > ul > li': { borderRadius: '5px', padding: '2px 8px !important' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--fg)' },
    '.cm-completionIcon': { opacity: '0.6' }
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
  <header class="toolbar">
    <div class="title">
      <span class="title-icon"><Icon name="terminal" /></span>
      <div>
        <h1>SQL console</h1>
        <p class="hint">Results show up to {MAX_ROWS.toLocaleString()} rows. Each run can be undone as one step.</p>
      </div>
    </div>
    <button class="btn primary" onclick={run} disabled={tab.console.running}>
      <Icon name="play" size={13} />
      {tab.console.running ? 'Running…' : 'Run'}
      <span class="kbd">{RUN_KEY}</span>
    </button>
  </header>
  <div class="editor-frame">
    <div class="editor" bind:this={host}></div>
  </div>
  {#if slow}
    <p class="slow" role="status">
      <Icon name="alert" size={14} />
      Still running. SQLite can't interrupt a query in progress; closing this tab stops it but discards unsaved changes.
    </p>
  {/if}
  <div class="results" aria-label="Results">
    {#if tab.console.results.length === 0}
      <p class="placeholder">Run a query to see results here.</p>
    {/if}
    {#each tab.console.results as r, i (i)}
      <section class="result" class:failed={r.kind === 'error'}>
        <header>
          <span class="status-icon" class:ok={r.kind !== 'error'}>
            <Icon name={r.kind === 'error' ? 'alert' : 'check'} size={15} />
          </span>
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
            <span class="sep"></span>{r.ms} ms
          </span>
          {#if r.kind === 'rows'}
            <span class="exports">
              <button class="btn ghost sm" onclick={() => app.exportRows({ kind: 'sql', sql: r.sql }, 'csv', 'query')}>CSV</button>
              <button class="btn ghost sm" onclick={() => app.exportRows({ kind: 'sql', sql: r.sql }, 'json', 'query')}>JSON</button>
            </span>
          {/if}
        </header>
        {#if r.kind === 'error'}
          <p class="error" role="alert">{r.message}</p>
        {:else if r.kind === 'rows'}
          <div class="table-wrap">
            <table class="data-table">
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
          {#if r.truncated}<p class="more">Showing the first {MAX_ROWS.toLocaleString()} rows. Export to get them all.</p>{/if}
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
    background: var(--bg);
  }
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 16px 12px 20px;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .title-icon {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  h1 {
    font-size: 17px;
    font-weight: 650;
    letter-spacing: -0.015em;
  }
  .hint {
    color: var(--fg-faint);
    font-size: 12px;
  }
  .editor-frame {
    margin: 0 20px;
    height: 38%;
    min-height: 120px;
    resize: vertical;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-sm);
    transition:
      border-color 0.12s,
      box-shadow 0.12s;
  }
  .editor-frame:focus-within {
    border-color: var(--accent-solid);
    box-shadow: 0 0 0 3px var(--accent-ring);
  }
  .editor {
    height: 100%;
  }
  .slow {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 10px 20px 0;
    padding: 8px 12px;
    border-radius: var(--radius);
    background: var(--danger-soft);
    color: var(--danger);
    font-size: 12px;
  }
  .results {
    flex: 1;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px 20px 20px;
  }
  .placeholder {
    color: var(--fg-faint);
    text-align: center;
    padding: 24px 0;
  }
  .result {
    flex-shrink: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--raised);
    box-shadow: var(--shadow-sm);
    overflow: hidden;
  }
  .result header {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 38px;
    padding: 0 8px 0 12px;
  }
  .result:has(.table-wrap) header,
  .result.failed header {
    border-bottom: 1px solid var(--border);
  }
  .status-icon {
    color: var(--danger);
  }
  .status-icon.ok {
    color: var(--success);
  }
  .result code {
    flex: 1;
    min-width: 0;
    font: 12px var(--mono);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    display: flex;
    align-items: center;
    color: var(--fg-muted);
    font-size: 12px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .sep {
    width: 3px;
    height: 3px;
    margin: 0 8px;
    border-radius: 50%;
    background: var(--fg-faint);
  }
  .exports {
    display: flex;
    gap: 2px;
  }
  .error {
    padding: 10px 14px;
    color: var(--danger);
    background: var(--danger-soft);
    font: 12px var(--mono);
  }
  .table-wrap {
    max-height: 360px;
    overflow: auto;
  }
  .more {
    padding: 8px 14px;
    border-top: 1px solid var(--border);
    color: var(--fg-muted);
    font-size: 12px;
  }
</style>
