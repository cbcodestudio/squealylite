<script lang="ts">
  import { app, type Tab } from '../lib/state.svelte'
  import DataGrid from './DataGrid.svelte'
  import SchemaEditor from './SchemaEditor.svelte'

  let { tab }: { tab: Tab } = $props()

  type Pane = 'data' | 'structure' | 'sql'

  let obj = $derived(tab.objects.find((o) => o.name === tab.selected) ?? null)
  let panes = $derived<Pane[]>(
    obj?.type === 'table' ? ['data', 'structure', 'sql'] : obj?.type === 'view' ? ['data', 'sql'] : ['sql']
  )
  let chosen = $state<Pane>('data')
  let pane = $derived(panes.includes(chosen) ? chosen : panes[0])
  const labels: Record<Pane, string> = { data: 'Data', structure: 'Structure', sql: 'SQL' }

  // The console pulls in CodeMirror; load it on first use to keep startup fast.
  const loadConsole = () => import('./SqlConsole.svelte')
</script>

<main class="view">
  {#if tab.mode === 'console'}
    {#await loadConsole() then { default: SqlConsole }}
      {#key tab.tabId}<SqlConsole {tab} />{/key}
    {/await}
  {:else if tab.mode === 'create'}
    <header><h1>New table</h1></header>
    <SchemaEditor {tab} table={null} />
  {:else if obj}
    <header>
      <h1>{obj.name}</h1>
      <span class="meta">
        {obj.type}{#if obj.type === 'index' || obj.type === 'trigger'} on {obj.tableName}{/if}
      </span>
      <div class="history">
        <button
          onclick={app.undo}
          disabled={!tab.canUndo}
          title={tab.undoLabel ? `Undo ${tab.undoLabel}` : 'Nothing to undo'}
          aria-label="Undo"
        >↶</button>
        <button
          onclick={app.redo}
          disabled={!tab.canRedo}
          title={tab.redoLabel ? `Redo ${tab.redoLabel}` : 'Nothing to redo'}
          aria-label="Redo"
        >↷</button>
      </div>
      {#if panes.length > 1}
        <div class="panes" role="tablist">
          {#each panes as p (p)}
            <button role="tab" aria-selected={pane === p} class:on={pane === p} onclick={() => (chosen = p)}>
              {labels[p]}
            </button>
          {/each}
        </div>
      {/if}
    </header>
    {#key `${tab.tabId}/${obj.name}`}
      {#if pane === 'data'}
        <DataGrid tabId={tab.tabId} table={obj.name} version={tab.version} />
      {:else if pane === 'structure'}
        <SchemaEditor {tab} table={obj.name} />
      {:else}
        <pre>{obj.sql ?? '-- (no SQL; internal object)'}</pre>
      {/if}
    {/key}
  {:else}
    <p class="placeholder">Select an object from the sidebar.</p>
  {/if}
</main>

<style>
  .view {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  header {
    display: flex;
    align-items: baseline;
    gap: 12px;
    padding: 12px 12px 8px;
  }
  h1 {
    font-size: 16px;
    margin: 0;
  }
  .meta,
  .placeholder {
    color: var(--fg-muted);
  }
  .placeholder {
    padding: 16px 20px;
  }
  .history {
    margin-left: auto;
    display: flex;
    gap: 4px;
  }
  .history button {
    padding: 2px 8px;
  }
  button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .panes {
    display: flex;
  }
  .panes button {
    border-radius: 0;
    padding: 3px 12px;
  }
  .panes button:first-child {
    border-radius: 4px 0 0 4px;
  }
  .panes button:last-child {
    border-radius: 0 4px 4px 0;
  }
  .panes button + button {
    border-left: none;
  }
  .panes button.on {
    background: var(--bg-active);
  }
  pre {
    margin: 0 12px 12px;
    overflow: auto;
    font-family: var(--mono);
    font-size: 12px;
    background: var(--bg-alt);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 12px;
    white-space: pre-wrap;
  }
</style>
