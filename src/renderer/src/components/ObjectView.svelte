<script lang="ts">
  import type { Tab } from '../lib/state.svelte'

  let { tab }: { tab: Tab } = $props()

  let obj = $derived(tab.objects.find((o) => o.name === tab.selected) ?? null)
</script>

<main class="view">
  {#if obj}
    <header>
      <h1>{obj.name}</h1>
      <span class="meta">
        {obj.type}{#if obj.type !== 'table' && obj.type !== 'view'} on {obj.tableName}{/if}
        {#if tab.counts[obj.name] !== undefined}· {tab.counts[obj.name].toLocaleString()} rows{/if}
      </span>
    </header>
    <pre>{obj.sql ?? '-- (no SQL; internal object)'}</pre>
  {:else}
    <p class="placeholder">Select an object from the sidebar.</p>
  {/if}
</main>

<style>
  .view {
    flex: 1;
    min-width: 0;
    overflow: auto;
    padding: 16px 20px;
  }
  header {
    display: flex;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 12px;
  }
  h1 {
    font-size: 16px;
    margin: 0;
  }
  .meta,
  .placeholder {
    color: var(--fg-muted);
  }
  pre {
    font-family: var(--mono);
    font-size: 12px;
    background: var(--bg-alt);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 12px;
    white-space: pre-wrap;
  }
</style>
