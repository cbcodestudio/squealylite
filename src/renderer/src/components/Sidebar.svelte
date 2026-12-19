<script lang="ts">
  import type { SchemaObjectType } from '../../../shared/api'
  import { app, type Tab } from '../lib/state.svelte'
  import Icon, { type IconName } from './Icon.svelte'

  let { tab }: { tab: Tab } = $props()

  const groups: { type: SchemaObjectType; label: string; icon: IconName }[] = [
    { type: 'table', label: 'Tables', icon: 'table' },
    { type: 'view', label: 'Views', icon: 'view' },
    { type: 'index', label: 'Indexes', icon: 'index' },
    { type: 'trigger', label: 'Triggers', icon: 'trigger' }
  ]

  function formatBytes(n: number): string {
    if (n < 1024) return `${n} B`
    if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
    if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
    return `${(n / 1024 ** 3).toFixed(2)} GB`
  }

  let tableCount = $derived(tab.objects.filter((o) => o.type === 'table').length)
</script>

<nav class="sidebar" aria-label="Schema objects">
  <div class="db">
    <div class="db-name" title={tab.name}>{tab.name}</div>
    <div class="db-meta">
      {formatBytes(tab.sizeBytes)} · {tableCount} table{tableCount === 1 ? '' : 's'}{tab.dirty ? ' · unsaved' : ''}
    </div>
  </div>

  <div class="tools">
    <button class="item" class:selected={tab.mode === 'console'} onclick={app.openConsole}>
      <Icon name="terminal" />
      <span class="name">SQL console</span>
    </button>
    <button class="item" onclick={() => (app.importing = true)}>
      <Icon name="import" />
      <span class="name">Import CSV…</span>
    </button>
    <button class="item" onclick={app.exportDatabase} title="Write the schema and all rows as an SQL script">
      <Icon name="export" />
      <span class="name">Export as SQL…</span>
    </button>
  </div>

  {#each groups as group (group.type)}
    {@const items = tab.objects.filter((o) => o.type === group.type)}
    {#if items.length > 0 || group.type === 'table'}
      <section class="group">
        <header>
          <h2 class="label">{group.label}</h2>
          <span class="group-count">{items.length}</span>
          {#if group.type === 'table'}
            <button class="btn ghost icon sm add" onclick={app.newTable} title="New table" aria-label="New table">
              <Icon name="plus" size={14} />
            </button>
          {/if}
        </header>
        {#if items.length === 0}
          <p class="none">No tables yet</p>
        {/if}
        <ul>
          {#each items as obj (obj.name)}
            <li>
              <button
                class="item"
                class:selected={tab.mode === 'object' && tab.selected === obj.name}
                onclick={() => app.select(obj.name)}
                title={obj.name}
              >
                <Icon name={group.icon} />
                <span class="name">{obj.name}</span>
                {#if tab.counts[obj.name] !== undefined}
                  <span class="count">{tab.counts[obj.name].toLocaleString()}</span>
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/each}
</nav>

<style>
  .sidebar {
    width: 248px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
    overflow-y: auto;
    padding: 14px 8px 16px;
    background: var(--surface);
    border-right: 1px solid var(--border);
  }
  .db {
    padding: 0 8px;
  }
  .db-name {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .db-meta {
    margin-top: 2px;
    font-size: 12px;
    color: var(--fg-faint);
  }
  .tools {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .group header {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 4px 0 8px;
    margin-bottom: 2px;
  }
  .group-count {
    font-size: 11px;
    color: var(--fg-faint);
    font-variant-numeric: tabular-nums;
  }
  .add {
    margin-left: auto;
  }
  .none {
    padding: 2px 8px;
    color: var(--fg-faint);
    font-size: 12px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 28px;
    padding: 0 8px;
    border-radius: var(--radius);
    color: var(--fg-muted);
    text-align: left;
    transition:
      background 0.1s,
      color 0.1s;
  }
  .item:hover {
    background: var(--hover);
    color: var(--fg);
  }
  .item.selected {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .item.selected .name {
    color: var(--fg);
    font-weight: 500;
  }
  .name {
    flex: 1;
    min-width: 0;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    font-size: 11.5px;
    color: var(--fg-faint);
    font-variant-numeric: tabular-nums;
  }
</style>
