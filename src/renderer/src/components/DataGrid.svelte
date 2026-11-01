<script lang="ts">
  import { SvelteMap } from 'svelte/reactivity'
  import type { CellValue, Filter, Sort, TableInfo } from '../../../shared/api'
  import { displayValue } from '../../../shared/sql'
  import { app } from '../lib/state.svelte'
  import FilterBar from './FilterBar.svelte'

  let { tabId, table }: { tabId: string; table: string } = $props()

  const ROW_H = 26
  const HEADER_H = 28
  const PAGE = 200
  const MAX_CACHED_PAGES = 40
  const OVERSCAN = 10
  // Browsers cap element heights (~33M px in Chromium); beyond this the scrollbar is scaled.
  const MAX_SCROLL_PX = 8_000_000
  const ROWNUM_W = 64

  let info = $state<TableInfo | null>(null)
  let total = $state(0)
  let filters = $state<Filter[]>([])
  let sort = $state<Sort[]>([])
  let search = $state('')
  let widths = $state<number[]>([])
  let elapsedMs = $state<number | null>(null)
  let selected = $state<{ row: number; col: number } | null>(null)

  const pages = new SvelteMap<number, CellValue[][]>()
  const inflight = new Set<string>()
  let generation = $state(0)

  let scroller = $state<HTMLDivElement>()
  let scrollTop = $state(0)
  let viewH = $state(0)

  let bodyH = $derived(Math.max(0, viewH - HEADER_H))
  let virtualH = $derived(total * ROW_H)
  let spacerH = $derived(Math.min(virtualH, MAX_SCROLL_PX))
  let scale = $derived(virtualH > spacerH && spacerH > bodyH ? (virtualH - bodyH) / (spacerH - bodyH) : 1)
  let first = $derived(Math.max(0, Math.floor((scrollTop * scale) / ROW_H) - OVERSCAN))
  let last = $derived(Math.min(total, Math.ceil((scrollTop * scale + bodyH) / ROW_H) + OVERSCAN))
  let visible = $derived(Array.from({ length: Math.max(0, last - first) }, (_, k) => first + k))
  let totalW = $derived(ROWNUM_W + widths.reduce((a, b) => a + b, 0))
  let offset = $derived(info?.rowidAlias ? 1 : 0)

  /** Only filters that are complete enough to run. */
  let activeFilters = $derived(
    filters.filter((f) => f.op === 'is null' || f.op === 'is not null' || (f.value ?? '').trim() !== '')
  )
  let queryKey = $derived(JSON.stringify({ f: activeFilters, s: sort, q: search.trim() }))

  function query() {
    return { table, filters: $state.snapshot(activeFilters), sort: $state.snapshot(sort), search: search.trim() }
  }

  $effect(() => {
    void app.run(async () => {
      const t = await window.api.db(tabId, 'tableInfo', { table })
      widths = t.columns.map((c) => Math.min(260, Math.max(90, c.name.length * 8 + 40)))
      info = t
    })
  })

  // Re-count and drop cached pages whenever the query changes (debounced for typing).
  $effect(() => {
    if (!info) return
    void queryKey
    const timer = setTimeout(() => {
      const gen = ++generation
      pages.clear()
      inflight.clear()
      selected = null
      if (scroller) scroller.scrollTop = 0
      void app.run(async () => {
        const n = await window.api.db(tabId, 'countRows', query())
        if (gen === generation) total = n
      })
    }, 150)
    return () => clearTimeout(timer)
  })

  // Fetch any pages covering the visible window.
  $effect(() => {
    if (!info || last <= first) return
    const gen = generation
    for (let p = Math.floor(first / PAGE); p <= Math.floor((last - 1) / PAGE); p++) {
      const key = `${gen}:${p}`
      if (pages.has(p) || inflight.has(key)) continue
      inflight.add(key)
      const started = performance.now()
      void app.run(async () => {
        const { rows } = await window.api.db(tabId, 'queryRows', { ...query(), offset: p * PAGE, limit: PAGE })
        inflight.delete(key)
        if (gen !== generation) return
        elapsedMs = Math.round(performance.now() - started)
        pages.set(p, rows)
        evictFarPages(p)
      })
    }
  })

  function evictFarPages(current: number) {
    if (pages.size <= MAX_CACHED_PAGES) return
    const far = [...pages.keys()].sort((a, b) => Math.abs(b - current) - Math.abs(a - current))
    for (const p of far.slice(0, pages.size - MAX_CACHED_PAGES)) pages.delete(p)
  }

  function rowAt(i: number): CellValue[] | undefined {
    return pages.get(Math.floor(i / PAGE))?.[i % PAGE]
  }

  function rowTop(i: number): number {
    return scrollTop + i * ROW_H - scrollTop * scale
  }

  function toggleSort(column: string, multi: boolean) {
    const i = sort.findIndex((s) => s.column === column)
    const current = sort[i]
    const next: Sort | null = !current ? { column, desc: false } : !current.desc ? { column, desc: true } : null
    if (multi) {
      if (i === -1) sort.push(next!)
      else if (next) sort[i] = next
      else sort.splice(i, 1)
    } else {
      sort = next ? [next] : []
    }
  }

  function startResize(e: PointerEvent, col: number) {
    e.preventDefault()
    e.stopPropagation()
    const handle = e.currentTarget as HTMLElement
    const startX = e.clientX
    const startW = widths[col]
    handle.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => (widths[col] = Math.max(40, startW + ev.clientX - startX))
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  }

  function onKeydown(e: KeyboardEvent) {
    if (!selected) return
    if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
      const v = rowAt(selected.row)?.[selected.col + offset]
      if (v !== undefined) void navigator.clipboard.writeText(v === null ? '' : displayValue(v))
      e.preventDefault()
    }
  }

  function cellClass(v: CellValue | undefined): string {
    if (v === null) return 'null'
    if (typeof v === 'number' || (typeof v === 'object' && v?.$t === 'int')) return 'num'
    if (typeof v === 'object' && v?.$t === 'blob') return 'blob'
    return ''
  }

  function cellText(v: CellValue | undefined): string {
    if (v === undefined) return ''
    const s = displayValue(v)
    return typeof v === 'string' && s.length > 500 ? s.slice(0, 500) + '…' : s
  }
