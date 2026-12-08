import type { Aura, RarityTier } from './types.ts'

/**
 * The aura roster: 15 auras, three per tier, in Index order
 * (common -> legendary; inside a tier, most common first).
 *
 * Weights total 1000, so each weight reads as "per mille": chance = weight / 10 %,
 * and the rarest aura (Genesis, weight 1) is exactly 1 in 1,000.
 *
 * Tier totals are unchanged from the original five-aura set (60 / 25 / 10 / 4 / 1 %);
 * each tier is split three ways:
 *
 *   common     600   Pebble 250 | Mist 200      | Breeze 150
 *   uncommon   250   Sprout 110 | Blossom 80    | Firefly 60
 *   rare       100   Tide 45    | Frost 30      | Storm 25
 *   epic        40   Aurora 20  | Amethyst 12   | Nebula 8
 *   legendary   10   Eclipse 6  | Phoenix 3     | Genesis 1
 *
 * Approximate odds (1 in N):
 *   Pebble 4, Mist 5, Breeze 7 | Sprout 9, Blossom 13, Firefly 17 |
 *   Tide 22, Frost 33, Storm 40 | Aurora 50, Amethyst 83, Nebula 125 |
 *   Eclipse 167, Phoenix 333, Genesis 1,000
 *
 * Rarity and identity are separate:
 * - `tier` + `weight` are rarity. They give the odds, the tier label and the tier badge color (`TIER_COLORS`).
 * - `motif` + `palette` (+ `nameStyle`) are the aura's own look. They never depend on the tier.
 *
 * Rules for changing this list:
 * - Tiers never overlap: the lowest weight in a tier is higher than the highest weight in the
 *   next rarer tier (150 > 110, 60 > 45, 25 > 20, 8 > 6), so "higher tier" always means "rarer".
 * - Inside a tier the most common aura holds a growing share as prestige rises
 *   (42, 44, 45, 50, 60 % of the tier), which leaves a sharper chase aura at the bottom of each tier.
 * - Weights must keep totalling 1000.
 * - Each aura has its own motif (never shared) and its own palette: no two auras share a primary color, and a palette
 *   is chosen for the aura's theme, not for its tier. Keep the primary bright enough for the stage (luma of about 0.4 or
 *   more; `main` lifts anything darker, but do not rely on it). Keep it clear of near-black, because every stage
 *   light, ring and effect eases to it.
 * - Ids are the stable key (the inventory is keyed by id); Index numbers are just array positions.
 * - Name styles: rare, epic and legendary auras carry a `nameStyle` (one each, never shared, same family as their
 *   tier); common and uncommon names stay plain, so the amount of name flair climbs with the tier. A new style needs
 *   its value in `NameStyle` (types.ts) and its look in the "Aura name styles" section of style.css.
 */
export const AURAS: readonly Aura[] = [
  // common
  {
    id: 'pebble',
    name: 'Pebble',
    tier: 'common',
    motif: 'stone',
    palette: { primary: 0xc9a37a, secondary: 0x8d7459 }, // sandstone
    weight: 250,
  },
  {
    id: 'mist',
    name: 'Mist',
    tier: 'common',
    motif: 'mist',
    palette: { primary: 0xb8b2e0, secondary: 0xe6e3f7 }, // lavender haze
    weight: 200,
  },
  {
    id: 'breeze',
    name: 'Breeze',
    tier: 'common',
    motif: 'wind',
    palette: { primary: 0xd6e4ee, secondary: 0x9fb8cc }, // silver air
    weight: 150,
  },

  // uncommon
  {
    id: 'sprout',
    name: 'Sprout',
    tier: 'uncommon',
    motif: 'leaf',
    palette: { primary: 0xa8e04a, secondary: 0x4fae45 }, // fresh lime
    weight: 110,
  },
  {
    id: 'blossom',
    name: 'Blossom',
    tier: 'uncommon',
    motif: 'bloom',
    palette: { primary: 0xff8fb8, secondary: 0xffd3e4 }, // petal pink
    weight: 80,
  },
  {
    id: 'firefly',
    name: 'Firefly',
    tier: 'uncommon',
    motif: 'firefly',
    palette: { primary: 0xffe14d, secondary: 0xffa63a }, // lantern yellow
    weight: 60,
  },

  // rare
  {
    id: 'tide',
    name: 'Tide',
    tier: 'rare',
    motif: 'water',
    palette: { primary: 0x1fb8d8, secondary: 0x1768c9 }, // sea teal
    weight: 45,
    nameStyle: 'tide',
  },
  {
    id: 'frost',
    name: 'Frost',
    tier: 'rare',
    motif: 'frost',
    palette: { primary: 0xcfeeff, secondary: 0x8fd0ff }, // ice white
    weight: 30,
    nameStyle: 'frost',
  },
  {
    id: 'storm',
    name: 'Storm',
    tier: 'rare',
    motif: 'storm',
    palette: { primary: 0x8fa2ff, secondary: 0xffe566 }, // thunder periwinkle, bolt yellow
    weight: 25,
    nameStyle: 'storm',
  },

  // epic
  {
    id: 'aurora',
    name: 'Aurora',
    tier: 'epic',
    motif: 'sky',
    palette: { primary: 0x5dffc0, secondary: 0xc27bff }, // northern-lights mint
    weight: 20,
    nameStyle: 'aurora',
  },
  {
    id: 'amethyst',
    name: 'Amethyst',
    tier: 'epic',
    motif: 'crystal',
    palette: { primary: 0xc06cff, secondary: 0xf0d4ff }, // gem violet
    weight: 12,
    nameStyle: 'amethyst',
  },
  {
    id: 'nebula',
    name: 'Nebula',
    tier: 'epic',
    motif: 'nebula',
    palette: { primary: 0xff5fb0, secondary: 0x5a6bff }, // star-cloud magenta
    weight: 8,
    nameStyle: 'nebula',
  },

  // legendary
  {
    id: 'eclipse',
    name: 'Eclipse',
    tier: 'legendary',
    motif: 'eclipse',
    palette: { primary: 0xff8a2b, secondary: 0xffe3a0 }, // corona orange
    weight: 6,
    nameStyle: 'eclipse',
  },
  {
    id: 'phoenix',
    name: 'Phoenix',
    tier: 'legendary',
    motif: 'phoenix',
    palette: { primary: 0xff4d3a, secondary: 0xffb347 }, // ember red
    weight: 3,
    nameStyle: 'phoenix',
  },
  {
    id: 'genesis',
    name: 'Genesis',
    tier: 'legendary',
    motif: 'genesis',
    palette: { primary: 0xffeaa8, secondary: 0x9fd8ff }, // first light, white-gold
    weight: 1,
    nameStyle: 'genesis',
  },
]

export const TIER_LABELS: Record<RarityTier, string> = {
  common: 'Common',
  uncommon: 'Uncommon',
  rare: 'Rare',
  epic: 'Epic',
  legendary: 'Legendary',
}

/**
 * Rarity colors per tier as 0xRRGGBB. They color rarity metadata only (tier label, tier pill, rarity badges in `ui`).
 * They no longer tint the 3D look or the aura's own accents: that is `Aura.palette`.
 */
export const TIER_COLORS: Record<RarityTier, number> = {
  common: 0x9aa3b2,
  uncommon: 0x5fd68a,
  rare: 0x4aa8ff,
  epic: 0xb26bff,
  legendary: 0xffb938,
}