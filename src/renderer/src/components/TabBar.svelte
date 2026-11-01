<script lang="ts">
  import { app } from '../lib/state.svelte'
  import Icon from './Icon.svelte'
</script>

<header class="topbar">
  <div class="brand" aria-hidden="true"><Icon name="database" size={14} /></div>
  <div class="tabs" role="tablist">
    {#each app.tabs as tab (tab.tabId)}
      {@const active = tab.tabId === app.activeId}
      <div class="tab" class:active role="tab" aria-selected={active}>
        <button class="tab-label" onclick={() => (app.activeId = tab.tabId)} title={tab.name}>
          <span class="text">{tab.name}</span>
          {#if tab.dirty}<span class="dirty" aria-label="unsaved changes"></span>{/if}
        </button>
        <button class="close" onclick={() => app.close(tab.tabId)} aria-label="Close {tab.name}">
          <Icon name="x" size={13} />
        </button>
      </div>
    {/each}
    <button class="btn ghost icon sm open" onclick={app.open} aria-label="Open database" title="Open database">
      <Icon name="plus" size={15} />
    </button>
  </div>
</header>

<style>
  .topbar {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 40px;
    padding: 0 8px 0 12px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .brand {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    color: #fff;
    background: linear-gradient(145deg, color-mix(in srgb, var(--accent-solid) 70%, #fff), var(--accent-solid));
    box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.25);
    flex-shrink: 0;
  }
  .tabs {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tab {
    position: relative;
    display: flex;
    align-items: center;
    height: 28px;
    max-width: 220px;
    border-radius: 7px;
    color: var(--fg-muted);
    transition:
      background 0.12s,
      color 0.12s;
  }
  .tab:hover {
    background: var(--hover);
    color: var(--fg);
  }
  .tab.active {
    background: var(--raised);
    color: var(--fg);
    box-shadow:
      var(--shadow-sm),
      0 0 0 1px var(--border);
  }
  .tab-label {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    height: 100%;
    padding: 0 4px 0 12px;
    font-weight: 500;
  }
  .text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dirty {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent-solid);
    flex-shrink: 0;
  }
  .close {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin-right: 4px;
    border-radius: 5px;
    color: var(--fg-faint);
    opacity: 0;
    transition: opacity 0.12s;
  }
  .tab:hover .close,
  .tab.active .close,
  .close:focus-visible {
    opacity: 1;
  }
  .close:hover {
    background: var(--pressed);
    color: var(--fg);
  }
  .open {
    flex-shrink: 0;
  }
</style>