</script>

{#if info}
  <FilterBar columns={info.columns} bind:filters bind:search />
  <div
    class="scroller"
    bind:this={scroller}
    bind:clientHeight={viewH}
    onscroll={() => (scrollTop = scroller!.scrollTop)}
    onkeydown={onKeydown}
    tabindex="0"
    role="grid"
    aria-rowcount={total}
    aria-colcount={info.columns.length}
  >
    <div class="header" style:width="{totalW}px" style:height="{HEADER_H}px" role="row">
      <div class="cell rownum" style:width="{ROWNUM_W}px"></div>
      {#each info.columns as c, ci (c.name)}
        {@const s = sort.findIndex((x) => x.column === c.name)}
        <div class="cell head" style:width="{widths[ci]}px" role="columnheader">
          <button
            class="sort"
            onclick={(e) => toggleSort(c.name, e.shiftKey)}
            title="{c.type || 'no type'}{c.pk ? ' · primary key' : ''}{c.notNull ? ' · not null' : ''}"
          >
            {#if c.pk}<span class="pk" title="primary key">PK</span>{/if}
            <span class="name">{c.name}</span>
            {#if s !== -1}
              <span class="dir">{sort[s].desc ? '▼' : '▲'}{sort.length > 1 ? s + 1 : ''}</span>
            {/if}
          </button>
          <span
            class="resize"
            role="separator"
            aria-orientation="vertical"
            onpointerdown={(e) => startResize(e, ci)}
          ></span>
        </div>
      {/each}
    </div>
    <div class="body" style:height="{spacerH}px" style:width="{totalW}px">
      {#each visible as i (i)}
        {@const row = rowAt(i)}
        <div class="row" class:odd={i % 2 === 1} style:top="{rowTop(i)}px" role="row">
          <div class="cell rownum" style:width="{ROWNUM_W}px">{(i + 1).toLocaleString()}</div>
          {#each info.columns as _c, ci (ci)}
            {@const v = row?.[ci + offset]}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              class="cell {cellClass(v)}"
              class:selected={selected?.row === i && selected?.col === ci}
              style:width="{widths[ci]}px"
              role="gridcell"
              tabindex="-1"
              onclick={() => (selected = { row: i, col: ci })}
            >
              {cellText(v)}
            </div>
          {/each}
        </div>
      {/each}
    </div>
  </div>
  <footer class="status">
    {total.toLocaleString()} rows{activeFilters.length > 0 || search.trim() ? ' (filtered)' : ''}
    {#if info.kind === 'view'}· read-only view{/if}
    {#if elapsedMs !== null}<span class="time">{elapsedMs} ms</span>{/if}
  </footer>
{/if}

<style>
  .scroller {
    flex: 1;
    min-height: 0;
    overflow: auto;
    position: relative;
    outline: none;
    font-variant-numeric: tabular-nums;
  }
  .header {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    background: var(--bg-alt);
    border-bottom: 1px solid var(--border);
  }
  .body {
    position: relative;
  }
  .row {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    height: 26px;
  }
  .row.odd {
    background: color-mix(in srgb, var(--bg-alt) 50%, transparent);
  }
  .cell {
    flex-shrink: 0;
    padding: 0 8px;
    line-height: 26px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border-right: 1px solid var(--border);
    font-family: var(--mono);
    font-size: 12px;
  }
  .cell.selected {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .rownum {
    position: sticky;
    left: 0;
    z-index: 1;
    background: var(--bg-alt);
    color: var(--fg-muted);
    text-align: right;
  }
  .head {
    position: relative;
    padding: 0;
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
  }
  .sort {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    height: 100%;
    padding: 0 8px;
    border: none;
    border-radius: 0;
    background: none;
    text-align: left;
  }
  .sort .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pk {
    font-size: 9px;
    font-weight: 700;
    color: var(--accent);
    border: 1px solid currentColor;
    border-radius: 3px;
    padding: 0 3px;
    line-height: 14px;
  }
  .dir {
    margin-left: auto;
    color: var(--accent);
    font-size: 10px;
  }
  .resize {
    position: absolute;
    right: -3px;
    top: 0;
    bottom: 0;
    width: 6px;
    cursor: col-resize;
    z-index: 1;
  }
  .num {
    text-align: right;
  }
  .null {
    color: var(--fg-muted);
    font-style: italic;
  }
  .blob {
    color: var(--fg-muted);
  }
  .status {
    display: flex;
    gap: 6px;
    padding: 4px 12px;
    border-top: 1px solid var(--border);
    background: var(--bg-alt);
    color: var(--fg-muted);
    font-size: 12px;
  }
  .time {
    margin-left: auto;
  }
</style>
