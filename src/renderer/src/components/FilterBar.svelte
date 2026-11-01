<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { ColumnInfo, Filter, FilterOp } from '../../../shared/api'
  import Icon from './Icon.svelte'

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
  <label class="search">
    <Icon name="search" size={14} />
    <input type="search" placeholder="Search all columns" bind:value={search} aria-label="Search" />
  </label>
  {#each filters as f, i (i)}
    <div class="chip">
      <select bind:value={f.column} aria-label="Filter column">
        {#each columns as c (c.name)}<option value={c.name}>{c.name}</option>{/each}
      </select>
      <select class="op" bind:value={f.op} aria-label="Filter operator">
        {#each ops as op (op)}<option value={op}>{op}</option>{/each}
      </select>
      {#if needsValue(f.op)}
        <input bind:value={f.value} placeholder={f.op === 'in' ? 'a, b, c' : 'value'} aria-label="Filter value" />
      {/if}
      <button class="remove" onclick={() => filters.splice(i, 1)} aria-label="Remove filter">
        <Icon name="x" size={13} />
      </button>
    </div>
  {/each}
  <button class="btn ghost sm" onclick={add} disabled={columns.length === 0}>
    <Icon name="filter" size={14} /> Add filter
  </button>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 0 16px 10px 20px;
  }
  .search {
    position: relative;
    display: flex;
    align-items: center;
    color: var(--fg-faint);
  }
  .search :global(svg) {
    position: absolute;
    left: 9px;
    pointer-events: none;
  }
  .search input {
    width: 240px;
    padding-left: 29px;
    background: var(--surface);
  }
  .search input:focus {
    background: var(--bg);
  }
  .chip {
    display: flex;
    align-items: center;
    gap: 2px;
    height: var(--control-h);
    padding: 0 2px;
    border-radius: var(--radius);
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent-solid) 22%, transparent);
  }
  .chip select,
  .chip input {
    height: 22px;
    border-color: transparent;
    background-color: transparent;
    font-size: 12px;
  }
  .chip select {
    padding: 0 20px 0 6px;
    background-position: right 4px center;
    font-weight: 500;
  }
  .chip .op {
    color: var(--accent);
    font-family: var(--mono);
  }
  .chip input {
    width: 120px;
    padding: 0 6px;
    background: var(--bg);
  }
  .remove {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 4px;
    color: var(--fg-muted);
  }
  .remove:hover {
    background: var(--pressed);
    color: var(--fg);
  }
  .actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 6px;
  }
</style>
