<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
  import type { CellValue, ColumnInfo, ExportFormat, Filter, RowKey, Sort, TableInfo } from '../../../shared/api'
  import { displayValue, editText, parseInput } from '../../../shared/sql'
  import { isEditable, rowKey } from '../../../shared/rows'
  import { app } from '../lib/state.svelte'
  import FilterBar from './FilterBar.svelte'
  import Icon from './Icon.svelte'

  let { tabId, table, version, reloads }: { tabId: string; table: string; version: number; reloads: number } = $props()

  const ROW_H = 28
  const HEADER_H = 32
  const PAGE = 200
  const MAX_CACHED_PAGES = 40
  const OVERSCAN = 10
  // Browsers cap element heights (~33M px in Chromium); beyond this the scrollbar is scaled.
  const MAX_SCROLL_PX = 8_000_000
  const ROWNUM_W = 56
  const MAX_ROW_SELECTION = 100_000

  let info = $state<TableInfo | null>(null)
  let total = $state(0)
  let filters = $state<Filter[]>([])
  let sort = $state<Sort[]>([])
  let search = $state('')
  let widths = $state<number[]>([])
  let elapsedMs = $state<number | null>(null)
  /** Column widths have been fitted to data (or the user resized one), so leave them alone. */
  let autosized = false
  /** The row count has arrived at least once (so an empty grid really is empty). */
  let counted = $state(false)

  /** The focused cell. */
  let selected = $state<{ row: number; col: number } | null>(null)
  /** Whole rows selected via the row-number gutter. */
  const selectedRows = new SvelteSet<number>()
  let anchorRow = 0
  let editing = $state<{ row: number; col: number; text: string; original: CellValue } | null>(null)
  let scrollToEndAfterReload = false

  const pages = new SvelteMap<number, CellValue[][]>()
  /** Pages from before the last data reload, shown until fresh ones arrive to avoid flicker. */
  let stalePages = new Map<number, CellValue[][]>()
  const inflight = new Set<string>()
  let generation = $state(0)

  // After another program changes the file, cells that changed (and new rows) flash briefly.
  const FLASH_MS = 1800
  /** `${row}:${col}`, or `${row}:*` for a new row. */
  const flashing = new SvelteSet<string>()
  /**
   * Rows cached before the reload, by identity; the generation whose pages are
   * compared with them; and which pages were cached (only those are compared, so
   * rows scrolled to later don't count as new).
   */
  let previous: { gen: number; rows: Map<string, CellValue[]>; pages: Set<number> } | null = null
  let flashTimer: ReturnType<typeof setTimeout> | undefined

  /** Identity of a row across reloads: rowid or primary key, else its position. */
  function identity(row: CellValue[], index: number): string {
    const key = info ? rowKey(info, row) : null
    return key ? JSON.stringify(key) : `#${index}`
  }

  const sameValue = (a: CellValue | undefined, b: CellValue | undefined) =>
    a === b || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b))

  function rememberRows(gen: number) {
    const rows = new Map<string, CellValue[]>()
    for (const [p, page] of pages) page.forEach((r, k) => rows.set(identity(r, p * PAGE + k), r))
    previous = { gen, rows, pages: new Set(pages.keys()) }
    // Pages that arrive later (scrolling) aren't compared.
    clearTimeout(flashTimer)
    flashTimer = setTimeout(endFlash, FLASH_MS)
  }

  function endFlash() {
    flashing.clear()
    previous = null
  }

  function flashChanges(p: number, rows: CellValue[][]) {
    if (!info || !previous || !previous.pages.has(p)) return
    rows.forEach((row, k) => {
      const i = p * PAGE + k
      const old = previous!.rows.get(identity(row, i))
      if (!old) {
        flashing.add(`${i}:*`)
        return
      }
      info!.columns.forEach((_c, ci) => {
        if (!sameValue(old[ci + offset], row[ci + offset])) {
          flashing.add(`${i}:${ci}`)
        }
      })
    })
  }

  const isFlashing = (i: number, ci: number) => flashing.has(`${i}:${ci}`) || flashing.has(`${i}:*`)

  let scroller = $state<HTMLDivElement>()
  let editor = $state<HTMLTextAreaElement>()
  let scrollTop = $state(0)
  let viewH = $state(0)

  let bodyH = $derived(Math.max(0, viewH - HEADER_H))
  let virtualH = $derived(total * ROW_H)
  let spacerH = $derived(Math.min(virtualH, MAX_SCROLL_PX))
  let scale = $derived(virtualH > spacerH && spacerH > bodyH ? (virtualH - bodyH) / (spacerH - bodyH) : 1)
  let first = $derived(Math.max(0, Math.floor((scrollTop * scale) / ROW_H) - OVERSCAN))
  let last = $derived(Math.min(total, Math.ceil((scrollTop * scale + bodyH) / ROW_H) + OVERSCAN))
  let visible = $derived(Array.from({ length: Math.max(0, last - first) }, (_, k) => first + k))
  /** Left edge of each column, for positioning the editor. */
  let lefts = $derived.by(() => {
    let x = ROWNUM_W
    return widths.map((w) => (x += w) - w)
  })
  let totalW = $derived(ROWNUM_W + widths.reduce((a, b) => a + b, 0))
  let offset = $derived(info?.rowidAlias ? 1 : 0)
  let editable = $derived(info !== null && isEditable(info))

  /** Only filters that are complete enough to run. */
  let activeFilters = $derived(
    filters.filter((f) => f.op === 'is null' || f.op === 'is not null' || (f.value ?? '').trim() !== '')
  )
  let queryKey = $derived(JSON.stringify({ f: activeFilters, s: sort, q: search.trim() }))

  function query() {
    return { table, filters: $state.snapshot(activeFilters), sort: $state.snapshot(sort), search: search.trim() }
  }

  async function loadInfo() {
    const t = await window.api.db(tabId, 'tableInfo', { table })
    const shape = (x: TableInfo | null) => JSON.stringify(x?.columns.map((c) => c.name))
    if (shape(t) !== shape(info)) {
      widths = t.columns.map(headerWidth)
      autosized = false
    }
    info = t
  }

  $effect(() => {
    untrack(() => void app.run(loadInfo))
  })

  /** Drop cached pages and re-count. `keepView` keeps the scroll position and selection (after an edit). */
  async function reload(keepView: boolean) {
    const gen = ++generation
    stalePages = keepView ? new Map(pages) : new Map()
    pages.clear()
    inflight.clear()
    if (!keepView) {
      selected = null
      selectedRows.clear()
      if (scroller) scroller.scrollTop = 0
    }
    const n = await window.api.db(tabId, 'countRows', query())
    if (gen !== generation) return
    total = n
    counted = true
    if (selected && selected.row >= n) selected = n > 0 ? { ...selected, row: n - 1 } : null
    for (const r of selectedRows) if (r >= n) selectedRows.delete(r)
    if (scrollToEndAfterReload) {
      scrollToEndAfterReload = false
      if (n > 0) {
        selected = { row: n - 1, col: 0 }
        await tick()
        ensureVisible(n - 1)
      }
    }
  }

  // Query changed: start over from the top (debounced for typing).
  $effect(() => {
    if (!info) return
    void queryKey
    const timer = setTimeout(() => void app.run(() => reload(false)), 150)
    return () => clearTimeout(timer)
  })

  // Data changed (edit, undo, redo, or another program): reload in place.
  let seenVersion = untrack(() => version)
  let seenReloads = untrack(() => reloads)
  $effect(() => {
    if (version === seenVersion) return
    seenVersion = version
    const fromDisk = reloads !== seenReloads
    seenReloads = reloads
    untrack(() =>
      void app.run(async () => {
        endFlash()
        await loadInfo()
        // The cached pages still hold the old rows; reload() starts generation + 1.
        if (fromDisk) rememberRows(generation + 1)
        await reload(true)
      })
    )
  })

  // Fetch any pages covering the visible window.
  $effect(() => {
    if (!info || last <= first) return
    const gen = generation
    for (let p = Math.floor(first / PAGE); p <= Math.floor((last - 1) / PAGE); p++) void fetchPage(p, gen)
  })

  async function fetchPage(p: number, gen: number): Promise<void> {
    const key = `${gen}:${p}`
    if (pages.has(p) || inflight.has(key)) return
    inflight.add(key)
    const started = performance.now()
    await app.run(async () => {
      const { rows } = await window.api.db(tabId, 'queryRows', { ...query(), offset: p * PAGE, limit: PAGE })
      inflight.delete(key)
      if (gen !== generation) return
      elapsedMs = Math.round(performance.now() - started)
      pages.set(p, rows)
      if (previous?.gen === gen) flashChanges(p, rows)
      evictFarPages(p)
      if (p === 0 && !autosized) fitColumns(rows)
    })
  }

  const CHAR_W = 7.3
  const headerWidth = (c: ColumnInfo) =>
    Math.min(320, Math.max(80, Math.ceil(c.name.length * 7.5 + c.type.length * 6.5 + (c.pk ? 18 : 0) + 44)))

  /** Widen columns to fit the first rows' values, within limits. */
  function fitColumns(rows: CellValue[][]) {
    if (!info) return
    autosized = true
    widths = info.columns.map((c, ci) => {
      const longest = Math.max(0, ...rows.slice(0, 100).map((r) => cellText(r[ci + offset]).length))
      return Math.max(headerWidth(c), Math.min(360, Math.ceil(longest * CHAR_W + 24)))
    })
  }

  function evictFarPages(current: number) {
    if (pages.size <= MAX_CACHED_PAGES) return
    const far = [...pages.keys()].sort((a, b) => Math.abs(b - current) - Math.abs(a - current))
    for (const p of far.slice(0, pages.size - MAX_CACHED_PAGES)) pages.delete(p)
  }

  function rowAt(i: number): CellValue[] | undefined {
    const p = Math.floor(i / PAGE)
    return (pages.get(p) ?? stalePages.get(p))?.[i % PAGE]
  }

  /** Row data for rows that may not be loaded yet (e.g. a large selection). */
  async function rowsFor(indices: number[]): Promise<CellValue[][]> {
    const gen = generation
    const needed = [...new Set(indices.map((i) => Math.floor(i / PAGE)))].filter((p) => !pages.has(p))
    for (const p of needed) await fetchPage(p, gen)
    return indices.map((i) => pages.get(Math.floor(i / PAGE))?.[i % PAGE]).filter((r) => r !== undefined)
  }

  function rowTop(i: number): number {
    return scrollTop + i * ROW_H - scrollTop * scale
  }

  function ensureVisible(row: number) {
    if (!scroller) return
    const y = row * ROW_H
    const top = scrollTop * scale
    if (y < top) scroller.scrollTop = y / scale
    else if (y + ROW_H > top + bodyH) scroller.scrollTop = (y + ROW_H - bodyH) / scale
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
    autosized = true
    const move = (ev: PointerEvent) => (widths[col] = Math.max(40, startW + ev.clientX - startX))
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  }

  // --- Selection -------------------------------------------------------------

  function selectCell(row: number, col: number) {
    selected = { row, col }
    selectedRows.clear()
    ensureVisible(row)
  }

  function clickRowNumber(e: MouseEvent, row: number) {
    if (e.shiftKey) {
      const [a, b] = [Math.min(anchorRow, row), Math.max(anchorRow, row)]
      if (b - a >= MAX_ROW_SELECTION) {
        app.error = `Select at most ${MAX_ROW_SELECTION.toLocaleString()} rows at once`
        return
      }
      selectedRows.clear()
      for (let r = a; r <= b; r++) selectedRows.add(r)
    } else if (e.ctrlKey || e.metaKey) {
      if (selectedRows.has(row)) selectedRows.delete(row)
      else selectedRows.add(row)
      anchorRow = row
    } else {
      selectedRows.clear()
      selectedRows.add(row)
      anchorRow = row
    }
    selected = { row, col: selected?.col ?? 0 }
  }

  /** Rows an action applies to: the gutter selection, or the focused cell's row. */
  function targetRows(): number[] {
    if (selectedRows.size > 0) return [...selectedRows].sort((a, b) => a - b)
    return selected ? [selected.row] : []
  }

  // --- Editing -----------------------------------------------------------------

  async function startEdit(initial?: string) {
    if (!selected || !info || !editable) return
    const col = info.columns[selected.col]
    const v = rowAt(selected.row)?.[selected.col + offset]
    if (v === undefined || col.generated) return
    if (typeof v === 'object' && v?.$t === 'blob') {
      app.error = 'BLOB values cannot be edited in the grid yet'
      return
    }
    editing = { ...selected, text: initial ?? editText(v), original: v }
    await tick()
    editor?.focus()
    if (initial === undefined) editor?.select()
  }

  async function commitEdit(move?: 'down' | 'right' | 'left') {
    if (!editing || !info) return
    const { row, col, text, original } = editing
    editing = null
    const unchanged = text === editText(original) && !(original === null && text !== '')
    if (!unchanged) {
      const r = rowAt(row)
      const key = r && rowKey(info, r)
      if (key) {
        const value = parseInput(text, info.columns[col].type)
        await app.mutate((id) => window.api.db(id, 'updateCell', { table, key, column: info!.columns[col].name, value }))
      }
    }
    if (move === 'down') selectCell(Math.min(total - 1, row + 1), col)
    else if (move === 'right') selectCell(row, Math.min(info.columns.length - 1, col + 1))
    else if (move === 'left') selectCell(row, Math.max(0, col - 1))
    scroller?.focus()
  }

  function cancelEdit() {
    editing = null
    scroller?.focus()
  }

  function onEditorKeydown(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') cancelEdit()
    else if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      void commitEdit('down')
    } else if (e.key === 'Tab') {
      e.preventDefault()
      void commitEdit(e.shiftKey ? 'left' : 'right')
    }
  }

  async function setNull() {
    if (!selected || !info) return
    const r = rowAt(selected.row)
    const key = r && rowKey(info, r)
    const col = info.columns[selected.col]
    if (!key || col.generated) return
    await app.mutate((id) => window.api.db(id, 'updateCell', { table, key, column: col.name, value: null }))
  }

  async function insertRow() {
    // New rows land at the end in rowid order; jump there once the reload finishes.
    scrollToEndAfterReload = sort.length === 0
    await app.mutate((id) => window.api.db(id, 'insertRow', { table }))
  }

  async function deleteSelectedRows() {
    if (!info) return
    const rows = await rowsFor(targetRows())
    const keys = rows.map((r) => rowKey(info!, r)).filter((k): k is RowKey => k !== null)
    if (keys.length === 0) return
    if (await app.mutate((id) => window.api.db(id, 'deleteRows', { table, keys }))) selectedRows.clear()
  }

  async function copySelection() {
    if (!info || !selected) return
    let text: string
    if (selectedRows.size > 0) {
      const rows = await rowsFor(targetRows())
      text = rows.map((r) => r.slice(offset).map((v) => (v === null ? '' : displayValue(v))).join('\t')).join('\n')
    } else {
      const v = rowAt(selected.row)?.[selected.col + offset]
      if (v === undefined) return
      text = v === null ? '' : displayValue(v)
    }
    await navigator.clipboard.writeText(text)
  }

  function onKeydown(e: KeyboardEvent) {
    if (!info || editing) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key === 'c') {
      e.preventDefault()
      void copySelection()
      return
    }
    if (!selected) {
      if (e.key.startsWith('Arrow') && total > 0) selectCell(0, 0)
      return
    }
    const { row, col } = selected
    const lastCol = info.columns.length - 1
    const pageRows = Math.max(1, Math.floor(bodyH / ROW_H) - 1)
    const moves: Record<string, () => void> = {
      ArrowDown: () => selectCell(Math.min(total - 1, row + 1), col),
      ArrowUp: () => selectCell(Math.max(0, row - 1), col),
      ArrowRight: () => selectCell(row, Math.min(lastCol, col + 1)),
      ArrowLeft: () => selectCell(row, Math.max(0, col - 1)),
      PageDown: () => selectCell(Math.min(total - 1, row + pageRows), col),
      PageUp: () => selectCell(Math.max(0, row - pageRows), col),
      Home: () => (mod ? selectCell(0, col) : selectCell(row, 0)),
      End: () => (mod ? selectCell(total - 1, col) : selectCell(row, lastCol)),
      Tab: () => selectCell(row, e.shiftKey ? Math.max(0, col - 1) : Math.min(lastCol, col + 1))
    }
    if (moves[e.key]) {
      e.preventDefault()
      moves[e.key]()
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault()
      void startEdit()
    } else if (e.key === 'Escape') {
      selectedRows.clear()
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedRows.size > 0 && editable) {
      e.preventDefault()
      void deleteSelectedRows()
    } else if (e.key.length === 1 && !mod && !e.altKey && editable) {
      // Typing starts editing with that character, like a spreadsheet.
      e.preventDefault()
      void startEdit(e.key)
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

{#snippet actions()}
  <select
    class="export"
    value=""
    onchange={(e) => {
      const format = e.currentTarget.value as ExportFormat
      e.currentTarget.value = ''
      if (format) app.exportRows({ kind: 'table', query: query() }, format, table)
    }}
    aria-label="Export rows"
    title="Export the rows shown (with current filters and sort)"
  >
    <option value="">Export</option>
    <option value="csv">CSV</option>
    <option value="json">JSON</option>
    {#if info?.kind === 'table'}<option value="sql">SQL</option>{/if}
  </select>
  {#if editable}
    <span class="divider"></span>
    <button class="btn ghost sm" onclick={setNull} disabled={!selected || selectedRows.size > 0} title="Set the selected cell to NULL">
      <Icon name="null" size={14} /> Set NULL
    </button>
    <button
      class="btn ghost sm"
      onclick={deleteSelectedRows}
      disabled={!selected && selectedRows.size === 0}
      title="Delete selected rows (Delete)"
    >
      <Icon name="trash" size={14} /> Delete {selectedRows.size > 1 ? `${selectedRows.size} rows` : 'row'}
    </button>
    <button class="btn sm" onclick={insertRow} title="Insert a row of default values">
      <Icon name="plus" size={14} /> Add row
    </button>
  {/if}
{/snippet}

{#if info}
  <FilterBar columns={info.columns} bind:filters bind:search {actions} />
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
      <div class="cell rownum corner" style:width="{ROWNUM_W}px"></div>
      {#each info.columns as c, ci (c.name)}
        {@const s = sort.findIndex((x) => x.column === c.name)}
        <div class="cell head" class:sorted={s !== -1} style:width="{widths[ci]}px" role="columnheader">
          <button
            class="sort"
            onclick={(e) => toggleSort(c.name, e.shiftKey)}
            title="{c.type || 'no type'}{c.pk ? ' · primary key' : ''}{c.notNull ? ' · not null' : ''}{c.generated ? ' · generated' : ''} — click to sort, shift-click to add"
          >
            {#if c.pk}<span class="pk" title="primary key"><Icon name="key" size={12} /></span>{/if}
            <span class="name">{c.name}</span>
            {#if c.type}<span class="type">{c.type}</span>{/if}
            {#if s !== -1}
              <span class="dir">
                <Icon name={sort[s].desc ? 'chevron-down' : 'chevron-up'} size={13} />{sort.length > 1 ? s + 1 : ''}
              </span>
            {/if}
          </button>
          <span class="resize" role="separator" aria-orientation="vertical" onpointerdown={(e) => startResize(e, ci)}></span>
        </div>
      {/each}
    </div>
    <div class="body" style:height="{spacerH}px" style:width="{totalW}px">
      {#each visible as i (i)}
        {@const row = rowAt(i)}
        <div
          class="row"
          class:odd={i % 2 === 1}
          class:picked={selectedRows.has(i)}
          style:top="{rowTop(i)}px"
          role="row"
          aria-selected={selectedRows.has(i)}
        >
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <div class="cell rownum" style:width="{ROWNUM_W}px" role="rowheader" tabindex="-1" onclick={(e) => clickRowNumber(e, i)}>
            {(i + 1).toLocaleString()}
          </div>
          {#each info.columns as _c, ci (ci)}
            {@const v = row?.[ci + offset]}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              class="cell {cellClass(v)}"
              class:selected={selected?.row === i && selected?.col === ci}
              class:fresh={isFlashing(i, ci)}
              style:width="{widths[ci]}px"
              role="gridcell"
              tabindex="-1"
              onclick={() => selectCell(i, ci)}
              ondblclick={() => startEdit()}
            >
              {cellText(v)}
            </div>
          {/each}
        </div>
      {/each}
      {#if editing}
        <textarea
          class="editor"
          class:multiline={editing.text.includes('\n')}
          bind:this={editor}
          bind:value={editing.text}
          style:top="{rowTop(editing.row)}px"
          style:left="{lefts[editing.col]}px"
          style:width="{Math.max(widths[editing.col], 220)}px"
          placeholder={editing.original === null ? 'NULL' : ''}
          onkeydown={onEditorKeydown}
          onblur={() => commitEdit()}
          aria-label="Edit {info.columns[editing.col].name}"
        ></textarea>
      {/if}
    </div>
    {#if counted && total === 0}
      <div class="empty">
        {#if activeFilters.length > 0 || search.trim()}
          No rows match the current search and filters
        {:else}
          This {info.kind} has no rows{editable ? ' yet' : ''}
        {/if}
      </div>
    {/if}
  </div>
  <footer class="status">
    <span>{total.toLocaleString()} rows{activeFilters.length > 0 || search.trim() ? ' (filtered)' : ''}</span>
    {#if selectedRows.size > 1}<span>{selectedRows.size.toLocaleString()} selected</span>{/if}
    {#if info.kind === 'view'}<span>Read-only view</span>{:else if !editable}<span>Read-only (no rowid or primary key)</span>{/if}
    {#if elapsedMs !== null}<span class="time">{elapsedMs} ms</span>{/if}
  </footer>
{/if}

<style>
  .divider {
    width: 1px;
    height: 18px;
    margin: 0 4px;
    background: var(--border-strong);
  }
  .export {
    height: 24px;
    font-size: 12px;
    font-weight: 500;
    padding-left: 8px;
    background-color: var(--raised);
    box-shadow: var(--shadow-sm);
  }
  .scroller {
    flex: 1;
    min-height: 0;
    overflow: auto;
    position: relative;
    outline: none;
    border-top: 1px solid var(--border);
    font-variant-numeric: tabular-nums;
  }
  .scroller:focus-visible {
    box-shadow: none;
  }
  .header {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    background: var(--surface);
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
    height: 28px;
  }
  .row.odd {
    background: color-mix(in srgb, var(--surface) 55%, transparent);
  }
  .row:hover {
    background: var(--hover);
  }
  .row.picked {
    background: var(--accent-soft);
  }
  .cell {
    flex-shrink: 0;
    padding: 0 10px;
    line-height: 28px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border-right: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
    font-family: var(--mono);
    font-size: 12px;
  }
  /* Changed by another program: a soft highlight that fades out. */
  .cell.fresh {
    animation: fresh 1.8s ease-out;
  }
  @keyframes fresh {
    0%,
    25% {
      background: color-mix(in srgb, var(--accent-solid) 22%, transparent);
    }
    100% {
      background: transparent;
    }
  }
  .cell.selected {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 2px var(--accent-solid);
    border-radius: 2px;
  }
  .rownum {
    position: sticky;
    left: 0;
    z-index: 1;
    padding: 0 10px 0 0;
    background: var(--bg);
    border-right: 1px solid var(--border);
    color: var(--fg-faint);
    font-family: var(--font);
    font-size: 11px;
    text-align: right;
    cursor: default;
    user-select: none;
  }
  .row.picked .rownum {
    color: var(--accent);
    font-weight: 600;
    background: color-mix(in srgb, var(--accent-solid) 9%, var(--bg));
  }
  .corner {
    background: var(--surface);
  }
  .head {
    position: relative;
    padding: 0;
    line-height: normal;
    border-right-color: var(--border);
  }
  .sort {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 100%;
    padding: 0 10px;
    font: 600 12px var(--font);
    color: var(--fg);
    text-align: left;
  }
  .sort:hover {
    background: var(--hover);
  }
  .sort .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .type {
    font: 500 10px var(--font);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--fg-faint);
    white-space: nowrap;
  }
  .pk {
    color: #d29922;
  }
  .dir {
    display: flex;
    align-items: center;
    margin-left: auto;
    color: var(--accent);
    font-size: 10px;
    font-weight: 700;
  }
  .head.sorted {
    background: var(--accent-soft);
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
  .resize:hover {
    background: var(--accent-solid);
    opacity: 0.5;
  }
  .num {
    text-align: right;
  }
  .null {
    font: 600 10px/28px var(--font);
    letter-spacing: 0.07em;
    color: var(--fg-faint);
  }
  .blob {
    color: var(--fg-muted);
    font-style: italic;
  }
  .editor {
    position: absolute;
    z-index: 3;
    height: 28px;
    margin: 0;
    padding: 5px 9px;
    resize: none;
    overflow: hidden;
    font-family: var(--mono);
    font-size: 12px;
    line-height: 16px;
    border: 2px solid var(--accent-solid);
    border-radius: 3px;
    box-shadow:
      0 0 0 4px var(--accent-ring),
      var(--shadow-md);
  }
  .editor:focus {
    border-color: var(--accent-solid);
  }
  .editor.multiline {
    overflow: auto;
    height: 132px;
    resize: vertical;
  }
  .empty {
    position: absolute;
    inset: 32px 0 0;
    display: grid;
    place-items: center;
    color: var(--fg-faint);
    pointer-events: none;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 28px;
    padding: 0 16px 0 20px;
    border-top: 1px solid var(--border);
    background: var(--surface);
    color: var(--fg-muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .status span + span:not(.time)::before {
    content: '';
    display: inline-block;
    width: 3px;
    height: 3px;
    margin: 0 10px 2px -4px;
    border-radius: 50%;
    background: var(--fg-faint);
  }
  .time {
    margin-left: auto;
    color: var(--fg-faint);
  }
</style>
