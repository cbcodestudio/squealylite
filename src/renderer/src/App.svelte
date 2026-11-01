<script lang="ts">
  import { onMount } from 'svelte'
  import { app } from './lib/state.svelte'
  import TabBar from './components/TabBar.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import ObjectView from './components/ObjectView.svelte'
  import ImportWizard from './components/ImportWizard.svelte'

  let dragging = $state(false)
  let recent = $state<{ name: string; folder: string }[]>([])

  // Refresh the recent list whenever the start screen shows.
  $effect(() => {
    if (!app.active) void window.api.recent().then((r) => (recent = r))
  })

  onMount(() =>
    window.api.onMenu((cmd) => {
      if (cmd === 'open') app.open()
      else if (cmd === 'save') app.save()
      else if (cmd === 'saveAs') app.saveAs()
      else if (cmd === 'closeTab') app.close()
      else if (cmd === 'undo') app.undo()
      else if (cmd === 'redo') app.redo()
      else if (cmd === 'importCsv' && app.active) app.importing = true
    })
  )

  function onKeydown(e: KeyboardEvent) {
    // Ctrl+Shift+Z as an alternative to Ctrl+Y on Windows/Linux (macOS uses the menu accelerator).
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'z' && !navigator.platform.startsWith('Mac')) {
      e.preventDefault()
      app.redo()
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    dragging = false
    for (const file of e.dataTransfer?.files ?? []) app.openFile(file)
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="shell"
  class:dragging
  role="application"
  ondragover={(e) => {
    e.preventDefault()
    dragging = true
  }}
  ondragleave={() => (dragging = false)}
  ondrop={onDrop}
>
  <TabBar />
  {#if app.error}
    <div class="error" role="alert">
      <span>{app.error}</span>
      <button onclick={() => (app.error = null)}>Dismiss</button>
    </div>
  {/if}
  {#if app.notice}
    <div class="notice" role="status">{app.notice}</div>
  {/if}
  {#if app.active}
    <div class="workspace">
      <Sidebar tab={app.active} />
      <ObjectView tab={app.active} />
    </div>
    {#if app.importing}
      {#key app.active.tabId}<ImportWizard tab={app.active} />{/key}
    {/if}
  {:else}
    <div class="empty">
      <p>Open a SQLite database to get started.</p>
      <button onclick={app.open}>Open database…</button>
      <p class="hint">or drop a file here</p>
      {#if recent.length > 0}
        <h2>Recent</h2>
        <ul class="recent">
          {#each recent as r, i (i)}
            <li>
              <button onclick={() => app.openRecent(i)}>
                {r.name} <span class="hint">{r.folder}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .dragging {
    outline: 2px dashed var(--accent);
    outline-offset: -4px;
  }
  .workspace {
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--fg-muted);
  }
  .hint {
    font-size: 12px;
  }
  .empty h2 {
    margin: 20px 0 0;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .recent {
    list-style: none;
    margin: 0;
    padding: 0;
    min-width: 280px;
  }
  .recent button {
    width: 100%;
    display: flex;
    justify-content: space-between;
    gap: 16px;
    border: none;
    background: none;
    color: var(--fg);
    text-align: left;
  }
  .recent button:hover {
    background: var(--bg-hover);
  }
  .notice {
    padding: 6px 12px;
    color: var(--accent);
    border-bottom: 1px solid var(--border);
  }
  .error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 12px;
    color: var(--danger);
    border-bottom: 1px solid var(--border);
  }
</style>
