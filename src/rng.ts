import type { Aura, RollResult } from './types.ts'

export function getTotalWeight(auras: readonly Aura[]): number {
  return auras.reduce((sum, aura) => sum + aura.weight, 0)
}

/**
 * Picks one aura using weighted randomness.
 * `random` must return a number in [0, 1); injectable for tests/seeding.
 */
export function rollAura(
  auras: readonly Aura[],
  random: () => number = Math.random,
): RollResult {
  const total = getTotalWeight(auras)
  if (auras.length === 0 || total <= 0) {
    throw new Error('rollAura: needs at least one aura with positive weight')
  }

  let target = random() * total
  let picked = auras[auras.length - 1]! // fallback guards float edge cases

  for (const aura of auras) {
    if (aura.weight <= 0) continue
    if (target < aura.weight) {
      picked = aura
      break
    }
    target -= aura.weight
  }

  const chance = picked.weight / total
  return {
    aura: picked,
    chance,
    oneIn: Math.round(1 / chance),
    rolledAt: Date.now(),
  }
}