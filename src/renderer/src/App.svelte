<script lang="ts">
  import { onMount } from 'svelte'
  import { app } from './lib/state.svelte'
  import TabBar from './components/TabBar.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import ObjectView from './components/ObjectView.svelte'
  import ImportWizard from './components/ImportWizard.svelte'
  import Icon from './components/Icon.svelte'
  import squealy from './assets/squealy.png'

  let dragging = $state(false)
  let recent = $state<{ name: string; folder: string }[]>([])
  const OPEN_KEY = navigator.platform.startsWith('Mac') ? '⌘O' : 'Ctrl O'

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
      else if (cmd === 'exportSql') app.exportDatabase()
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
  role="application"
  ondragover={(e) => {
    e.preventDefault()
    dragging = true
  }}
  ondragleave={(e) => {
    if (!e.relatedTarget) dragging = false
  }}
  ondrop={onDrop}
>
  <TabBar />
  {#if app.active}
    {#if app.active.diskConflict}
      <div class="disk-banner" role="alert">
        <Icon name="alert" size={16} />
        <span class="msg">
          <strong>{app.active.name}</strong> was changed by another program. Reloading replaces your unsaved changes;
          you can undo it.
        </span>
        <button class="btn sm" onclick={app.keepMine}>Keep my changes</button>
        <button class="btn primary sm" onclick={app.reloadFromDisk}><Icon name="refresh" size={14} /> Reload</button>
      </div>
    {/if}
    <div class="workspace">
      <Sidebar tab={app.active} />
      <ObjectView tab={app.active} />
    </div>
    {#if app.importing}
      {#key app.active.tabId}<ImportWizard tab={app.active} />{/key}
    {/if}
  {:else}
    <div class="welcome">
      <div class="hero">
        <img class="mascot" src={squealy} alt="Squealy, the Squealy Lite pig, hugging a database" width="128" height="128" />
        <h1>Squealy Lite</h1>
        <p class="lead">Browse, edit and reshape SQLite databases. Changes stay in memory until you save.</p>
        <button class="btn primary lg" onclick={app.open}>
          <Icon name="folder" /> Open database… <span class="kbd">{OPEN_KEY}</span>
        </button>
        <p class="hint">or drop a database file anywhere in this window</p>
      </div>
      {#if recent.length > 0}
        <section class="recent">
          <h2 class="label">Recent</h2>
          <ul>
            {#each recent as r, i (i)}
              <li>
                <button onclick={() => app.openRecent(i)}>
                  <span class="file-icon"><Icon name="file" size={15} /></span>
                  <span class="name">{r.name}</span>
                  <span class="folder">{r.folder}</span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    </div>
  {/if}

  {#if dragging}
    <div class="drop">
      <div class="drop-card"><Icon name="database" size={22} /> Drop to open</div>
    </div>
  {/if}

  <div class="toasts">
    {#if app.error}
      <div class="toast error" role="alert">
        <span class="toast-icon"><Icon name="alert" /></span>
        <span class="msg">{app.error}</span>
        <button class="btn ghost icon sm" onclick={() => (app.error = null)} aria-label="Dismiss">
          <Icon name="x" size={14} />
        </button>
      </div>
    {/if}
    {#if app.notice}
      <div class="toast" role="status">
        <span class="toast-icon ok"><Icon name="check" /></span>
        <span class="msg">{app.notice}</span>
      </div>
    {/if}
  </div>
</div>

<style>
  .shell {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .disk-banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px 8px 16px;
    font-size: 13px;
    color: var(--fg);
    background: color-mix(in srgb, var(--accent-solid) 8%, var(--surface));
    border-bottom: 1px solid color-mix(in srgb, var(--accent-solid) 22%, var(--border));
    animation: banner-in 0.25s var(--ease);
  }
  .disk-banner > :global(svg) {
    color: var(--accent);
    flex-shrink: 0;
  }
  .disk-banner .msg {
    flex: 1;
    min-width: 0;
  }
  @keyframes banner-in {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
  .workspace {
    flex: 1;
    display: flex;
    min-height: 0;
  }

  /* Welcome screen */
  .welcome {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 36px;
    padding: 32px;
    background:
      radial-gradient(60% 50% at 50% 0%, var(--accent-soft), transparent 70%),
      var(--bg);
    overflow: auto;
  }
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    animation: slide-up 0.35s var(--ease);
  }
  .mascot {
    width: 128px;
    height: 128px;
    object-fit: contain;
    margin-bottom: 14px;
    -webkit-user-drag: none;
    filter: drop-shadow(0 10px 18px rgb(18 18 28 / 0.12));
  }
  @media (prefers-color-scheme: dark) {
    /* The navy outline sinks into dark backgrounds; a faint halo keeps the silhouette. */
    .mascot {
      filter: drop-shadow(0 0 1px rgb(255 255 255 / 0.35)) drop-shadow(0 10px 22px rgb(0 0 0 / 0.5));
    }
  }
  .hero h1 {
    font-size: 22px;
    font-weight: 650;
    letter-spacing: -0.02em;
  }
  .lead {
    max-width: 360px;
    margin: 8px 0 22px;
    color: var(--fg-muted);
    font-size: 13.5px;
  }
  .hint {
    margin-top: 12px;
    color: var(--fg-faint);
    font-size: 12px;
  }
  .recent {
    width: min(440px, 100%);
    animation: slide-up 0.45s var(--ease);
  }
  .recent h2 {
    padding: 0 10px 8px;
  }
  .recent ul {
    list-style: none;
    margin: 0;
    padding: 4px;
    background: var(--raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-sm);
  }
  .recent button {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    padding: 0 10px;
    border-radius: var(--radius);
    text-align: left;
  }
  .recent button:hover {
    background: var(--hover);
  }
  .file-icon {
    color: var(--fg-faint);
  }
  .recent .name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .recent .folder {
    margin-left: auto;
    color: var(--fg-faint);
    font-size: 12px;
    white-space: nowrap;
  }

  /* Drag and drop */
  .drop {
    position: absolute;
    inset: 0;
    z-index: 40;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--bg) 70%, transparent);
    backdrop-filter: blur(2px);
    border: 2px dashed var(--accent-solid);
    border-radius: 10px;
    pointer-events: none;
    animation: fade-in 0.12s ease-out;
  }
  .drop-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 20px;
    border-radius: 12px;
    background: var(--raised);
    box-shadow: var(--shadow-md);
    color: var(--accent);
    font-weight: 600;
  }

  /* Toasts */
  .toasts {
    position: fixed;
    right: 16px;
    bottom: 40px;
    z-index: 60;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    pointer-events: none;
  }
  .toast {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 260px;
    max-width: 460px;
    padding: 10px 10px 10px 12px;
    background: var(--raised);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: var(--shadow-md);
    pointer-events: auto;
    animation: slide-up 0.2s var(--ease);
  }
  .toast-icon {
    padding-top: 1px;
    color: var(--danger);
  }
  .toast-icon.ok {
    color: var(--success);
  }
  .msg {
    flex: 1;
    padding: 1px 0;
    line-height: 1.45;
    user-select: text;
    overflow-wrap: anywhere;
  }
  .toast .btn {
    margin: -2px -2px -2px 0;
  }
</style>
