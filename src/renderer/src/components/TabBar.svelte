<script lang="ts">
  import { app } from '../lib/state.svelte'
  import Icon from './Icon.svelte'
  import squealy from '../assets/squealy.png'
</script>

<header class="topbar">
  <img class="brand" src={squealy} alt="" width="24" height="24" />
  <div class="tabs" role="tablist">
    {#each app.tabs as tab (tab.tabId)}
      {@const active = tab.tabId === app.activeId}
      <div class="tab" class:active role="tab" aria-selected={active}>
        <button class="tab-label" onclick={() => (app.activeId = tab.tabId)} title={tab.name}>
          <span class="text">{tab.name}</span>
          {#if tab.dirty}<span class="dirty" aria-label="unsaved changes"></span>{/if}
          {#key tab.reloads}
            {#if tab.reloads > 0}<span class="pulse" aria-hidden="true"></span>{/if}
          {/key}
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
    width: 24px;
    height: 24px;
    object-fit: contain;
    flex-shrink: 0;
    -webkit-user-drag: none;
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
  /* Another program changed the file and it was reloaded: a dot that ripples, then fades. */
  .pulse {
    position: relative;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent-solid);
    flex-shrink: 0;
    animation: pulse-fade 3.2s ease-out forwards;
  }
  .pulse::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: var(--accent-solid);
    animation: ripple 1.1s ease-out 2;
  }
  @keyframes ripple {
    to {
      transform: scale(3);
      opacity: 0;
    }
  }
  @keyframes pulse-fade {
    0%,
    70% {
      opacity: 1;
    }
    100% {
      opacity: 0;
      width: 0;
    }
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
