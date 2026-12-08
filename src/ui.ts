import type { ActiveView, Aura, GameState } from './types.ts'
import { TIER_COLORS, TIER_LABELS } from './auras.ts'

/** The UI renders from the shared game state; it holds no game logic. */
export type UIState = GameState

export interface UIHandlers {
  onRoll: () => void
  onToggleIndex: () => void
  onToggleInventory: () => void
  /** Player picked an aura to inspect (or `null` to clear). `main` decides what happens. */
  onSelectAura: (id: string | null) => void
  /** Player picked an Index slot to preview (or `null` to close the preview). `main` decides what happens. */
  onPreviewAura: (id: string | null) => void
  onResetCamera: () => void
}

export interface UI {
  update(state: UIState): void
  /**
   * Empty element inside the preview pop-up. `main` hands it to the scene to mount the live preview.
   * The UI never touches it beyond creating it.
   */
  readonly previewHost: HTMLElement
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * A purely decorative element (ornament, burst ring, lock glyph). Hidden from assistive tech,
 * styled entirely in CSS, and never carries aura data.
 */
function deco(className: string): HTMLSpanElement {
  const node = el('span', className)
  node.setAttribute('aria-hidden', 'true')
  return node
}

function cssColor(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`
}

function formatOdds(oneIn: number): string {
  return `1 in ${oneIn.toLocaleString()}`
}

function formatPercent(chance: number): string {
  const pct = chance * 100
  if (pct >= 10) return `${pct.toFixed(0)}%`
  if (pct >= 1) return `${pct.toFixed(1)}%`
  if (pct >= 0.01) return `${pct.toFixed(2)}%`
  return `${pct.toPrecision(2)}%`
}

function slotNumber(index: number): string {
  return `#${String(index + 1).padStart(3, '0')}`
}

/**
 * Dresses a surface that belongs to a *discovered* aura. This is the only place aura colors reach the DOM, as three
 * custom properties plus a class that `style.css` keys on:
 *
 * - `--tier`: the aura's rarity color. Read by the tier label / tier pill, so rarity metadata always shows the rarity.
 * - `--aura`, `--aura-2`: the aura's own colors (`Aura.palette`). Read for frames, glows and the aura name.
 * - `.aura-themed`: switches the surface's accent from the tier color to the aura's own color.
 *
 * Only call it for discovered auras (latest roll, Recent rows, inspected, previewed, discovered Index / Inventory
 * slots). Locked Index slots never go through here, so they carry no color, no class and no aura data of any kind.
 */
function themeBy(node: HTMLElement, aura: Aura): void {
  node.classList.add('aura-themed')
  node.style.setProperty('--tier', cssColor(TIER_COLORS[aura.tier]))
  node.style.setProperty('--aura', cssColor(aura.palette.primary))
  node.style.setProperty('--aura-2', cssColor(aura.palette.secondary))
}

/**
 * Writes a discovered aura's name into `host`. This is the only place an aura name reaches the DOM.
 *
 * - Plain aura (no `nameStyle`): bare text and nothing else, the same markup as before name styles existed.
 * - Styled aura: `data-name-style` on the host (the key `style.css` looks up), the name in `.name-text`, and two
 *   decorative flair spans (`deco`, aria-hidden, no data). Every look lives in CSS; the host only names the style.
 *
 * Call it for discovered auras only (latest roll, Recent rows, inspected, previewed, discovered Index / Inventory
 * slots). Locked Index slots never go through here, so they carry no name, no style key and no flair markup.
 */
function renderName(host: HTMLElement, aura: Aura): void {
  const style = aura.nameStyle
  if (!style) {
    host.removeAttribute('data-name-style')
    host.replaceChildren(aura.name)
    return
  }
  host.dataset.nameStyle = style
  host.replaceChildren(
    deco('name-flair name-flair-start'),
    el('span', 'name-text', aura.name),
    deco('name-flair name-flair-end'),
  )
}

/**
 * `renderName` for a long-lived host (Current panel, Inspect card, Preview title). It skips the write while the aura is
 * unchanged, so unrelated updates do not rebuild the name and restart its CSS animations.
 */
function nameWriter(host: HTMLElement): (aura: Aura) => void {
  let shownId: string | null = null
  return (aura) => {
    if (aura.id === shownId) return
    shownId = aura.id
    renderName(host, aura)
  }
}

/** A labelled stat grid. `values[i]` is the value element for `labels[i]`. */
function createStats(labels: readonly string[]): { list: HTMLDListElement; values: HTMLElement[] } {
  const list = el('dl', 'stats')
  const values = labels.map((label) => {
    const wrap = el('div', 'stat')
    const value = el('dd')
    wrap.append(el('dt', undefined, label), value)
    list.append(wrap)
    return value
  })
  return { list, values }
}

/** Builds a labelled button: text plus an optional keyboard hint and badge. */
function actionButton(
  variant: 'primary' | 'secondary',
  label: string,
  shortcut: string,
  title: string,
  onClick: () => void,
): { button: HTMLButtonElement; badge: HTMLSpanElement } {
  const button = el('button', `btn btn-${variant}`)
  button.type = 'button'
  button.title = title
  const badge = el('span', 'badge')
  badge.hidden = true
  button.append(el('span', 'btn-label', label), badge, el('span', 'kbd', shortcut))
  button.addEventListener('click', onClick)
  return { button, badge }
}

interface Modal {
  overlay: HTMLDivElement
  heading: HTMLHeadingElement
  subtitle: HTMLSpanElement
  body: HTMLDivElement
  close: HTMLButtonElement
}

/** Shared modal chrome: backdrop, dialog, header, scrolling body, focus trap. */
function createModal(title: string, label: string, onClose: () => void, extraClass?: string): Modal {
  const overlay = el('div', extraClass ? `overlay ${extraClass}` : 'overlay')
  overlay.hidden = true
  overlay.addEventListener('click', (event) => {
    // Backdrop click closes; clicks inside the dialog do not.
    if (event.target === overlay) onClose()
  })

  const dialog = el('div', 'panel dialog')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('aria-label', label)

  const header = el('div', 'dialog-header')
  const heading = el('h2', 'dialog-title', title)
  const subtitle = el('span', 'dialog-subtitle')
  const close = el('button', 'btn btn-ghost btn-icon', '\u00d7')
  close.type = 'button'
  close.setAttribute('aria-label', `Close ${title.toLowerCase()}`)
  close.addEventListener('click', onClose)
  header.append(deco('dialog-ornament'), heading, subtitle, close)

  const body = el('div', 'dialog-body')
  dialog.append(header, body)
  overlay.append(dialog)

  // Keep Tab inside the open dialog.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled)'))
    if (focusable.length === 0) return
    const first = focusable[0]
    const lastEl = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      lastEl.focus()
    } else if (!event.shiftKey && document.activeElement === lastEl) {
      event.preventDefault()
      first.focus()
    }
  })

  return { overlay, heading, subtitle, body, close }
}

