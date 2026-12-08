/**
 * Rarity tier of an aura. It drives the tier label, the tier badge color and the odds ladder (via `weight`).
 * It does NOT decide how an aura looks: that is the aura's own `palette` and `motif`.
 */
export type RarityTier = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary'

/**
 * Visual theme of an aura. It keys the aura's effect layer: `createMotifLayer` in effects.ts
 * switches on it (exhaustively). `main` passes it to the scene inside an `AuraLook`; `ui` never reads it.
 * One motif per aura (never shared), listed in Index order (grouped by tier, common -> legendary).
 */
export type AuraMotif =
  // common
  | 'stone'
  | 'mist'
  | 'wind'
  // uncommon
  | 'leaf'
  | 'bloom'
  | 'firefly'
  // rare
  | 'water'
  | 'frost'
  | 'storm'
  // epic
  | 'sky'
  | 'crystal'
  | 'nebula'
  // legendary
  | 'eclipse'
  | 'phoenix'
  | 'genesis'

/**
 * Typographic treatment of an aura's name in the HUD (Current panel, Recent rolls, Inspect card, Index and Inventory
 * slots, Preview title). Presentation only, the text counterpart of `AuraMotif`: `ui` writes it as `data-name-style` on the
 * name of a *discovered* aura and `style.css` draws everything (type, gradient, glow, flair). The scene never reads it and
 * `AuraLook` does not carry it. One style per aura (never shared), grouped by tier, rare -> legendary. Common and uncommon
 * auras have none and keep a plain name (drawn in the aura's own color).
 */
export type NameStyle =
  // rare
  | 'tide'
  | 'frost'
  | 'storm'
  // epic
  | 'aurora'
  | 'amethyst'
  | 'nebula'
  // legendary
  | 'eclipse'
  | 'phoenix'
  | 'genesis'

/**
 * An aura's own colors as 0xRRGGBB. They belong to the aura, not to its tier.
 * - `primary`: the signature color. `main` turns it into `AuraLook.color` (figure trim, stage light, pedestal, rings and
 *   effects all ease to it), and `ui` writes it as `--aura` (frames, names and accents of that aura's HUD surfaces).
 * - `secondary`: companion accent. `ui` writes it as `--aura-2` for CSS to use. The scene does not take it yet.
 */
export interface AuraPalette {
  primary: number
  secondary: number
}

export interface Aura {
  id: string
  name: string
  /** Rarity only: label, badge color and (with `weight`) the odds ladder. Never drives the look. */
  tier: RarityTier
  /** The aura's own look: effect layer. Read by `main` (-> scene), never by `ui`. */
  motif: AuraMotif
  /** The aura's own colors (see `AuraPalette`). Independent of `tier`. */
  palette: AuraPalette
  /** Relative roll weight. The weights in `AURAS` total 1000 (per mille). */
  weight: number
  /** Custom name styling (see `NameStyle`). Omitted = plain name. Read by `ui` only, and only for discovered auras. */
  nameStyle?: NameStyle
}

export interface RollResult {
  aura: Aura
  /** Probability of this aura, 0..1 (display only). */
  chance: number
  /** "1 in N" form of the odds (display only). */
  oneIn: number
  rolledAt: number
}

/** Which modal is open; only one at a time. */
export type ActiveView = 'none' | 'index' | 'inventory'

export interface GameState {
  latest: RollResult | null
  /** Newest first, capped by `main`. */
  recent: readonly RollResult[]
  /** Aura id -> times owned. This is the inventory; an aura is discovered when its count is > 0. */
  collection: ReadonlyMap<string, number>
  activeView: ActiveView
  /** Aura being inspected on the stage. Only ever a discovered aura id. */
  selectedId: string | null
  /** Aura shown in the preview pop-up. Only non-null while `activeView === 'index'`; only ever a discovered aura id. */
  previewId: string | null
}