<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { ColumnInfo, Filter, FilterOp } from '../../../shared/api'

  let {
    columns,
    filters = $bindable(),
    search = $bindable(),
    actions
  }: { columns: ColumnInfo[]; filters: Filter[]; search: string; actions?: Snippet } = $props()

  const ops: FilterOp[] = ['=', '!=', '<', '<=', '>', '>=', 'like', 'not like', 'in', 'is null', 'is not null']
  const needsValue = (op: FilterOp) => op !== 'is null' && op !== 'is not null'

  function add() {
    filters.push({ column: columns[0]?.name ?? '', op: '=', value: '' })
  }
</script>

<div class="bar">
  <input class="search" type="search" placeholder="Search all columns…" bind:value={search} aria-label="Search" />
  {#each filters as f, i (i)}
    <div class="chip">
      <select bind:value={f.column} aria-label="Filter column">
        {#each columns as c (c.name)}<option value={c.name}>{c.name}</option>{/each}
      </select>
      <select bind:value={f.op} aria-label="Filter operator">
        {#each ops as op (op)}<option value={op}>{op}</option>{/each}
      </select>
      {#if needsValue(f.op)}
        <input
          bind:value={f.value}
          placeholder={f.op === 'in' ? 'a, b, c' : 'value'}
          aria-label="Filter value"
        />
      {/if}
      <button class="remove" onclick={() => filters.splice(i, 1)} aria-label="Remove filter">×</button>
    </div>
  {/each}
  <button onclick={add} disabled={columns.length === 0}>+ Filter</button>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
  }
  input,
  select {
    font: inherit;
    color: inherit;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 3px 6px;
  }
  .search {
    width: 220px;
  }
  .chip {
    display: flex;
    align-items: center;
    gap: 4px;
    background: var(--bg-alt);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 2px 2px 2px 4px;
  }
  .chip input {
    width: 120px;
  }
  .actions {
    margin-left: auto;
    display: flex;
    gap: 6px;
  }
  .remove {
    border: none;
    background: none;
    padding: 2px 6px;
    color: var(--fg-muted);
  }
</style>
