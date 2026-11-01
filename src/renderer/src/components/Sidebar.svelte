<script lang="ts">
  import type { SchemaObjectType } from '../../../shared/api'
  import { app, type Tab } from '../lib/state.svelte'

  let { tab }: { tab: Tab } = $props()

  const groups: { type: SchemaObjectType; label: string }[] = [
    { type: 'table', label: 'Tables' },
    { type: 'view', label: 'Views' },
    { type: 'index', label: 'Indexes' },
    { type: 'trigger', label: 'Triggers' }
  ]
</script>

<nav class="sidebar" aria-label="Schema objects">
  <button class="tool" class:selected={tab.mode === 'console'} onclick={app.openConsole}>
    <span class="name">SQL console</span>
  </button>
  <button class="tool" onclick={() => (app.importing = true)}>
    <span class="name">Import CSV…</span>
  </button>
  {#each groups as group (group.type)}
    {@const items = tab.objects.filter((o) => o.type === group.type)}
    {#if items.length > 0 || group.type === 'table'}
      <h2>
        {group.label} <span class="count">{items.length}</span>
        {#if group.type === 'table'}
          <button class="add" onclick={app.newTable} title="New table" aria-label="New table">+</button>
        {/if}
      </h2>
      <ul>
        {#each items as obj (obj.name)}
          <li>
            <button class:selected={tab.mode === 'object' && tab.selected === obj.name} onclick={() => app.select(obj.name)}>
              <span class="name">{obj.name}</span>
              {#if tab.counts[obj.name] !== undefined}
                <span class="count">{tab.counts[obj.name].toLocaleString()}</span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {/each}
</nav>

<style>
  .sidebar {
    width: 240px;
    flex-shrink: 0;
    overflow-y: auto;
    background: var(--bg-alt);
    border-right: 1px solid var(--border);
    padding: 8px 0;
  }
  h2 {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--fg-muted);
    margin: 10px 12px 4px;
  }
  .tool {
    font-weight: 600;
    margin-bottom: 4px;
  }
  h2 .add {
    display: inline;
    width: auto;
    float: right;
    padding: 0 4px;
    line-height: 1;
    font-size: 14px;
    color: var(--fg-muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  button {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    border: none;
    border-radius: 0;
    background: none;
    padding: 3px 12px;
    text-align: left;
  }
  button:hover {
    background: var(--bg-hover);
  }
  button.selected {
    background: var(--bg-active);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
</style>