export function createUI(
  root: HTMLElement,
  auras: readonly Aura[],
  { onRoll, onToggleIndex, onToggleInventory, onSelectAura, onPreviewAura, onResetCamera }: UIHandlers,
): UI {
  // Display-only odds, derived from aura weights. Only ever rendered for discovered auras.
  const totalWeight = auras.reduce((sum, aura) => sum + aura.weight, 0)
  const oddsOf = (aura: Aura): { chance: number; oneIn: number } => {
    const chance = totalWeight > 0 ? aura.weight / totalWeight : 0
    return { chance, oneIn: chance > 0 ? Math.max(1, Math.round(1 / chance)) : 0 }
  }

  // ---- Current aura panel (bottom center) ----
  const current = el('div', 'panel current')
  const currentTier = el('div', 'current-tier', 'Ready to roll')
  const currentName = el('div', 'current-name', 'Press Roll')
  const writeCurrentName = nameWriter(currentName)
  // Reserves its height before the first roll; `is-idle` hides it until there is something to show.
  const currentOdds = el('div', 'current-odds is-idle', '\u00a0')
  const actions = el('div', 'actions')
  const roll = actionButton('primary', 'Roll', 'R', 'Roll (R)', onRoll)
  const indexAction = actionButton('secondary', 'Index', 'I', 'Open the index (I)', onToggleIndex)
  const inventoryAction = actionButton('secondary', 'Inventory', 'B', 'Open the inventory (B)', onToggleInventory)
  indexAction.button.setAttribute('aria-haspopup', 'dialog')
  inventoryAction.button.setAttribute('aria-haspopup', 'dialog')
  actions.append(roll.button, indexAction.button, inventoryAction.button)
  // Burst ring and rays play (via CSS) whenever `flash` is re-applied to this panel.
  current.append(currentTier, currentName, currentOdds, actions, deco('burst'), deco('rays'))

  // ---- Recent rolls (top left) ----
  const recentPanel = el('div', 'panel recent')
  recentPanel.append(el('h2', 'panel-title', 'Recent rolls'))
  const recentList = el('ul', 'list')
  recentPanel.append(recentList)

  // ---- Inspect card (top right). Hidden unless an owned aura is selected. ----
  const inspect = el('div', 'panel inspect')
  inspect.hidden = true
  const inspectHead = el('div', 'inspect-head')
  const inspectTier = el('span', 'tier-pill')
  const inspectClose = el('button', 'btn btn-ghost btn-icon', '\u00d7')
  inspectClose.type = 'button'
  inspectClose.setAttribute('aria-label', 'Close details')
  inspectClose.addEventListener('click', () => onSelectAura(null))
  inspectHead.append(inspectTier, inspectClose)
  const inspectName = el('div', 'inspect-name')
  const writeInspectName = nameWriter(inspectName)
  const inspectNumber = el('div', 'inspect-number')
  const inspectStats = createStats(['Odds', 'Chance', 'Owned'])
  const [inspectOdds, inspectChance, inspectOwned] = inspectStats.values
  inspect.append(inspectHead, inspectName, inspectNumber, inspectStats.list)

  // ---- Camera hint (bottom right) ----
  const hint = el('div', 'panel hint')
  hint.append(el('span', 'hint-text', 'Drag to orbit, scroll to zoom, click the orb to inspect'))
  const resetButton = el('button', 'btn btn-ghost btn-compact')
  resetButton.type = 'button'
  resetButton.title = 'Reset camera'
  resetButton.setAttribute('aria-label', 'Reset camera')
  resetButton.append(el('span', 'icon', '\u27f2'), el('span', 'label', 'Reset view'))
  resetButton.addEventListener('click', onResetCamera)
  hint.append(resetButton)

  // ---- Index modal: every aura as a numbered slot, odds shown for discovered ones ----
  const indexModal = createModal('Index', 'Aura index', onToggleIndex)
  const indexNote = el(
    'p',
    'dialog-note',
    'Roll an aura to discover it. Its name, rarity and odds are revealed once you own it.',
  )
  const indexGrid = el('ul', 'slot-grid')
  indexModal.body.append(indexNote, indexGrid)

  // ---- Inventory modal: owned auras only, with counts ----
  const inventoryModal = createModal('Inventory', 'Aura inventory', onToggleInventory)
  const inventoryEmpty = el('p', 'empty-state', 'Nothing yet. Close this and press Roll to collect auras.')
  const inventoryGrid = el('ul', 'slot-grid')
  inventoryModal.body.append(inventoryEmpty, inventoryGrid)

  // ---- Preview modal: layered above the Index. Only ever filled with a discovered aura. ----
  const previewModal = createModal('Preview', 'Aura preview', () => onPreviewAura(null), 'overlay-preview')
  previewModal.overlay.classList.add('preview')
  const writePreviewName = nameWriter(previewModal.heading)
  const previewMeta = el('div', 'preview-meta')
  const previewTier = el('span', 'tier-pill')
  previewMeta.append(previewTier)
  const previewStage = el('div', 'preview-stage')
  const previewStats = createStats(['Odds', 'Chance', 'Owned'])
  const [previewOdds, previewChance, previewOwned] = previewStats.values
  previewModal.body.append(previewMeta, previewStage, previewStats.list)

  root.append(
    recentPanel,
    inspect,
    hint,
    current,
    indexModal.overlay,
    inventoryModal.overlay,
    previewModal.overlay,
  )

  /** A clickable recent row. Only built for auras the player has just rolled, so they are discovered. */
  function recentRow(aura: Aura, meta: string, selected: boolean): HTMLLIElement {
    const li = el('li')
    const button = el('button', selected ? 'row is-selected' : 'row')
    button.type = 'button'
    themeBy(button, aura)
    button.setAttribute('aria-pressed', String(selected))
    button.addEventListener('click', () => onSelectAura(aura.id))
    const name = el('span', 'row-name')
    renderName(name, aura)
    button.append(name, el('span', 'row-meta', meta))
    li.append(button)
    return li
  }

  /** A clickable slot for a discovered aura. `extra` fills the lower part of the card. */
  function discoveredSlot(
    aura: Aura,
    index: number,
    selected: boolean,
    topRight: string | null,
    extra: HTMLElement | null,
    onPick: () => void,
  ): HTMLLIElement {
    const li = el('li')
    const slot = el('button', selected ? 'slot is-selected' : 'slot')
    slot.type = 'button'
    slot.dataset.auraId = aura.id // discovered auras only; used to restore focus after the preview closes
    themeBy(slot, aura)
    slot.setAttribute('aria-pressed', String(selected))
    slot.addEventListener('click', onPick)
    const top = el('span', 'slot-top')
    top.append(el('span', 'slot-number', slotNumber(index)))
    if (topRight) top.append(el('span', 'slot-count', topRight))
    const name = el('span', 'slot-name')
    renderName(name, aura)
    slot.append(top, name, el('span', 'slot-tier', TIER_LABELS[aura.tier]))
    if (extra) slot.append(extra)
    li.append(slot)
    return li
  }

  let lastLatest: GameState['latest'] = null
  let prevView: ActiveView = 'none'
  let prevPreviewId: string | null = null

  function update(state: UIState): void {
    const countOf = (aura: Aura): number => state.collection.get(aura.id) ?? 0
    const owned = auras.filter((aura) => countOf(aura) > 0)
    let totalCount = 0
    for (const count of state.collection.values()) totalCount += count

    const selectedIndex = state.selectedId ? auras.findIndex((a) => a.id === state.selectedId) : -1
    // A selection only counts if the aura is discovered.
    const selected = selectedIndex >= 0 && countOf(auras[selectedIndex]) > 0 ? auras[selectedIndex] : null

    // Same rule for the preview: undiscovered ids are ignored.
    const previewIndex = state.previewId ? auras.findIndex((a) => a.id === state.previewId) : -1
    const previewed = previewIndex >= 0 && countOf(auras[previewIndex]) > 0 ? auras[previewIndex] : null

    // Current: frame, glow and name take the aura's own color; the tier label keeps the rarity color.
    if (state.latest) {
      const { aura, oneIn } = state.latest
      themeBy(current, aura)
      currentTier.textContent = TIER_LABELS[aura.tier]
      writeCurrentName(aura)
      currentOdds.textContent = formatOdds(oneIn)
      if (state.latest !== lastLatest) {
        // Restart the flash animation (panel pop, frame flash, burst ring and rays) for each new roll.
        current.classList.remove('flash')
        void current.offsetWidth
        current.classList.add('flash')
      }
    }
    currentOdds.classList.toggle('is-idle', !state.latest)
    lastLatest = state.latest

    // Inventory button badge
    inventoryAction.badge.hidden = totalCount === 0
    inventoryAction.badge.textContent = totalCount.toLocaleString()

    // Recent
    if (state.recent.length === 0) {
      recentList.replaceChildren(el('li', 'empty', 'No rolls yet.'))
    } else {
      recentList.replaceChildren(
        ...state.recent.map((result) =>
          recentRow(result.aura, formatOdds(result.oneIn), result.aura.id === selected?.id),
        ),
      )
    }

    // Inspect card
    if (selected) {
      const { chance, oneIn } = oddsOf(selected)
      themeBy(inspect, selected)
      inspectTier.textContent = TIER_LABELS[selected.tier]
      writeInspectName(selected)
      inspectNumber.textContent = `${slotNumber(selectedIndex)} of ${auras.length}`
      inspectOdds.textContent = oneIn > 0 ? formatOdds(oneIn) : '-'
      inspectChance.textContent = formatPercent(chance)
      inspectOwned.textContent = `\u00d7${countOf(selected).toLocaleString()}`
      inspect.hidden = false
    } else {
      inspect.hidden = true
    }

    // Preview pop-up (layered above the Index). Content is only ever written for a discovered aura.
    if (previewed) {
      const { chance, oneIn } = oddsOf(previewed)
      themeBy(previewModal.overlay, previewed)
      writePreviewName(previewed)
      previewModal.subtitle.textContent = `${slotNumber(previewIndex)} of ${auras.length}`
      previewTier.textContent = TIER_LABELS[previewed.tier]
      previewOdds.textContent = oneIn > 0 ? formatOdds(oneIn) : '-'
      previewChance.textContent = formatPercent(chance)
      previewOwned.textContent = `\u00d7${countOf(previewed).toLocaleString()}`
    }
    const previewOpen = previewed !== null
    previewModal.overlay.hidden = !previewOpen

    // Modals: at most one of Index/Inventory is visible, driven by state.activeView.
    const view = state.activeView
    const active = document.activeElement
    const focusWasInModal =
      indexModal.overlay.contains(active) ||
      inventoryModal.overlay.contains(active) ||
      previewModal.overlay.contains(active)

    indexModal.overlay.hidden = view !== 'index'
    inventoryModal.overlay.hidden = view !== 'inventory'
    // While the preview is open, the modal underneath is inert (no clicks, no Tab).
    indexModal.overlay.inert = previewOpen
    inventoryModal.overlay.inert = previewOpen
    indexAction.button.setAttribute('aria-expanded', String(view === 'index'))
    inventoryAction.button.setAttribute('aria-expanded', String(view === 'inventory'))
    roll.button.disabled = view !== 'none' || previewOpen

    indexModal.subtitle.textContent = `${owned.length} of ${auras.length} discovered`
    inventoryModal.subtitle.textContent = `${totalCount.toLocaleString()} owned, ${owned.length} of ${auras.length} unique`

    // Only build a grid while its modal is open.
    if (view === 'index') {
      indexGrid.replaceChildren(
        ...auras.map((aura, i) => {
          if (countOf(aura) > 0) {
            // Discovered: number, name, tier label, and odds (1 in N + percent). Click opens the preview.
            const { chance, oneIn } = oddsOf(aura)
            const odds = el('span', 'slot-odds')
            odds.append(el('span', undefined, oneIn > 0 ? formatOdds(oneIn) : '-'), el('span', undefined, formatPercent(chance)))
            return discoveredSlot(aura, i, aura.id === previewed?.id, null, odds, () => onPreviewAura(aura.id))
          }
          // Locked: no name, tier, motif, color, class or odds. Odds would hint at the rarity tier, so they stay hidden too.
          // The lock glyph is decoration only and carries no aura data. `themeBy` is never called for a locked slot.
          const li = el('li')
          const slot = el('div', 'slot locked')
          slot.setAttribute('aria-label', `Slot ${i + 1}, undiscovered`)
          const top = el('span', 'slot-top')
          top.append(el('span', 'slot-number', slotNumber(i)), deco('slot-lock'))
          slot.append(top, el('span', 'slot-name', '???'), el('span', 'slot-tier', 'Undiscovered'))
          li.append(slot)
          return li
        }),
      )
    }

    if (view === 'inventory') {
      inventoryEmpty.hidden = owned.length > 0
      inventoryGrid.hidden = owned.length === 0
      inventoryGrid.replaceChildren(
        ...owned.map((aura) =>
          discoveredSlot(
            aura,
            auras.indexOf(aura),
            aura.id === selected?.id,
            `\u00d7${countOf(aura).toLocaleString()}`,
            null,
            () => onSelectAura(aura.id),
          ),
        ),
      )
    }

    // Focus (after grids are built): into a modal on open, back to its trigger on close.
    if (view !== prevView) {
      if (view === 'index') indexModal.close.focus()
      else if (view === 'inventory') inventoryModal.close.focus()
      else if (focusWasInModal) (prevView === 'index' ? indexAction : inventoryAction).button.focus()
    } else if (previewOpen !== (prevPreviewId !== null)) {
      if (previewOpen) {
        previewModal.close.focus()
      } else if (view === 'index') {
        // Preview closed: return to the slot that opened it.
        const slot = indexGrid.querySelector<HTMLElement>(`[data-aura-id="${prevPreviewId}"]`)
        ;(slot ?? indexModal.close).focus()
      }
    }
    prevView = view
    prevPreviewId = previewed?.id ?? null
  }

  update({
    latest: null,
    recent: [],
    collection: new Map(),
    activeView: 'none',
    selectedId: null,
    previewId: null,
  })
  return { update, previewHost: previewStage }
}