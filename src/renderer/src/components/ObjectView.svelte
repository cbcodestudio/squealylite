<script lang="ts">
  import type { SchemaObjectType } from '../../../shared/api'
  import { highlightSql } from '../lib/highlight'
  import { app, type Tab } from '../lib/state.svelte'
  import DataGrid from './DataGrid.svelte'
  import Icon, { type IconName } from './Icon.svelte'
  import SchemaEditor from './SchemaEditor.svelte'

  let { tab }: { tab: Tab } = $props()

  type Pane = 'data' | 'structure' | 'sql'

  let obj = $derived(tab.objects.find((o) => o.name === tab.selected) ?? null)
  let panes = $derived<Pane[]>(
    obj?.type === 'table' ? ['data', 'structure', 'sql'] : obj?.type === 'view' ? ['data', 'sql'] : ['sql']
  )
  let chosen = $state<Pane>('data')
  /** The reload whose "Updated from disk" note has finished fading. */
  let notedReload = $state(0)
  let pane = $derived(panes.includes(chosen) ? chosen : panes[0])
  const panesInfo: Record<Pane, { label: string; icon: IconName }> = {
    data: { label: 'Data', icon: 'table' },
    structure: { label: 'Structure', icon: 'columns' },
    sql: { label: 'SQL', icon: 'code' }
  }
  const typeIcons: Record<SchemaObjectType, IconName> = { table: 'table', view: 'view', index: 'index', trigger: 'trigger' }

  // The console pulls in CodeMirror; load it on first use to keep startup fast.
  const loadConsole = () => import('./SqlConsole.svelte')
</script>

<main class="view">
  {#if tab.mode === 'console'}
    {#await loadConsole() then { default: SqlConsole }}
      {#key tab.tabId}<SqlConsole {tab} />{/key}
    {/await}
  {:else if tab.mode === 'create'}
    <header class="view-header">
      <div class="title">
        <span class="title-icon"><Icon name="plus" /></span>
        <h1>New table</h1>
      </div>
    </header>
    <SchemaEditor {tab} table={null} />
  {:else if obj}
    <header class="view-header">
      <div class="title">
        <span class="title-icon"><Icon name={typeIcons[obj.type]} /></span>
        <h1>{obj.name}</h1>
        <span class="badge">{obj.type}</span>
        {#if obj.type === 'index' || obj.type === 'trigger'}
          <span class="on">on <strong>{obj.tableName}</strong></span>
        {/if}
        <!-- Restarted on each reload; fades out on its own. -->
        {#key tab.reloads}
          {#if tab.reloads > notedReload}
            <span
              class="synced"
              role="status"
              title="Another program changed this file; it was reloaded. Undo restores the previous contents."
              onanimationend={(e) => {
                if (e.animationName.endsWith('synced')) notedReload = tab.reloads
              }}
            >
              <Icon name="refresh" size={13} /> Updated from disk
            </span>
          {/if}
        {/key}
      </div>
      <div class="actions">
        <div class="history">
          <button
            class="btn ghost icon"
            onclick={app.undo}
            disabled={!tab.canUndo}
            title={tab.undoLabel ? `Undo ${tab.undoLabel}` : 'Nothing to undo'}
            aria-label="Undo"
          >
            <Icon name="undo" />
          </button>
          <button
            class="btn ghost icon"
            onclick={app.redo}
            disabled={!tab.canRedo}
            title={tab.redoLabel ? `Redo ${tab.redoLabel}` : 'Nothing to redo'}
            aria-label="Redo"
          >
            <Icon name="redo" />
          </button>
        </div>
        {#if panes.length > 1}
          <div class="segmented" role="tablist">
            {#each panes as p (p)}
              <button role="tab" aria-selected={pane === p} onclick={() => (chosen = p)}>
                <Icon name={panesInfo[p].icon} size={14} />
                {panesInfo[p].label}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </header>
    {#key `${tab.tabId}/${obj.name}`}
      {#if pane === 'data'}
        <DataGrid tabId={tab.tabId} table={obj.name} version={tab.version} reloads={tab.reloads} />
      {:else if pane === 'structure'}
        <SchemaEditor {tab} table={obj.name} />
      {:else}
        <div class="sql-pane">
          <pre class="code">{@html highlightSql(obj.sql ?? '-- (no SQL; internal object)')}</pre>
        </div>
      {/if}
    {/key}
  {:else}
    <div class="placeholder">
      <Icon name="table" size={28} />
      <p>Select a table from the sidebar</p>
    </div>
  {/if}
</main>

<style>
  .view {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .view-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    min-height: 56px;
    padding: 10px 16px 10px 20px;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .title-icon {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--accent-soft);
    color: var(--accent);
    flex-shrink: 0;
  }
  h1 {
    font-size: 17px;
    font-weight: 650;
    letter-spacing: -0.015em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .synced {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 9px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    color: var(--accent);
    background: var(--accent-soft);
    white-space: nowrap;
    animation: synced 4.5s var(--ease) forwards;
  }
  .synced :global(svg) {
    animation: spin-once 0.7s var(--ease);
  }
  @keyframes synced {
    0% {
      opacity: 0;
      transform: translateX(-4px);
    }
    6%,
    75% {
      opacity: 1;
      transform: none;
    }
    100% {
      opacity: 0;
    }
  }
  @keyframes spin-once {
    from {
      transform: rotate(-200deg);
    }
  }
  .on {
    color: var(--fg-muted);
    white-space: nowrap;
  }
  .on strong {
    color: var(--fg);
    font-weight: 500;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-shrink: 0;
  }
  .history {
    display: flex;
    gap: 2px;
  }
  .sql-pane {
    flex: 1;
    overflow: auto;
    padding: 4px 20px 20px;
  }
  .placeholder {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--fg-faint);
  }
</style>
