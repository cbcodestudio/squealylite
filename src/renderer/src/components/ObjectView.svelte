<script lang="ts">
  import type { Tab } from '../lib/state.svelte'
  import DataGrid from './DataGrid.svelte'

  let { tab }: { tab: Tab } = $props()

  let obj = $derived(tab.objects.find((o) => o.name === tab.selected) ?? null)
  let hasData = $derived(obj?.type === 'table' || obj?.type === 'view')
  let pane = $state<'data' | 'sql'>('data')
</script>

<main class="view">
  {#if obj}
    <header>
      <h1>{obj.name}</h1>
      <span class="meta">
        {obj.type}{#if !hasData} on {obj.tableName}{/if}
      </span>
      {#if hasData}
        <div class="panes" role="tablist">
          <button role="tab" aria-selected={pane === 'data'} class:on={pane === 'data'} onclick={() => (pane = 'data')}>
            Data
          </button>
          <button role="tab" aria-selected={pane === 'sql'} class:on={pane === 'sql'} onclick={() => (pane = 'sql')}>
            SQL
          </button>
        </div>
      {/if}
    </header>
    {#if hasData && pane === 'data'}
      {#key `${tab.tabId}/${obj.name}`}
        <DataGrid tabId={tab.tabId} table={obj.name} />
      {/key}
    {:else}
      <pre>{obj.sql ?? '-- (no SQL; internal object)'}</pre>
    {/if}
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
  .panes {
    margin-left: auto;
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
