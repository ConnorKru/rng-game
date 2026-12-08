import './style.css'
import { AURAS } from './auras.ts'
import { rollAura } from './rng.ts'
import { createScene, type AuraLook } from './scene.ts'
import { createUI } from './ui.ts'
import type { ActiveView, Aura, GameState } from './types.ts'

const MAX_RECENT = 8

const app = document.querySelector<HTMLDivElement>('#app')!
const sceneRoot = document.createElement('div')
sceneRoot.className = 'scene-root'
const uiRoot = document.createElement('div')
uiRoot.className = 'ui-root'
app.append(sceneRoot, uiRoot)

// Game state (owned here)
const collection = new Map<string, number>()
const state: GameState = {
  latest: null,
  recent: [],
  collection,
  activeView: 'none',
  selectedId: null,
  previewId: null,
}

const scene = createScene(sceneRoot, {
  // Clicking the focal object inspects (or, if it is already inspected, releases) the aura currently shown on it:
  // the inspected aura when there is one, otherwise the latest roll.
  onFocalClick: () => {
    if (state.activeView !== 'none') return
    const shownId = state.selectedId ?? state.latest?.aura.id
    if (shownId) selectAura(shownId)
  },
})

/**
 * The aura for `id`, but only if the player has rolled it (count > 0). This is the single gate in front of `lookOf`:
 * every path that can put an aura on the stage or in the preview goes through it, so an undiscovered aura's color
 * and motif can never reach the scene, even if a bad id slips into `state`.
 */
function findDiscovered(id: string | null): Aura | undefined {
  if (id === null || (collection.get(id) ?? 0) === 0) return undefined
  return AURAS.find((a) => a.id === id)
}

/**
 * Below this relative luma (0..1) a color would dim the whole stage, because the figure trim, point light, floor glow,
 * rings, pedestal lip and effects all ease to the one color the scene is given. Palettes in `auras.ts` are chosen above
 * it; this is only the safety net.
 */
const MIN_STAGE_LUMA = 0.4

/** Returns `color` unchanged when it is bright enough for the stage, otherwise mixes it toward white just far enough. */
function stageColorOf(color: number): number {
  const r = (color >> 16) & 0xff
  const g = (color >> 8) & 0xff
  const b = color & 0xff
  const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  if (luma >= MIN_STAGE_LUMA) return color
  const t = (MIN_STAGE_LUMA - luma) / (1 - luma)
  const lift = (c: number): number => Math.round(c + (255 - c) * t)
  return (lift(r) << 16) | (lift(g) << 8) | lift(b)
}

/**
 * What the scene needs to dress the figure for an aura: the aura's own primary color (not its tier color) and its
 * motif (which picks the effect). The tier never reaches the scene.
 * Only call it with an aura that came from a roll result or from `findDiscovered`.
 */
function lookOf(aura: Aura): AuraLook {
  return { color: stageColorOf(aura.palette.primary), motif: aura.motif }
}

/** Stage look (tint + motif effect) follows the inspected aura, falling back to the latest roll, then idle. */
function syncLook(): void {
  const aura = findDiscovered(state.selectedId) ?? state.latest?.aura
  scene.setLook(aura ? lookOf(aura) : null)
}

/** Mounts or tears down the live preview so it matches `state.previewId`. Runs after the UI has rendered. */
let mountedPreviewId: string | null = null
function syncPreview(): void {
  if (state.previewId === mountedPreviewId) return
  // Always unmount first: showPreview replaces any preview, but this keeps one path for "preview closed".
  scene.hidePreview()
  mountedPreviewId = null
  const aura = findDiscovered(state.previewId)
  if (!aura) return
  mountedPreviewId = aura.id
  scene.showPreview(ui.previewHost, lookOf(aura))
}

/** Render the UI from state, then bring the preview in line (its host must be visible first). */
function render(): void {
  ui.update(state)
  syncPreview()
}

/** Only one modal is ever open: setting a view replaces whatever was open and closes any preview. */
function setView(view: ActiveView): void {
  state.activeView = view
  state.previewId = null
  render()
}

/** Opens the modal, or closes it if it is already the open one. */
function toggleView(view: Exclude<ActiveView, 'none'>): void {
  setView(state.activeView === view ? 'none' : view)
}

/** Opens (or with `null`, closes) the preview pop-up. Only discovered auras, and only over the Index. */
function previewAura(id: string | null): void {
  if (id !== null && (state.activeView !== 'index' || !findDiscovered(id))) return
  state.previewId = id
  render()
}

/**
 * Select an owned aura to inspect. Undiscovered ids are ignored.
 * - From the stage (no modal open): the same id again, or `null`, clears.
 * - From a modal (Inventory acts as a picker): the id is always selected, even if it was already inspected, and the
 *   modal closes. Without this, re-picking the inspected aura would clear it and leave the modal open.
 */
function selectAura(id: string | null): void {
  if (id !== null && !findDiscovered(id)) return
  if (id === null) state.selectedId = null
  else if (state.activeView !== 'none') state.selectedId = id
  else state.selectedId = id === state.selectedId ? null : id
  // Picking from a modal closes it so the card and stage are visible.
  if (state.selectedId !== null) {
    state.activeView = 'none'
    state.previewId = null
  }
  render()
  syncLook()
}

function roll(): void {
  // Rolling is blocked while any modal or the preview is open.
  if (state.activeView !== 'none' || state.previewId !== null) return

  const result = rollAura(AURAS)

  state.latest = result
  state.recent = [result, ...state.recent].slice(0, MAX_RECENT)
  state.selectedId = null
  // Count it first: from here on the rolled aura is discovered, so its look may be shown.
  collection.set(result.aura.id, (collection.get(result.aura.id) ?? 0) + 1)

  render()
  scene.triggerRoll(lookOf(result.aura))
}

const ui = createUI(uiRoot, AURAS, {
  onRoll: roll,
  onToggleIndex: () => toggleView('index'),
  onToggleInventory: () => toggleView('inventory'),
  onSelectAura: selectAura,
  onPreviewAura: previewAura,
  onResetCamera: () => scene.resetCamera(),
})

// Keyboard: R rolls, I toggles the Index, B toggles the Inventory (bag).
// Escape closes the topmost layer: preview, then the open modal, then the inspected aura.
// While the preview is open, I and B do nothing (close the preview first).
function onKeyDown(event: KeyboardEvent): void {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 'escape') {
    if (state.previewId !== null) previewAura(null)
    else if (state.activeView !== 'none') setView('none')
    else if (state.selectedId !== null) selectAura(null)
  } else if (key === 'r') {
    roll()
  } else if (state.previewId !== null) {
    return
  } else if (key === 'i') {
    toggleView('index')
  } else if (key === 'b') {
    toggleView('inventory')
  }
}
window.addEventListener('keydown', onKeyDown)

// Clean up on Vite hot reload
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener('keydown', onKeyDown)
    scene.dispose() // also unmounts the preview and releases both WebGL contexts
    // Without this every hot reload would stack another pair of roots inside #app.
    sceneRoot.remove()
    uiRoot.remove()
  })
}