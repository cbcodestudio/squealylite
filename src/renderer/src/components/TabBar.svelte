<script lang="ts">
  import { app } from '../lib/state.svelte'
</script>

<div class="tabs" role="tablist">
  {#each app.tabs as tab (tab.tabId)}
    <div class="tab" class:active={tab.tabId === app.activeId} role="tab" aria-selected={tab.tabId === app.activeId}>
      <button class="label" onclick={() => (app.activeId = tab.tabId)} title={tab.name}>
        {#if tab.dirty}<span class="dirty" aria-label="unsaved changes">●</span>{/if}
        {tab.name}
      </button>
      <button class="close" onclick={() => app.close(tab.tabId)} aria-label="Close {tab.name}">×</button>
    </div>
  {/each}
  <button class="open" onclick={app.open} aria-label="Open database">+</button>
</div>

<style>
  .tabs {
    display: flex;
    align-items: stretch;
    background: var(--bg-alt);
    border-bottom: 1px solid var(--border);
    min-height: 34px;
    overflow-x: auto;
  }
  .tab {
    display: flex;
    align-items: center;
    border-right: 1px solid var(--border);
  }
  .tab.active {
    background: var(--bg);
    box-shadow: inset 0 -2px var(--accent);
  }
  button {
    border: none;
    background: none;
    border-radius: 0;
  }
  .label {
    padding: 6px 4px 6px 12px;
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dirty {
    color: var(--accent);
    margin-right: 4px;
  }
  .close {
    padding: 6px 10px;
    color: var(--fg-muted);
  }
  .open {
    padding: 6px 12px;
    color: var(--fg-muted);
  }
</style>
