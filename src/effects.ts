import * as THREE from 'three'
import { FIGURE_HEIGHT, type AnchorName, type AuraLayer, type Figure, type FocalContext } from './figure.ts'
import type { AuraMotif } from './types.ts'

/**
 * Aura effects: one `AuraLayer` per `AuraMotif`, plus `AuraFx`, the controller that keeps a figure dressed with the
 * always-on halo and the layer for the current motif. Pure Three.js, no DOM game state, no tiers: callers pass the
 * motif and the color. Used by both the stage and the preview pop-up so they always look the same.
 *
 * Layer rules:
 * - A layer owns and disposes everything it creates, except the shared soft `glow` texture (owned by the scene).
 * - Every color that should follow the accent goes in `accent` (material colors, emissive colors).
 * - Scatter is deterministic (`hash`), never `Math.random`, so a layer looks the same every time it mounts.
 * - Additive materials set `fog: false`; geometry rewritten every frame sets `frustumCulled = false`.
 * - `update` allocates nothing. `pop` (1 right after a roll, decaying) speeds a layer up and spreads it a little.
 * - Everything sits in figure space (feet at y = 0, `FIGURE_HEIGHT` tall), so layers mount on the `ground` anchor.
 * - Stay at least ~0.9 from the figure's axis wherever the arms can reach (the hands, see PROJECT_MAP). Things that
 *   sit behind the back (phoenix wings) or above the head are the exception.
 * - No ambient dust or sparkle field: every moving thing belongs to the motif and rides on the figure.
 *
 * Tier escalation (the motif tells auras of one tier apart, the tier tells how much is going on):
 * - common / uncommon: a handful of objects, one idea each, light and clean.
 * - rare: two or three cooperating parts (primary orbit + secondary ring / ground element / accents).
 * - epic: several parts with their own motion and a focal piece above the head or a painted texture.
 * - legendary: layered showpieces (up to about 30 objects), widest pop spread, heaviest presence.
 * Every layer keeps the figure readable: translucent, thin, or outside the body's silhouette.
 */

const TAU = Math.PI * 2
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smooth = (v: number): number => {
  const x = clamp01(v)
  return x * x * (3 - 2 * x)
}
/** Stable pseudo-random value in [0, 1) from a seed (integers or floats). */
const hash = (seed: number): number => {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

interface Ownership {
  own<T extends { dispose(): void }>(item: T): T
  release(): void
}

type Own = Ownership['own']

function ownership(): Ownership {
  const items: { dispose(): void }[] = []
  return {
    own<T extends { dispose(): void }>(item: T): T {
      items.push(item)
      return item
    },
    release(): void {
      for (const item of items) item.dispose()
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Shared building blocks (everything they create is registered with the caller's `own`)
// ---------------------------------------------------------------------------------------------------------------

/** A tinted additive sprite using the shared glow texture. Sprites share one static geometry, so only the material is owned. */
function glowSprite(
  own: Own,
  glow: THREE.Texture,
  color: THREE.Color,
  opacity: number,
): { sprite: THREE.Sprite; material: THREE.SpriteMaterial } {
  const material = own(
    new THREE.SpriteMaterial({
      map: glow,
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  )
  return { sprite: new THREE.Sprite(material), material }
}

/** A tinted additive, double-sided mesh material (rings, blades, discs). `params` can override anything. */
function additiveMaterial(
  own: Own,
  color: THREE.Color,
  opacity: number,
  params: THREE.MeshBasicMaterialParameters = {},
): THREE.MeshBasicMaterial {
  return own(
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      ...params,
    }),
  )
}

function canvasTexture(width: number, height: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  draw(canvas.getContext('2d')!)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/** Vertical rays that fade at the side edges, glow brightest near the hem and vanish toward the top. */
function curtainTexture(): THREE.CanvasTexture {
  return canvasTexture(64, 128, (g) => {
    for (let x = 0; x < 64; x++) {
      const edge = Math.sin((x / 63) * Math.PI)
      const ray = 0.4 + 0.6 * Math.abs(Math.sin(x * 0.45 + hash(x) * 3))
      const a = edge * ray
      const grad = g.createLinearGradient(0, 0, 0, 128)
      grad.addColorStop(0, 'rgba(255,255,255,0)')
      grad.addColorStop(0.35, `rgba(255,255,255,${0.5 * a})`)
      grad.addColorStop(0.82, `rgba(255,255,255,${0.95 * a})`)
      grad.addColorStop(1, 'rgba(255,255,255,0)')
      g.fillStyle = grad
      g.fillRect(x, 0, 1, 128)
    }
  })
}

/** Transparent middle, a bright thin limb at 0.31 of the radius, then a soft falloff: the corona of an eclipse. */
function coronaTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128)
    grad.addColorStop(0, 'rgba(255,255,255,0)')
    grad.addColorStop(0.26, 'rgba(255,255,255,0.15)')
    grad.addColorStop(0.31, 'rgba(255,255,255,1)')
    grad.addColorStop(0.38, 'rgba(255,255,255,0.45)')
    grad.addColorStop(0.55, 'rgba(255,255,255,0.14)')
    grad.addColorStop(0.8, 'rgba(255,255,255,0.03)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = grad
    g.fillRect(0, 0, 256, 256)
  })
}

/** A soft, blotchy band: clear in the middle (the figure stays visible), densest at 0.7 of the radius, clear at the rim. */
function mistTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    for (let i = 0; i < 70; i++) {
      const a = hash(i + 1) * TAU
      const r = 90 + (hash(i + 101) - 0.5) * 26
      const x = 128 + Math.cos(a) * r
      const y = 128 + Math.sin(a) * r
      const size = 16 + hash(i + 201) * 22
      const grad = g.createRadialGradient(x, y, 0, x, y, size)
      grad.addColorStop(0, `rgba(255,255,255,${0.14 + hash(i + 301) * 0.16})`)
      grad.addColorStop(1, 'rgba(255,255,255,0)')
      g.fillStyle = grad
      g.fillRect(x - size, y - size, size * 2, size * 2)
    }
    g.globalCompositeOperation = 'destination-in'
    const mask = g.createRadialGradient(128, 128, 0, 128, 128, 128)
    mask.addColorStop(0, 'rgba(0,0,0,0)')
    mask.addColorStop(0.42, 'rgba(0,0,0,0)')
    mask.addColorStop(0.62, 'rgba(0,0,0,1)')
    mask.addColorStop(0.8, 'rgba(0,0,0,1)')
    mask.addColorStop(0.98, 'rgba(0,0,0,0)')
    g.fillStyle = mask
    g.fillRect(0, 0, 256, 256)
  })
}

/**
 * A painted spiral galaxy: `arms` log-spiral arms of soft dots plus a faint haze, with the middle (inside `hole`, a
 * fraction of the radius) cleared so a disc can ring a figure without covering it. White, so the material tints it.
 */
function nebulaTexture(seed: number, arms: number, hole: number): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    g.globalCompositeOperation = 'lighter'
    const haze = g.createRadialGradient(128, 128, 0, 128, 128, 128)
    haze.addColorStop(0, 'rgba(255,255,255,0.22)')
    haze.addColorStop(0.5, 'rgba(255,255,255,0.08)')
    haze.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = haze
    g.fillRect(0, 0, 256, 256)
    for (let i = 0; i < 420; i++) {
      const arm = i % arms
      const u = hash(seed + i * 3.1)
      const r = hole * 0.6 + (1 - hole * 0.6) * u
      const theta = (arm / arms) * TAU + u * TAU * 1.15 + (hash(seed + i * 7.7) - 0.5) * 0.55 * (0.4 + u)
      const x = 128 + Math.cos(theta) * r * 118
      const y = 128 + Math.sin(theta) * r * 118
      const size = 2.5 + hash(seed + i * 5.3) * (4 + (1 - u) * 5)
      const a = (0.2 + 0.55 * hash(seed + i * 9.1)) * (1 - u * 0.55)
      const dot = g.createRadialGradient(x, y, 0, x, y, size)
      dot.addColorStop(0, `rgba(255,255,255,${a})`)
      dot.addColorStop(1, 'rgba(255,255,255,0)')
      g.fillStyle = dot
      g.fillRect(x - size, y - size, size * 2, size * 2)
    }
    g.globalCompositeOperation = 'destination-in'
    const mask = g.createRadialGradient(128, 128, 0, 128, 128, 128)
    mask.addColorStop(0, 'rgba(0,0,0,0)')
    mask.addColorStop(hole * 0.8, 'rgba(0,0,0,0)')
    mask.addColorStop(Math.min(hole + 0.12, 0.9), 'rgba(0,0,0,1)')
    mask.addColorStop(0.88, 'rgba(0,0,0,1)')
    mask.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = mask
    g.fillRect(0, 0, 256, 256)
  })
}

/**
 * A tapered flame / ray blade in the XY plane: root at the origin, tip at (0, 1), widest (about 0.75 * `w` each side)
 * a third of the way up. Vertex colors fade it toward the tip (with additive blending darker = more see-through).
 * Scale it (width, length) per blade; point it with a pivot group rotation.
 */
function bladeGeometry(w: number, tipFade = 0.85): THREE.ShapeGeometry {
  const shape = new THREE.Shape()
  shape.moveTo(0, 0)
  shape.bezierCurveTo(w, 0.16, w * 0.8, 0.62, 0, 1)
  shape.bezierCurveTo(-w * 0.8, 0.62, -w, 0.16, 0, 0)
  const geometry = new THREE.ShapeGeometry(shape, 10)
  const position = geometry.getAttribute('position')
  const colors = new Float32Array(position.count * 3)
  for (let i = 0; i < position.count; i++) {
    const c = 1 - tipFade * clamp01(position.getY(i))
    colors[i * 3] = c
    colors[i * 3 + 1] = c
    colors[i * 3 + 2] = c
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geometry
}

/**
 * A thin curved band on the unit cylinder (radius 1, centered on y = 0) that tapers to nothing at both ends and is
 * brightest toward its head (`headAtEnd`: the end at the larger angle). Positions are `(cos a, y, sin a)` for a from 0
 * to `arc`; scale x/z for the radius. Vertex-colored for additive blending.
 */
function streakGeometry(arc: number, halfHeight: number, segments: number, headAtEnd: boolean): THREE.BufferGeometry {
  const positions = new Float32Array((segments + 1) * 2 * 3)
  const colors = new Float32Array((segments + 1) * 2 * 3)
  const index: number[] = []
  for (let i = 0; i <= segments; i++) {
    const u = i / segments
    const a = u * arc
    const taper = Math.sin(u * Math.PI)
    const h = halfHeight * taper
    const head = headAtEnd ? u : 1 - u
    const c = taper * (0.25 + 0.75 * head)
    const k = i * 6
    positions[k] = Math.cos(a)
    positions[k + 1] = h
    positions[k + 2] = Math.sin(a)
    positions[k + 3] = Math.cos(a)
    positions[k + 4] = -h
    positions[k + 5] = Math.sin(a)
    for (let j = 0; j < 6; j++) colors[k + j] = c
    if (i < segments) {
      const v = i * 2
      index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setIndex(index)
  return geometry
}

interface Riser {
  readonly points: THREE.Points
  readonly material: THREE.PointsMaterial
  update(dt: number, pop: number): void
}

/**
 * A few soft points that rise from the feet past the head, fading in and out (vertex colors). These belong to a motif
 * (embers, sparks): they are few, they ride on the figure, and they are never an ambient field.
 */
function createRiser(
  own: Own,
  glow: THREE.Texture,
  color: THREE.Color,
  o: {
    count: number
    seed: number
    size: number
    rise: number
    rMin: number
    rMax: number
    rateMin: number
    rateMax: number
    drift: number
  },
): Riser {
  const positions = new Float32Array(o.count * 3)
  const colors = new Float32Array(o.count * 3)
  const motes = Array.from({ length: o.count }, (_, i) => ({
    life: (i + hash(o.seed + i)) / o.count, // evenly staggered, so the column is never empty
    rate: o.rateMin + hash(o.seed + i + 11) * (o.rateMax - o.rateMin),
    angle: hash(o.seed + i + 21) * TAU,
    radius: o.rMin + hash(o.seed + i + 31) * (o.rMax - o.rMin),
    drift: (hash(o.seed + i + 41) - 0.5) * o.drift,
  }))
  const geometry = own(new THREE.BufferGeometry())
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const material = own(
    new THREE.PointsMaterial({
      map: glow,
      color,
      size: o.size,
      transparent: true,
      opacity: 0.9,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  )
  const points = new THREE.Points(geometry, material)
  points.frustumCulled = false
  return {
    points,
    material,
    update(dt: number, pop: number): void {
      for (let i = 0; i < o.count; i++) {
        const mote = motes[i]!
        mote.life += dt * mote.rate * (1 + pop * 3)
        if (mote.life >= 1) mote.life -= 1
        mote.angle += dt * mote.drift
        const r = mote.radius * (1 + pop * 0.2)
        positions[i * 3] = Math.cos(mote.angle) * r
        positions[i * 3 + 1] = 0.05 + mote.life * o.rise
        positions[i * 3 + 2] = Math.sin(mote.angle) * r
        const fade = smooth(mote.life / 0.15) * smooth((1 - mote.life) / 0.3)
        colors[i * 3] = fade
        colors[i * 3 + 1] = fade
        colors[i * 3 + 2] = fade
      }
      geometry.getAttribute('position').needsUpdate = true
      geometry.getAttribute('color').needsUpdate = true
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Halo: the always-on soft glow behind the chest
// ---------------------------------------------------------------------------------------------------------------

function createHaloLayer(glow: THREE.Texture, color: THREE.Color, strength: number): AuraLayer {
  const material = new THREE.SpriteMaterial({
    map: glow,
    color,
    transparent: true,
    opacity: 0.35 * strength,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  })
  const sprite = new THREE.Sprite(material)
  sprite.scale.setScalar(4)
  return {
    object: sprite,
    accent: [material.color],
    update({ pop, hover }: FocalContext): void {
      sprite.scale.setScalar(4 + pop * 1.8)
      material.opacity = Math.min(1, (0.3 + pop * 0.45 + hover * 0.08) * strength)
    },
    dispose(): void {
      material.dispose() // the glow texture belongs to the scene
    },
  }
}

// ===============================================================================================================
// COMMON (grey): clean and light, one idea each, a handful of objects
// ===============================================================================================================

// ---------------------------------------------------------------------------------------------------------------
// stone (Pebble): a few faceted rocks orbiting the waist
// ---------------------------------------------------------------------------------------------------------------

function createStoneLayer(color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const material = own(
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.12,
      roughness: 0.85,
      metalness: 0.05,
      flatShading: true,
    }),
  )
  const chunky = own(new THREE.DodecahedronGeometry(1))
  const angular = own(new THREE.IcosahedronGeometry(1))

  // A gently tilted orbit plane around the waist.
  const ring = new THREE.Group()
  ring.position.y = 1.0
  ring.rotation.set(0.1, 0, 0.14)

  const COUNT = 6
  const rocks = Array.from({ length: COUNT }, (_, i) => {
    const mesh = new THREE.Mesh(i % 2 === 0 ? chunky : angular, material)
    const size = 0.065 + hash(i + 1) * 0.045
    mesh.scale.set(size, size * (0.7 + hash(i + 11) * 0.3), size)
    ring.add(mesh)
    return {
      mesh,
      angle: (i / COUNT) * TAU + hash(i + 21) * 0.3,
      radius: 0.8 + (i % 2) * 0.1 + hash(i + 31) * 0.05,
      lift: (hash(i + 41) - 0.5) * 0.3,
      phase: hash(i + 51) * TAU,
      spin: 0.4 + hash(i + 61) * 0.6,
    }
  })

  return {
    object: ring,
    accent: [material.color, material.emissive],
    update({ t, dt, pop }: FocalContext): void {
      const speed = 0.4 + pop * 1.6
      for (const rock of rocks) {
        rock.angle += dt * speed
        const r = rock.radius * (1 + pop * 0.2)
        rock.mesh.position.set(
          Math.cos(rock.angle) * r,
          rock.lift + Math.sin(t * 1.1 + rock.phase) * 0.05 + pop * 0.1,
          Math.sin(rock.angle) * r,
        )
        rock.mesh.rotation.x += dt * rock.spin
        rock.mesh.rotation.y += dt * rock.spin * 0.7
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// mist (Mist): three soft fog bands ringing the figure at knee, waist and shoulder height
// ---------------------------------------------------------------------------------------------------------------

function createMistLayer(color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()
  const map = own(mistTexture())
  const geometry = own(new THREE.PlaneGeometry(1, 1))
  geometry.rotateX(-Math.PI / 2) // lying flat; the mesh scale is the band's diameter

  // The band's densest ring sits at 0.7 of its radius, so size 2.7 puts it at about 0.95 from the axis.
  const bands = [
    { y: 0.42, size: 2.7, speed: 0.12 },
    { y: 0.98, size: 3.0, speed: -0.09 },
    { y: 1.46, size: 2.5, speed: 0.15 },
  ].map((band, i) => {
    const material = own(
      new THREE.MeshBasicMaterial({
        map,
        color,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      }),
    )
    const mesh = new THREE.Mesh(geometry, material)
    mesh.rotation.order = 'YXZ'
    mesh.rotation.set((hash(i + 5) - 0.5) * 0.12, hash(i + 1) * TAU, (hash(i + 9) - 0.5) * 0.1)
    root.add(mesh)
    return { ...band, mesh, material, phase: hash(i + 11) * TAU }
  })

  return {
    object: root,
    accent: bands.map((b) => b.material.color),
    update({ t, dt, pop }: FocalContext): void {
      for (const band of bands) {
        band.mesh.rotation.y += dt * band.speed * (1 + pop * 4)
        const breathe = 1 + Math.sin(t * 0.5 + band.phase) * 0.06 + pop * 0.25
        band.mesh.scale.set(band.size * breathe, 1, band.size * breathe)
        band.mesh.position.y = band.y + Math.sin(t * 0.4 + band.phase) * 0.04
        band.material.opacity = 0.26 + Math.sin(t * 0.6 + band.phase) * 0.06 + pop * 0.1
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// wind (Breeze): three long tapered streaks swirling in opposite directions, and four short ones darting past
// ---------------------------------------------------------------------------------------------------------------

function createWindLayer(color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()
  const longMaterial = additiveMaterial(own, color, 0.8, { vertexColors: true })
  const shortMaterial = additiveMaterial(own, color, 0.6, { vertexColors: true })
  const longForward = own(streakGeometry(2.1, 0.03, 28, true))
  const longBackward = own(streakGeometry(2.1, 0.03, 28, false))
  const shortForward = own(streakGeometry(0.8, 0.02, 14, true))
  const shortBackward = own(streakGeometry(0.8, 0.02, 14, false))

  const specs = [
    { y: 0.55, r: 1.0, dir: 1, speed: 0.9, long: true },
    { y: 1.05, r: 1.08, dir: -1, speed: 0.75, long: true },
    { y: 1.55, r: 0.98, dir: 1, speed: 1.05, long: true },
    { y: 0.3, r: 1.15, dir: -1, speed: 1.7, long: false },
    { y: 0.8, r: 1.18, dir: 1, speed: 1.5, long: false },
    { y: 1.3, r: 1.14, dir: -1, speed: 1.8, long: false },
    { y: 1.8, r: 1.12, dir: 1, speed: 1.6, long: false },
  ]
  const streaks = specs.map((spec, i) => {
    const geometry = spec.long
      ? spec.dir > 0
        ? longForward
        : longBackward
      : spec.dir > 0
        ? shortForward
        : shortBackward
    const mesh = new THREE.Mesh(geometry, spec.long ? longMaterial : shortMaterial)
    mesh.scale.set(spec.r, 1, spec.r)
    root.add(mesh)
    return { ...spec, mesh, phase: hash(i + 1) * TAU, tilt: (hash(i + 21) - 0.5) * 0.3 }
  })

  return {
    object: root,
    accent: [longMaterial.color, shortMaterial.color],
    update({ t, dt, pop }: FocalContext): void {
      for (const streak of streaks) {
        streak.phase += streak.dir * dt * streak.speed * (1 + pop * 2.2)
        const r = streak.r * (1 + pop * 0.15)
        streak.mesh.scale.set(r, 1, r)
        streak.mesh.rotation.set(streak.tilt, -streak.phase, 0)
        streak.mesh.position.y = streak.y + Math.sin(t * 0.9 + streak.phase * 0.5) * 0.06 + pop * 0.05
      }
    },
    dispose: release,
  }
}

// ===============================================================================================================
// UNCOMMON (green): still light, a little more life
// ===============================================================================================================

// ---------------------------------------------------------------------------------------------------------------
// leaf (Sprout): leaves spiral slowly upward around the figure and fade in and out
// ---------------------------------------------------------------------------------------------------------------

function createLeafLayer(color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const shape = new THREE.Shape()
  shape.moveTo(0, -0.5)
  shape.bezierCurveTo(0.36, -0.22, 0.3, 0.24, 0, 0.5)
  shape.bezierCurveTo(-0.3, 0.24, -0.36, -0.22, 0, -0.5)
  const geometry = own(new THREE.ShapeGeometry(shape, 8))
  const material = own(
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.25,
      roughness: 0.6,
      side: THREE.DoubleSide,
    }),
  )

  const root = new THREE.Group()
  const COUNT = 9
  const rise = FIGURE_HEIGHT + 0.1
  const leaves = Array.from({ length: COUNT }, (_, i) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.rotation.order = 'YXZ'
    root.add(mesh)
    return {
      mesh,
      life: i / COUNT, // 0..1 along the climb, evenly staggered so the column is never empty
      rate: 0.065 + hash(i + 1) * 0.03,
      angle: hash(i + 11) * TAU,
      turns: 0.7 + hash(i + 21) * 0.5,
      radius: 0.62 + hash(i + 31) * 0.3,
      size: 0.2 + hash(i + 41) * 0.1,
      phase: hash(i + 51) * TAU,
    }
  })

  return {
    object: root,
    accent: [material.color, material.emissive],
    update({ t, dt, pop }: FocalContext): void {
      for (const leaf of leaves) {
        leaf.life += dt * leaf.rate * (1 + pop * 2.5)
        if (leaf.life >= 1) leaf.life -= 1
        const life = leaf.life
        const angle = leaf.angle + life * leaf.turns * TAU
        const r = leaf.radius * (1 + pop * 0.15) + Math.sin(life * TAU * 2 + leaf.phase) * 0.05
        leaf.mesh.position.set(Math.cos(angle) * r, 0.1 + life * rise, Math.sin(angle) * r)
        const fade = smooth(life / 0.12) * smooth((1 - life) / 0.25)
        leaf.mesh.scale.setScalar(Math.max(leaf.size * fade, 0.0001))
        // Faces outward like petals on a cylinder, fluttering and rocking a little.
        leaf.mesh.rotation.set(
          Math.sin(t * 1.3 + leaf.phase) * 0.5,
          -angle + Math.PI / 2,
          Math.sin(t * 0.9 + leaf.phase) * 0.8,
        )
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// bloom (Blossom): a flower of petals lying around the feet that opens and closes, with a few petals drifting up
// ---------------------------------------------------------------------------------------------------------------

function createBloomLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  // One petal: a pointed oval lying flat on the ground, pointing +x, one unit long (scaled per use).
  const shape = new THREE.Shape()
  shape.moveTo(0, 0)
  shape.bezierCurveTo(0.2, 0.2, 0.75, 0.22, 1, 0)
  shape.bezierCurveTo(0.75, -0.22, 0.2, -0.2, 0, 0)
  const petalGeometry = own(new THREE.ShapeGeometry(shape, 8))
  petalGeometry.rotateX(-Math.PI / 2)
  const petalMaterial = own(
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.3,
      roughness: 0.55,
      side: THREE.DoubleSide,
    }),
  )

  // The flower: petals hinge at a ring around the feet. A tilt about z lifts the tip.
  const PETALS = 8
  const HINGE_R = 0.32
  const PETAL_LEN = 0.55
  const petals = Array.from({ length: PETALS }, (_, i) => {
    const angle = (i / PETALS) * TAU
    const pivot = new THREE.Group()
    pivot.position.set(Math.cos(angle) * HINGE_R, 0.02, Math.sin(angle) * HINGE_R)
    const mesh = new THREE.Mesh(petalGeometry, petalMaterial)
    mesh.scale.setScalar(PETAL_LEN)
    pivot.add(mesh)
    root.add(pivot)
    return { pivot, angle, lag: (i % 2) * 0.12 }
  })

  // A soft glow disc at the center of the flower.
  const discGeometry = own(new THREE.PlaneGeometry(1, 1))
  discGeometry.rotateX(-Math.PI / 2)
  const discMaterial = additiveMaterial(own, color, 0.5, { map: glow })
  const disc = new THREE.Mesh(discGeometry, discMaterial)
  disc.position.y = 0.03
  disc.scale.setScalar(1.5)
  root.add(disc)

  // A few petals that lift off, drift up and fade.
  const LIFTED = 4
  const rise = FIGURE_HEIGHT * 0.9
  const lifted = Array.from({ length: LIFTED }, (_, i) => {
    const mesh = new THREE.Mesh(petalGeometry, petalMaterial)
    mesh.rotation.order = 'YXZ'
    root.add(mesh)
    return {
      mesh,
      life: i / LIFTED,
      rate: 0.08 + hash(i + 1) * 0.04,
      angle: hash(i + 11) * TAU,
      turns: 0.4 + hash(i + 21) * 0.3,
      radius: 0.7 + hash(i + 31) * 0.2,
      size: 0.2 + hash(i + 41) * 0.08,
      phase: hash(i + 51) * TAU,
    }
  })

  let clock = 0
  return {
    object: root,
    accent: [petalMaterial.color, petalMaterial.emissive, discMaterial.color],
    update({ t, dt, pop }: FocalContext): void {
      clock += dt * (1 + pop * 1.5)
      const breathe = 0.5 + 0.5 * Math.sin(clock * 0.7)
      for (const petal of petals) {
        const open = 0.25 + 0.5 * smooth(breathe + petal.lag) + pop * 0.3
        petal.pivot.rotation.set(0, -petal.angle, open)
      }
      discMaterial.opacity = Math.min(1, 0.4 + breathe * 0.2 + pop * 0.3)
      disc.scale.setScalar(1.4 + breathe * 0.25 + pop * 0.5)

      for (const petal of lifted) {
        petal.life += dt * petal.rate * (1 + pop * 2.5)
        if (petal.life >= 1) petal.life -= 1
        const angle = petal.angle + petal.life * petal.turns * TAU
        const r = petal.radius * (1 + pop * 0.15)
        petal.mesh.position.set(Math.cos(angle) * r, 0.1 + petal.life * rise, Math.sin(angle) * r)
        const fade = smooth(petal.life / 0.15) * smooth((1 - petal.life) / 0.3)
        petal.mesh.scale.setScalar(Math.max(petal.size * fade, 0.0001))
        petal.mesh.rotation.set(t * 0.8 + petal.phase, t * 0.5 + petal.phase, Math.sin(t + petal.phase) * 0.6)
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// firefly (Firefly): small lights wandering on slow loops around the figure, each pulsing on its own phase
// ---------------------------------------------------------------------------------------------------------------

function createFireflyLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()
  const COUNT = 8
  const flies = Array.from({ length: COUNT }, (_, i) => {
    const { sprite, material } = glowSprite(own, glow, color, 0.6)
    root.add(sprite)
    return {
      sprite,
      material,
      base: hash(i + 1) * TAU,
      swing: 0.6 + hash(i + 11) * 0.5,
      swingRate: 0.2 + hash(i + 21) * 0.2,
      drift: (hash(i + 31) - 0.5) * 0.25,
      radius: 1.05 + (hash(i + 41) - 0.5) * 0.1,
      wobble: 0.12 + hash(i + 51) * 0.08,
      wobbleRate: 0.3 + hash(i + 61) * 0.3,
      y: 0.4 + (i / (COUNT - 1)) * 1.35,
      bob: 0.12 + hash(i + 71) * 0.1,
      bobRate: 0.25 + hash(i + 81) * 0.25,
      pulseRate: 1.1 + hash(i + 91) * 1.2,
      phase: hash(i + 101) * TAU,
    }
  })

  let clock = 0
  return {
    object: root,
    accent: flies.map((f) => f.material.color),
    update({ dt, pop }: FocalContext): void {
      clock += dt * (1 + pop * 1.5)
      for (const fly of flies) {
        const angle = fly.base + Math.sin(clock * fly.swingRate + fly.phase) * fly.swing + clock * fly.drift
        const r = (fly.radius + Math.sin(clock * fly.wobbleRate + fly.phase * 2) * fly.wobble) * (1 + pop * 0.2)
        const y = fly.y + Math.sin(clock * fly.bobRate + fly.phase * 3) * fly.bob
        fly.sprite.position.set(Math.cos(angle) * r, y, Math.sin(angle) * r)
        const pulse = 0.5 + 0.5 * Math.sin(clock * fly.pulseRate + fly.phase)
        fly.material.opacity = Math.min(1, 0.2 + 0.8 * pulse * pulse + pop * 0.2)
        fly.sprite.scale.setScalar(0.16 + 0.14 * pulse + pop * 0.06)
      }
    },
    dispose: release,
  }
}

// ===============================================================================================================
// RARE (blue): two or three cooperating parts
// ===============================================================================================================

// ---------------------------------------------------------------------------------------------------------------
// water (Tide): three traveling wave rings of beads (chest, hip, shoulder) plus ripples spreading on the ground
// ---------------------------------------------------------------------------------------------------------------

function createWaterLayer(color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  const SEGMENTS = 72
  const beadGeometry = own(new THREE.SphereGeometry(1, 10, 8))
  const beadMaterial = own(
    new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.4, roughness: 0.15, metalness: 0.1 }),
  )

  // A wave is a closed line whose height travels around the figure, with beads riding it (larger on the crests).
  const waves = [
    { y: 0.98, radius: 0.82, crests: 3, amp: 0.1, speed: 1.8, dir: 1, beads: 8, size: 0.04, opacity: 0.55 },
    { y: 0.52, radius: 0.98, crests: 4, amp: 0.06, speed: 1.4, dir: -1, beads: 5, size: 0.03, opacity: 0.4 },
    { y: 1.42, radius: 0.95, crests: 2, amp: 0.07, speed: 1.1, dir: 1, beads: 3, size: 0.026, opacity: 0.35 },
  ].map((spec) => {
    const positions = new Float32Array(SEGMENTS * 3)
    const geometry = own(new THREE.BufferGeometry())
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const material = own(new THREE.LineBasicMaterial({ color, transparent: true, opacity: spec.opacity, fog: false }))
    const line = new THREE.LineLoop(geometry, material)
    line.frustumCulled = false // rewritten every frame, so the initial bounds mean nothing
    root.add(line)
    const beads = Array.from({ length: spec.beads }, (_, i) => {
      const mesh = new THREE.Mesh(beadGeometry, beadMaterial)
      root.add(mesh)
      return { mesh, angle: (i / spec.beads) * TAU }
    })
    return { ...spec, positions, geometry, material, beads, drift: 0 }
  })

  // Ripples: flat rings that spread across the pedestal top and fade.
  const rippleGeometry = own(new THREE.RingGeometry(0.96, 1, 64))
  const ripples = [0, 0.33, 0.66].map((offset) => {
    const material = own(
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        fog: false,
      }),
    )
    const mesh = new THREE.Mesh(rippleGeometry, material)
    mesh.rotation.x = -Math.PI / 2
    mesh.position.y = 0.012
    root.add(mesh)
    return { mesh, material, offset }
  })

  return {
    object: root,
    accent: [beadMaterial.color, beadMaterial.emissive, ...waves.map((w) => w.material.color), ...ripples.map((r) => r.material.color)],
    update({ t, dt, pop }: FocalContext): void {
      for (const wave of waves) {
        wave.drift += wave.dir * dt * (0.5 + pop * 1.5)
        const radius = wave.radius * (1 + pop * 0.18)
        const amp = wave.amp * (1 + pop * 0.8)
        const travel = t * wave.speed * wave.dir

        for (let i = 0; i < SEGMENTS; i++) {
          const a = (i / SEGMENTS) * TAU
          wave.positions[i * 3] = Math.cos(a) * radius
          wave.positions[i * 3 + 1] = wave.y + Math.sin(a * wave.crests - travel) * amp
          wave.positions[i * 3 + 2] = Math.sin(a) * radius
        }
        wave.geometry.getAttribute('position').needsUpdate = true

        for (const bead of wave.beads) {
          const a = bead.angle + wave.drift
          const c = Math.sin(a * wave.crests - travel)
          bead.mesh.position.set(Math.cos(a) * radius, wave.y + c * amp, Math.sin(a) * radius)
          const s = wave.size * (1 + 0.35 * c)
          bead.mesh.scale.set(s, s * 1.25, s)
        }
      }

      for (const ripple of ripples) {
        const p = (t * 0.28 + ripple.offset) % 1
        ripple.mesh.scale.setScalar(0.35 + p * 1.0)
        ripple.material.opacity = Math.min(1, Math.pow(1 - p, 1.6) * 0.45 * (1 + pop))
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// frost (Frost): ice shards in two counter-turning rings, a frosted ground ring, ice spikes and twinkling glints
// ---------------------------------------------------------------------------------------------------------------

function createFrostLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  const shardGeometry = own(new THREE.OctahedronGeometry(1))
  const shardMaterial = own(
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.35,
      roughness: 0.15,
      metalness: 0.2,
      flatShading: true,
      transparent: true,
      opacity: 0.9,
    }),
  )

  // Shards hover with their long axis pointing away from the figure and slowly roll about it.
  function makeShard(angle: number, y: number, radius: number, width: number, length: number, speed: number, i: number) {
    const pivot = new THREE.Group()
    const mesh = new THREE.Mesh(shardGeometry, shardMaterial)
    mesh.scale.set(width, length, width)
    mesh.rotation.set(0, 0, Math.PI / 2) // the long axis now runs along the pivot's +x, which points outward
    pivot.add(mesh)
    root.add(pivot)
    return { pivot, mesh, angle, y, radius, speed, phase: hash(i + 61) * TAU }
  }
  const big = Array.from({ length: 6 }, (_, i) => makeShard((i / 6) * TAU, 1.12, 0.95, 0.07, 0.3, 0.3, i))
  const small = Array.from({ length: 6 }, (_, i) =>
    makeShard((i / 6) * TAU + 0.5, 0.5, 1.0, 0.045, 0.19, -0.42, i + 10),
  )

  // Ice spikes grow and shrink on the ground just outside the ring of small shards.
  const spikes = Array.from({ length: 6 }, (_, i) => {
    const mesh = new THREE.Mesh(shardGeometry, shardMaterial)
    const a = (i / 6) * TAU + 0.26
    mesh.position.set(Math.cos(a) * 1.2, 0, Math.sin(a) * 1.2)
    root.add(mesh)
    return { mesh, height: 0.16 + hash(i + 71) * 0.1, phase: hash(i + 81) * TAU }
  })

  // The frosted ground ring and a second, pulsing one.
  const ringGeometry = own(new THREE.RingGeometry(0.97, 1, 96))
  const rings = [
    { radius: 1.0, material: additiveMaterial(own, color, 0.5), pulse: 0 },
    { radius: 1.25, material: additiveMaterial(own, color, 0.3), pulse: 0.1 },
  ].map((ring) => {
    const mesh = new THREE.Mesh(ringGeometry, ring.material)
    mesh.rotation.x = -Math.PI / 2
    mesh.position.y = 0.012
    root.add(mesh)
    return { ...ring, mesh }
  })

  // Glints twinkle just past the tips of four of the big shards.
  const glints = [0, 1, 3, 4].map((shardIndex, i) => {
    const { sprite, material } = glowSprite(own, glow, color, 0)
    root.add(sprite)
    return { sprite, material, shardIndex, phase: hash(i + 91) * TAU, rate: 1.6 + hash(i + 101) * 1.2 }
  })

  const shards = [...big, ...small] // built once, so update never builds an array

  let clock = 0
  return {
    object: root,
    accent: [
      shardMaterial.color,
      shardMaterial.emissive,
      ...rings.map((r) => r.material.color),
      ...glints.map((g) => g.material.color),
    ],
    update({ dt, pop }: FocalContext): void {
      clock += dt * (1 + pop * 1.5)
      const spread = 1 + pop * 0.2

      for (const shard of shards) {
        shard.angle += dt * shard.speed * (1 + pop * 2)
        const r = shard.radius * spread
        shard.pivot.position.set(
          Math.cos(shard.angle) * r,
          shard.y + Math.sin(clock * 0.9 + shard.phase) * 0.05 + pop * 0.08,
          Math.sin(shard.angle) * r,
        )
        shard.pivot.rotation.y = -shard.angle
        shard.mesh.rotation.x = clock * 0.6 + shard.phase
      }

      for (const spike of spikes) {
        const h = spike.height * (0.75 + 0.25 * Math.sin(clock * 0.8 + spike.phase)) * (1 + pop * 0.5)
        spike.mesh.scale.set(0.05, h, 0.05)
        spike.mesh.position.y = h
      }

      for (const ring of rings) {
        ring.mesh.scale.setScalar(ring.radius * (1 + Math.sin(clock * 0.9) * ring.pulse + pop * 0.2))
        ring.material.opacity = Math.min(1, (ring.pulse > 0 ? 0.28 + Math.sin(clock * 0.9) * 0.08 : 0.5) + pop * 0.25)
      }

      for (const glint of glints) {
        const shard = big[glint.shardIndex]!
        const out = (shard.radius + 0.3) * spread
        glint.sprite.position.set(Math.cos(shard.angle) * out, shard.y + 0.04, Math.sin(shard.angle) * out)
        const s = Math.max(0, Math.sin(clock * glint.rate + glint.phase))
        const twinkle = s * s * s * s * s * s
        glint.material.opacity = Math.min(1, twinkle * (0.9 + pop * 0.1))
        glint.sprite.scale.setScalar(0.1 + twinkle * 0.3)
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// storm (Storm): two tilted electric rings turning against each other, jagged bolts flickering along them, ground glow
// ---------------------------------------------------------------------------------------------------------------

function createStormLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  // A faint glow on the ground that brightens with every strike.
  const groundGeometry = own(new THREE.PlaneGeometry(1, 1))
  groundGeometry.rotateX(-Math.PI / 2)
  const groundMaterial = additiveMaterial(own, color, 0.25, { map: glow })
  const ground = new THREE.Mesh(groundGeometry, groundMaterial)
  ground.position.y = 0.02
  ground.scale.setScalar(2.8)
  root.add(ground)

  const ringGeometry = own(new THREE.TorusGeometry(1, 0.012, 6, 96))
  ringGeometry.rotateX(Math.PI / 2) // lying flat, radius 1 (scaled per ring)

  const SEG = 8
  interface Bolt {
    readonly spin: THREE.Group
    readonly positions: Float32Array
    readonly geometry: THREE.BufferGeometry
    readonly material: THREE.LineBasicMaterial
    readonly line: THREE.Line
    readonly flash: THREE.Sprite
    readonly flashMaterial: THREE.SpriteMaterial
    readonly radius: number
    readonly span: number
    step: number
  }
  const bolts: Bolt[] = []

  const rings = [
    { y: 1.0, radius: 0.95, tilt: [0.28, 0, 0.1], speed: 0.5 },
    { y: 1.5, radius: 0.9, tilt: [-0.3, 0, -0.2], speed: -0.7 },
  ].map((spec, ringIndex) => {
    const tilt = new THREE.Group()
    tilt.position.y = spec.y
    tilt.rotation.set(spec.tilt[0]!, spec.tilt[1]!, spec.tilt[2]!)
    const spin = new THREE.Group() // turns about the tilted axis; its children share the ring's plane
    tilt.add(spin)
    root.add(tilt)

    const material = additiveMaterial(own, color, 0.6)
    const mesh = new THREE.Mesh(ringGeometry, material)
    mesh.scale.setScalar(spec.radius)
    spin.add(mesh)

    // Two bolts per ring: a jagged polyline along the ring, redrawn at a fixed flicker rate.
    for (let k = 0; k < 2; k++) {
      const positions = new Float32Array((SEG + 1) * 3)
      const geometry = own(new THREE.BufferGeometry())
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      const boltMaterial = own(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
      )
      const line = new THREE.Line(geometry, boltMaterial)
      line.frustumCulled = false // rewritten at every flicker
      spin.add(line)
      const { sprite, material: flashMaterial } = glowSprite(own, glow, color, 0)
      spin.add(sprite)
      bolts.push({
        spin,
        positions,
        geometry,
        material: boltMaterial,
        line,
        flash: sprite,
        flashMaterial,
        radius: spec.radius,
        span: 0.5 + hash(ringIndex * 2 + k + 1) * 0.35,
        step: -1,
      })
    }
    return { spin, material, speed: spec.speed }
  })

  let clock = 0
  let strikes = 0
  return {
    object: root,
    accent: [
      groundMaterial.color,
      ...rings.map((r) => r.material.color),
      ...bolts.map((b) => b.material.color),
      ...bolts.map((b) => b.flashMaterial.color),
    ],
    update({ dt, pop }: FocalContext): void {
      clock += dt * (1 + pop * 1.5)
      for (const ring of rings) {
        ring.spin.rotation.y += dt * ring.speed * (1 + pop * 2)
        ring.material.opacity = Math.min(1, 0.5 + Math.sin(clock * 3.1) * 0.08 + pop * 0.3)
      }

      const step = Math.floor(clock * 14)
      strikes = 0
      for (let i = 0; i < bolts.length; i++) {
        const bolt = bolts[i]!
        const struck = pop > 0.3 || hash(step * 0.71 + i * 13.3) > 0.5
        if (bolt.step !== step) {
          bolt.step = step
          const start = hash(step * 1.9 + i * 7.1) * TAU
          for (let k = 0; k <= SEG; k++) {
            const edge = k === 0 || k === SEG
            const a = start + (k / SEG) * bolt.span
            const r = bolt.radius * (1 + (edge ? 0 : (hash(step * 5.1 + i * 11 + k) - 0.5) * 0.2))
            bolt.positions[k * 3] = Math.cos(a) * r
            bolt.positions[k * 3 + 1] = edge ? 0 : (hash(step * 3.7 + i * 17 + k * 2.3) - 0.5) * 0.34
            bolt.positions[k * 3 + 2] = Math.sin(a) * r
          }
          bolt.geometry.getAttribute('position').needsUpdate = true
          const mid = start + bolt.span / 2
          bolt.flash.position.set(Math.cos(mid) * bolt.radius, 0, Math.sin(mid) * bolt.radius)
        }
        bolt.material.opacity = struck ? 0.95 : 0
        bolt.flashMaterial.opacity = struck ? 0.55 + pop * 0.3 : 0
        bolt.flash.scale.setScalar(0.4 + pop * 0.2)
        if (struck) strikes++
      }

      groundMaterial.opacity = Math.min(1, 0.2 + strikes * 0.1 + pop * 0.25)
      ground.scale.setScalar(2.8 * (1 + pop * 0.2))
    },
    dispose: release,
  }
}

// ===============================================================================================================
// EPIC (violet): several parts with their own motion and a focal piece
// ===============================================================================================================

// ---------------------------------------------------------------------------------------------------------------
// sky (Aurora): curtains of light in two counter-turning layers, a crown ring overhead, motes rising through them
// ---------------------------------------------------------------------------------------------------------------

function createSkyLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  // Curtains: open arcs of a cylinder painted with soft vertical rays. Three close in, two taller ones further out.
  const curtainMap = own(curtainTexture())
  const innerGeometry = own(new THREE.CylinderGeometry(0.8, 0.8, 1.7, 24, 1, true, 0, 1.6))
  const outerGeometry = own(new THREE.CylinderGeometry(1.08, 1.08, 2.15, 28, 1, true, 0, 1.2))
  const innerRoot = new THREE.Group()
  const outerRoot = new THREE.Group()
  root.add(innerRoot, outerRoot)
  function makeCurtain(parent: THREE.Group, geometry: THREE.BufferGeometry, y: number, opacity: number, i: number) {
    const material = own(
      new THREE.MeshBasicMaterial({
        map: curtainMap,
        color,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      }),
    )
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.y = y
    parent.add(mesh)
    return { mesh, material, opacity, base: 0, phase: hash(i + 1) * TAU }
  }
  const inner = [0, 1, 2].map((i) => ({ ...makeCurtain(innerRoot, innerGeometry, 1.05, 0.38, i), base: (i / 3) * TAU }))
  const outer = [0, 1].map((i) => ({ ...makeCurtain(outerRoot, outerGeometry, 1.15, 0.26, i + 5), base: (i / 2) * TAU + 0.8 }))
  const curtains = [...inner, ...outer]

  // A thin tilted crown ring over the head that turns slowly.
  const crownMaterial = additiveMaterial(own, color, 0.5)
  const crown = new THREE.Mesh(own(new THREE.TorusGeometry(0.48, 0.01, 6, 72)), crownMaterial)
  crown.position.y = FIGURE_HEIGHT + 0.3
  crown.rotation.x = Math.PI / 2
  root.add(crown)

  // Motes: soft points rising from the feet, brightness faded per point through vertex colors.
  const MOTES = 30
  const rise = FIGURE_HEIGHT + 0.3
  const motePositions = new Float32Array(MOTES * 3)
  const moteColors = new Float32Array(MOTES * 3)
  const motes = Array.from({ length: MOTES }, (_, i) => ({
    life: hash(i + 1),
    rate: 0.07 + hash(i + 11) * 0.07,
    angle: hash(i + 21) * TAU,
    radius: 0.35 + hash(i + 31) * 0.65,
    drift: (hash(i + 41) - 0.5) * 0.5,
  }))
  const moteGeometry = own(new THREE.BufferGeometry())
  moteGeometry.setAttribute('position', new THREE.BufferAttribute(motePositions, 3))
  moteGeometry.setAttribute('color', new THREE.BufferAttribute(moteColors, 3))
  const moteMaterial = own(
    new THREE.PointsMaterial({
      map: glow,
      color,
      size: 0.2,
      transparent: true,
      opacity: 0.9,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  )
  const points = new THREE.Points(moteGeometry, moteMaterial)
  points.frustumCulled = false
  root.add(points)

  return {
    object: root,
    accent: [moteMaterial.color, crownMaterial.color, ...curtains.map((c) => c.material.color)],
    update({ t, dt, pop }: FocalContext): void {
      innerRoot.rotation.y += dt * (0.16 + pop * 0.8)
      outerRoot.rotation.y -= dt * (0.1 + pop * 0.6)
      for (const curtain of curtains) {
        curtain.mesh.rotation.y = curtain.base + Math.sin(t * 0.45 + curtain.phase) * 0.3
        curtain.material.opacity = Math.min(1, curtain.opacity + Math.sin(t * 1.1 + curtain.phase) * 0.1 + pop * 0.3)
      }
      crown.rotation.set(Math.PI / 2 + Math.sin(t * 0.6) * 0.25, 0, t * 0.4)
      crown.position.y = FIGURE_HEIGHT + 0.3 + Math.sin(t * 0.8) * 0.03 + pop * 0.06
      crownMaterial.opacity = Math.min(1, 0.45 + Math.sin(t * 1.3) * 0.1 + pop * 0.3)

      for (let i = 0; i < MOTES; i++) {
        const mote = motes[i]!
        mote.life += dt * mote.rate * (1 + pop * 3)
        if (mote.life >= 1) mote.life -= 1
        mote.angle += dt * mote.drift
        const r = mote.radius * (1 + pop * 0.15)
        motePositions[i * 3] = Math.cos(mote.angle) * r
        motePositions[i * 3 + 1] = mote.life * rise
        motePositions[i * 3 + 2] = Math.sin(mote.angle) * r
        const fade = smooth(mote.life / 0.15) * smooth((1 - mote.life) / 0.3)
        moteColors[i * 3] = fade
        moteColors[i * 3 + 1] = fade
        moteColors[i * 3 + 2] = fade
      }
      moteGeometry.getAttribute('position').needsUpdate = true
      moteGeometry.getAttribute('color').needsUpdate = true
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// crystal (Amethyst): faceted crystals with glowing cores in a staggered ring, a large one turning overhead with sparks
// ---------------------------------------------------------------------------------------------------------------

function createCrystalLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  // A hexagonal crystal: a point, a short six-sided belt, a point. Unit height, scaled per crystal.
  const crystalGeometry = own(
    new THREE.LatheGeometry(
      [new THREE.Vector2(0, -1), new THREE.Vector2(0.55, -0.2), new THREE.Vector2(0.55, 0.25), new THREE.Vector2(0, 1)],
      6,
    ),
  )
  const shellMaterial = own(
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.4,
      roughness: 0.2,
      metalness: 0.25,
      flatShading: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    }),
  )
  const coreMaterial = additiveMaterial(own, color, 0.7)

  /** A crystal is a translucent shell with a smaller additive core inside, so it reads as glowing from within. */
  function makeCrystal(width: number, height: number): THREE.Group {
    const holder = new THREE.Group()
    const shell = new THREE.Mesh(crystalGeometry, shellMaterial)
    shell.scale.set(width, height, width)
    const core = new THREE.Mesh(crystalGeometry, coreMaterial)
    core.scale.set(width * 0.5, height * 0.55, width * 0.5)
    holder.add(shell, core)
    root.add(holder)
    return holder
  }

  const COUNT = 5
  const ring = Array.from({ length: COUNT }, (_, i) => ({
    holder: makeCrystal(0.1, 0.2),
    angle: (i / COUNT) * TAU,
    radius: 1.0 + (i % 2) * 0.12,
    y: 0.45 + ((i * 2) % COUNT) * 0.3, // staggered: low, high, top, low-mid, upper-mid
    phase: hash(i + 1) * TAU,
    spin: 0.6 + hash(i + 11) * 0.5,
  }))

  // The big one above the head, with a soft glow behind it and four sparks circling it.
  const HEAD_Y = FIGURE_HEIGHT + 0.55
  const big = makeCrystal(0.17, 0.34)
  const { sprite: bigGlow, material: bigGlowMaterial } = glowSprite(own, glow, color, 0.4)
  bigGlow.scale.setScalar(1.4)
  root.add(bigGlow)
  const sparkOrbit = new THREE.Group()
  sparkOrbit.rotation.set(0.5, 0, 0.3)
  root.add(sparkOrbit)
  const sparks = Array.from({ length: 4 }, (_, i) => {
    const { sprite, material } = glowSprite(own, glow, color, 0.8)
    sprite.scale.setScalar(0.14)
    sparkOrbit.add(sprite)
    return { sprite, material, angle: (i / 4) * TAU }
  })

  // Two hexagonal rings on the ground, turning against each other.
  const hexGeometry = own(new THREE.RingGeometry(0.96, 1, 6))
  const hexes = [
    { radius: 1.05, speed: 0.25, material: additiveMaterial(own, color, 0.5) },
    { radius: 1.32, speed: -0.18, material: additiveMaterial(own, color, 0.3) },
  ].map((hex) => {
    const mesh = new THREE.Mesh(hexGeometry, hex.material)
    mesh.position.y = 0.012
    mesh.scale.setScalar(hex.radius)
    root.add(mesh)
    return { ...hex, mesh, spin: 0 }
  })

  let clock = 0
  return {
    object: root,
    accent: [
      shellMaterial.color,
      shellMaterial.emissive,
      coreMaterial.color,
      bigGlowMaterial.color,
      ...sparks.map((s) => s.material.color),
      ...hexes.map((h) => h.material.color),
    ],
    update({ dt, pop }: FocalContext): void {
      clock += dt * (1 + pop * 1.5)
      const pulse = 0.5 + 0.5 * Math.sin(clock * 1.6)
      shellMaterial.emissiveIntensity = 0.3 + pulse * 0.35 + pop * 0.5
      coreMaterial.opacity = Math.min(1, 0.55 + pulse * 0.35 + pop * 0.1)

      for (const crystal of ring) {
        crystal.angle += dt * 0.3 * (1 + pop * 2)
        const r = crystal.radius * (1 + pop * 0.2)
        crystal.holder.position.set(
          Math.cos(crystal.angle) * r,
          crystal.y + Math.sin(clock * 0.9 + crystal.phase) * 0.06 + pop * 0.08,
          Math.sin(crystal.angle) * r,
        )
        crystal.holder.rotation.set(Math.sin(clock * 0.7 + crystal.phase) * 0.15, clock * crystal.spin, 0)
      }

      const bigY = HEAD_Y + Math.sin(clock * 0.8) * 0.05 + pop * 0.1
      big.position.y = bigY
      big.rotation.set(Math.sin(clock * 0.5) * 0.12, clock * 0.7, Math.sin(clock * 0.6) * 0.1)
      big.scale.setScalar(1 + pop * 0.2)
      bigGlow.position.y = bigY
      bigGlowMaterial.opacity = Math.min(1, 0.3 + pulse * 0.2 + pop * 0.3)
      sparkOrbit.position.y = bigY
      for (const spark of sparks) {
        spark.angle += dt * (0.9 + pop * 2)
        const r = 0.4 * (1 + pop * 0.3)
        spark.sprite.position.set(Math.cos(spark.angle) * r, 0, Math.sin(spark.angle) * r)
      }

      for (const hex of hexes) {
        hex.spin += dt * hex.speed * (1 + pop * 2)
        hex.mesh.rotation.set(-Math.PI / 2, 0, hex.spin)
        hex.mesh.scale.setScalar(hex.radius * (1 + pop * 0.18))
        hex.material.opacity = Math.min(1, (hex.radius < 1.2 ? 0.5 : 0.3) + pulse * 0.1 + pop * 0.25)
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// nebula (Nebula): three painted spiral-galaxy discs (waist, knees, overhead) turning at different rates, with stars
// ---------------------------------------------------------------------------------------------------------------

function createNebulaLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  const discGeometry = own(new THREE.PlaneGeometry(2, 2))
  discGeometry.rotateX(-Math.PI / 2) // lying flat, radius 1 (scaled per disc)

  // The waist disc is the main one; the overhead one is smaller and denser; the knee one is faint and slow.
  const specs = [
    { y: 1.0, radius: 1.15, tilt: [0.35, 0, 0.12], hole: 0.55, arms: 2, seed: 11, rate: 0.18, opacity: 0.7 },
    { y: FIGURE_HEIGHT + 0.5, radius: 0.7, tilt: [-0.25, 0, -0.2], hole: 0.18, arms: 3, seed: 23, rate: -0.35, opacity: 0.85 },
    { y: 0.35, radius: 1.05, tilt: [-0.12, 0, 0.2], hole: 0.6, arms: 2, seed: 37, rate: -0.12, opacity: 0.4 },
  ]
  const discs = specs.map((spec) => {
    const tilt = new THREE.Group()
    tilt.position.y = spec.y
    tilt.rotation.set(spec.tilt[0]!, spec.tilt[1]!, spec.tilt[2]!)
    root.add(tilt)
    const material = additiveMaterial(own, color, spec.opacity, { map: own(nebulaTexture(spec.seed, spec.arms, spec.hole)) })
    const mesh = new THREE.Mesh(discGeometry, material)
    mesh.scale.set(spec.radius, 1, spec.radius)
    tilt.add(mesh)
    return { tilt, mesh, material, rate: spec.rate, base: spec.opacity }
  })

  // Bright star beads that ride the discs (children of the disc's tilt group, so they follow it).
  const stars = [
    { disc: 0, radius: 1.0, rate: 0.5 },
    { disc: 0, radius: 0.82, rate: -0.8 },
    { disc: 1, radius: 0.5, rate: 0.9 },
    { disc: 2, radius: 0.95, rate: 0.4 },
  ].map((spec, i) => {
    const { sprite, material } = glowSprite(own, glow, color, 0.9)
    discs[spec.disc]!.tilt.add(sprite)
    return { ...spec, sprite, material, angle: hash(i + 1) * TAU, phase: hash(i + 11) * TAU }
  })

  // A soft bright core in the middle of the overhead disc.
  const { sprite: core, material: coreMaterial } = glowSprite(own, glow, color, 0.5)
  core.scale.setScalar(0.55)
  discs[1]!.tilt.add(core)

  return {
    object: root,
    accent: [...discs.map((d) => d.material.color), ...stars.map((s) => s.material.color), coreMaterial.color],
    update({ t, dt, pop }: FocalContext): void {
      for (const disc of discs) {
        disc.mesh.rotation.y += dt * disc.rate * (1 + pop * 3)
        disc.material.opacity = Math.min(1, disc.base + pop * 0.2)
      }
      for (const star of stars) {
        star.angle += dt * star.rate * (1 + pop * 2)
        const r = star.radius * (1 + pop * 0.15)
        star.sprite.position.set(Math.cos(star.angle) * r, 0, Math.sin(star.angle) * r)
        const twinkle = 0.5 + 0.5 * Math.sin(t * 2.2 + star.phase)
        star.material.opacity = 0.55 + twinkle * 0.45
        star.sprite.scale.setScalar(0.2 + twinkle * 0.1 + pop * 0.08)
      }
      coreMaterial.opacity = Math.min(1, 0.4 + Math.sin(t * 1.4) * 0.1 + pop * 0.3)
    },
    dispose: release,
  }
}

// ===============================================================================================================
// LEGENDARY (gold): layered showpieces
// ===============================================================================================================

// ---------------------------------------------------------------------------------------------------------------
// eclipse (Eclipse): a black sun with corona and crossed rays above the head, and two precessing rings with beads
// ---------------------------------------------------------------------------------------------------------------

function createEclipseLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  const MOON_Y = FIGURE_HEIGHT + 0.5
  const MOON_R = 0.15
  const moon = new THREE.Mesh(
    own(new THREE.SphereGeometry(MOON_R, 24, 16)),
    own(new THREE.MeshBasicMaterial({ color: 0x000000 })),
  )
  moon.position.y = MOON_Y
  root.add(moon)

  // The corona sprite is centered on the moon, so the moon hides its middle and only the limb and glow show.
  // Sprite scale 1 puts the texture's bright limb (0.31 of the radius) right at the moon's edge.
  const coronaMaterial = own(
    new THREE.SpriteMaterial({
      map: own(coronaTexture()),
      color,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  )
  const corona = new THREE.Sprite(coronaMaterial)
  corona.position.y = MOON_Y
  root.add(corona)

  // Rays: two crossed fans (one facing front, one facing the side) of tapered blades starting at the moon's limb, so the
  // starburst reads from every camera angle. Each fan turns slowly about its own axis.
  const rayGeometry = own(bladeGeometry(0.4, 0.9))
  const rayMaterial = additiveMaterial(own, color, 0.55, { vertexColors: true })
  const fans = [0, 1].map((k) => {
    const fan = new THREE.Group()
    fan.position.y = MOON_Y
    fan.rotation.y = (k * Math.PI) / 2
    const spinner = new THREE.Group()
    fan.add(spinner)
    for (let i = 0; i < 6; i++) {
      const pivot = new THREE.Group()
      pivot.rotation.z = (i / 6) * TAU
      const len = i % 2 === 0 ? 0.5 : 0.32
      const mesh = new THREE.Mesh(rayGeometry, rayMaterial)
      mesh.position.y = MOON_R * 1.15
      mesh.scale.set(len * 0.35, len, 1)
      pivot.add(mesh)
      spinner.add(pivot)
    }
    root.add(fan)
    return { fan, spinner, rate: k === 0 ? 0.12 : -0.17 }
  })

  // Two thin tilted rings around the chest, precessing against each other; one bright bead rides each.
  const RING_R = 0.9
  const ringGeometry = own(new THREE.TorusGeometry(RING_R, 0.012, 8, 120))
  const ringTilt = [Math.PI / 2 - 0.4, Math.PI / 2 + 0.55]
  const rings = [0, 1].map((k) => {
    const orbit = new THREE.Group()
    orbit.position.y = k === 0 ? 1.15 : 1.35
    root.add(orbit)
    const material = own(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.65, fog: false }))
    const ring = new THREE.Mesh(ringGeometry, material)
    ring.rotation.x = ringTilt[k]!
    orbit.add(ring)
    const { sprite, material: beadMaterial } = glowSprite(own, glow, color, 0.9)
    sprite.scale.setScalar(k === 0 ? 0.28 : 0.2)
    ring.add(sprite) // a child of the ring, so it follows the tilt
    return { orbit, material, sprite, beadMaterial, angle: k * 2.2, rate: k === 0 ? 0.25 : -0.18, beadRate: k === 0 ? 0.9 : -0.7 }
  })

  return {
    object: root,
    accent: [coronaMaterial.color, rayMaterial.color, ...rings.map((r) => r.material.color), ...rings.map((r) => r.beadMaterial.color)],
    update({ t, dt, pop }: FocalContext): void {
      const y = MOON_Y + Math.sin(t * 0.9) * 0.03 + pop * 0.08
      moon.position.y = y
      corona.position.y = y
      corona.scale.setScalar(1 + pop * 0.12 + Math.sin(t * 1.4) * 0.02)
      coronaMaterial.opacity = Math.min(1, 0.85 + pop * 0.15)

      for (const fan of fans) {
        fan.fan.position.y = y
        fan.spinner.rotation.z += dt * fan.rate * (1 + pop * 3)
        fan.fan.scale.setScalar(1 + pop * 0.3 + Math.sin(t * 1.4) * 0.03)
      }
      rayMaterial.opacity = Math.min(1, 0.5 + Math.sin(t * 1.1) * 0.08 + pop * 0.3)

      for (const ring of rings) {
        ring.orbit.rotation.y += dt * ring.rate * (1 + pop * 4.5)
        ring.angle += dt * ring.beadRate * (1 + pop * 2.2)
        ring.sprite.position.set(Math.cos(ring.angle) * RING_R, Math.sin(ring.angle) * RING_R, 0)
        ring.material.opacity = Math.min(1, 0.6 + pop * 0.3)
      }
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// phoenix (Phoenix): two fanned wings of flame blades behind the shoulders, a flame crest, a back glow, rising embers
// ---------------------------------------------------------------------------------------------------------------

function createPhoenixLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  const flameGeometry = own(bladeGeometry(0.34, 0.8))
  const primaryMaterial = additiveMaterial(own, color, 0.85, { vertexColors: true })
  const secondaryMaterial = additiveMaterial(own, color, 0.5, { vertexColors: true })

  // Each wing is a fan of blades pivoting at the shoulder blade, behind the back (z < 0). The right wing is the left one
  // mirrored by a negative x scale, so both flap with the same numbers.
  const PRIMARY = [0.95, 1.15, 1.3, 1.25, 1.05]
  const SECONDARY = [0.62, 0.78, 0.78, 0.62]
  const STEP = 0.33
  const wings = [1, -1].map((side) => {
    const wing = new THREE.Group()
    wing.position.set(side * 0.16, 1.34, -0.3)
    wing.scale.x = side
    root.add(wing)
    const blades = [
      ...PRIMARY.map((len, i) => ({ len, angle: 0.3 + i * STEP, material: primaryMaterial })),
      ...SECONDARY.map((len, i) => ({ len, angle: 0.3 + (i + 0.5) * STEP, material: secondaryMaterial })),
    ].map((spec, i) => {
      const pivot = new THREE.Group()
      const mesh = new THREE.Mesh(flameGeometry, spec.material)
      pivot.add(mesh)
      wing.add(pivot)
      return { pivot, mesh, len: spec.len, angle: spec.angle, phase: hash(i + (side > 0 ? 1 : 41)) * TAU }
    })
    return { wing, blades }
  })

  // A small flame crest on top of the head.
  const crest = [-0.07, 0, 0.07].map((x, i) => {
    const pivot = new THREE.Group()
    pivot.position.set(x, FIGURE_HEIGHT + 0.02, 0)
    pivot.rotation.z = -x * 4
    const mesh = new THREE.Mesh(flameGeometry, primaryMaterial)
    pivot.add(mesh)
    root.add(pivot)
    return { mesh, len: i === 1 ? 0.42 : 0.3, phase: hash(i + 81) * TAU }
  })

  // A broad warm glow behind the back.
  const { sprite: backGlow, material: backGlowMaterial } = glowSprite(own, glow, color, 0.3)
  backGlow.position.set(0, 1.3, -0.4)
  backGlow.scale.setScalar(2.6)
  root.add(backGlow)

  const embers = createRiser(own, glow, color, {
    count: 6,
    seed: 7,
    size: 0.18,
    rise: FIGURE_HEIGHT + 0.4,
    rMin: 0.7,
    rMax: 1.1,
    rateMin: 0.1,
    rateMax: 0.2,
    drift: 0.5,
  })
  root.add(embers.points)

  let clock = 0
  return {
    object: root,
    accent: [primaryMaterial.color, secondaryMaterial.color, backGlowMaterial.color, embers.material.color],
    update({ dt, pop }: FocalContext): void {
      clock += dt * (1 + pop * 1.5)
      const flap = Math.sin(clock * 1.3)
      const fan = 1 + flap * 0.1 + pop * 0.15

      for (const side of wings) {
        side.wing.rotation.y = 0.45 + flap * 0.2 + pop * 0.3 // tips sweep back, wider on the flare
        for (const blade of side.blades) {
          blade.pivot.rotation.z = -(blade.angle * fan)
          const k = 1 + Math.sin(clock * 5 + blade.phase) * 0.04 + pop * 0.2
          blade.mesh.scale.set(blade.len * 0.5 * k, blade.len * k, 1)
        }
      }

      for (const flame of crest) {
        const k = 1 + Math.sin(clock * 6 + flame.phase) * 0.15 + pop * 0.3
        flame.mesh.scale.set(flame.len * 0.4 * k, flame.len * k, 1)
      }

      primaryMaterial.opacity = Math.min(1, 0.78 + Math.sin(clock * 2.1) * 0.07 + pop * 0.2)
      secondaryMaterial.opacity = Math.min(1, 0.45 + Math.sin(clock * 1.7) * 0.07 + pop * 0.25)
      backGlowMaterial.opacity = Math.min(1, 0.22 + Math.sin(clock * 1.3) * 0.05 + pop * 0.3)
      backGlow.scale.setScalar(2.6 + pop * 0.9)
      embers.update(dt, pop)
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// genesis (Genesis): the showpiece. Shock rings and a compass of floor rays, a crown of rays above the head with its own
// ring and beads, a ring scanning up and down the figure, and sparks rising. The heaviest layer (about 30 objects).
// ---------------------------------------------------------------------------------------------------------------

function createGenesisLayer(glow: THREE.Texture, color: THREE.Color): AuraLayer {
  const { own, release } = ownership()
  const root = new THREE.Group()

  // Floor: a soft glow disc, three shock rings pulsing outward in sequence (out to about 2.2 from the axis at the peak of a
  // pop) and a slowly turning compass of rays (out to about 1.75). If the pedestal is ever narrower, scale these two.
  const discGeometry = own(new THREE.PlaneGeometry(1, 1))
  discGeometry.rotateX(-Math.PI / 2)
  const discMaterial = additiveMaterial(own, color, 0.3, { map: glow })
  const disc = new THREE.Mesh(discGeometry, discMaterial)
  disc.position.y = 0.015
  disc.scale.setScalar(2.6)
  root.add(disc)

  const shockGeometry = own(new THREE.RingGeometry(0.97, 1, 96))
  const shocks = [0, 1, 2].map((i) => {
    const material = additiveMaterial(own, color, 0)
    const mesh = new THREE.Mesh(shockGeometry, material)
    mesh.rotation.x = -Math.PI / 2
    mesh.position.y = 0.02
    root.add(mesh)
    return { mesh, material, offset: i / 3 }
  })

  const floorRayGeometry = own(bladeGeometry(0.16, 0.9))
  floorRayGeometry.rotateX(-Math.PI / 2) // lying flat, pointing -z
  const floorRayMaterial = additiveMaterial(own, color, 0.45, { vertexColors: true })
  const compass = new THREE.Group()
  root.add(compass)
  const floorRays = Array.from({ length: 8 }, (_, i) => {
    const pivot = new THREE.Group()
    pivot.rotation.y = (i / 8) * TAU
    const len = i % 2 === 0 ? 0.7 : 0.45
    const mesh = new THREE.Mesh(floorRayGeometry, floorRayMaterial)
    mesh.position.set(0, 0.018, -1.05)
    mesh.scale.set(len * 0.25, 1, len)
    pivot.add(mesh)
    compass.add(pivot)
    return { mesh }
  })

  // Crown: 12 rays leaning outward above the head, one tilted ring with two beads, and a bright core.
  const CROWN_Y = FIGURE_HEIGHT + 0.32
  const crown = new THREE.Group()
  crown.position.y = CROWN_Y
  root.add(crown)
  const crownRayGeometry = own(bladeGeometry(0.4, 0.9))
  const crownRayMaterial = additiveMaterial(own, color, 0.7, { vertexColors: true })
  const crownRays = Array.from({ length: 12 }, (_, i) => {
    const pivot = new THREE.Group()
    pivot.rotation.y = (i / 12) * TAU
    const len = i % 2 === 0 ? 0.62 : 0.4
    const mesh = new THREE.Mesh(crownRayGeometry, crownRayMaterial)
    mesh.position.x = 0.12
    mesh.rotation.z = -0.5
    mesh.scale.set(len * 0.28, len, 1)
    pivot.add(mesh)
    crown.add(pivot)
    return { mesh, len, phase: hash(i + 1) * TAU }
  })
  const { sprite: crownCore, material: crownCoreMaterial } = glowSprite(own, glow, color, 0.7)
  crownCore.scale.setScalar(0.7)
  crown.add(crownCore)

  const crownTilt = new THREE.Group()
  crownTilt.rotation.x = 0.35
  crown.add(crownTilt)
  const crownSpin = new THREE.Group()
  crownTilt.add(crownSpin)
  const crownRingMaterial = additiveMaterial(own, color, 0.6)
  const crownRingGeometry = own(new THREE.TorusGeometry(0.5, 0.008, 6, 72))
  crownRingGeometry.rotateX(Math.PI / 2)
  crownSpin.add(new THREE.Mesh(crownRingGeometry, crownRingMaterial))
  const crownBeads = [0, Math.PI].map((angle) => {
    const { sprite, material } = glowSprite(own, glow, color, 0.9)
    sprite.scale.setScalar(0.16)
    crownSpin.add(sprite)
    return { sprite, material, angle }
  })

  // A thin ring scanning down and up the figure (wide enough to clear the hands).
  const SCAN_R = 0.92
  const scanMaterial = additiveMaterial(own, color, 0.5)
  const scanGeometry = own(new THREE.TorusGeometry(SCAN_R, 0.01, 6, 96))
  scanGeometry.rotateX(Math.PI / 2)
  const scan = new THREE.Mesh(scanGeometry, scanMaterial)
  root.add(scan)

  const sparks = createRiser(own, glow, color, {
    count: 12,
    seed: 31,
    size: 0.15,
    rise: FIGURE_HEIGHT + 0.6,
    rMin: 0.7,
    rMax: 1.15,
    rateMin: 0.1,
    rateMax: 0.2,
    drift: 0.6,
  })
  root.add(sparks.points)

  let clock = 0
  return {
    object: root,
    accent: [
      discMaterial.color,
      ...shocks.map((s) => s.material.color),
      floorRayMaterial.color,
      crownRayMaterial.color,
      crownCoreMaterial.color,
      crownRingMaterial.color,
      ...crownBeads.map((b) => b.material.color),
      scanMaterial.color,
      sparks.material.color,
    ],
    update({ dt, pop }: FocalContext): void {
      clock += dt * (1 + pop * 1.5)

      discMaterial.opacity = Math.min(1, 0.26 + Math.sin(clock * 1.2) * 0.06 + pop * 0.3)
      disc.scale.setScalar(2.6 * (1 + pop * 0.3))

      for (const shock of shocks) {
        const p = (clock * 0.42 + shock.offset) % 1
        shock.mesh.scale.setScalar(0.6 + p * (1.6 + pop * 0.8))
        shock.material.opacity = Math.min(1, smooth(p / 0.08) * Math.pow(1 - p, 1.5) * 0.6 * (1 + pop * 0.6))
      }

      compass.rotation.y += dt * 0.12 * (1 + pop * 3)
      const compassOut = -(1.05 + pop * 0.3)
      for (const ray of floorRays) ray.mesh.position.z = compassOut
      floorRayMaterial.opacity = Math.min(1, 0.4 + Math.sin(clock * 1.5) * 0.08 + pop * 0.3)

      crown.position.y = CROWN_Y + Math.sin(clock * 0.9) * 0.03 + pop * 0.1
      crown.rotation.y += dt * 0.25 * (1 + pop * 2)
      for (const ray of crownRays) {
        const k = 1 + Math.sin(clock * 3 + ray.phase) * 0.06 + pop * 0.35
        ray.mesh.scale.set(ray.len * 0.28 * k, ray.len * k, 1)
      }
      crownRayMaterial.opacity = Math.min(1, 0.65 + Math.sin(clock * 1.4) * 0.08 + pop * 0.25)
      crownCore.scale.setScalar(0.7 + Math.sin(clock * 1.8) * 0.06 + pop * 0.4)
      crownCoreMaterial.opacity = Math.min(1, 0.65 + pop * 0.3)
      crownSpin.rotation.y += dt * 0.4 * (1 + pop * 3)
      crownRingMaterial.opacity = Math.min(1, 0.55 + pop * 0.3)
      for (const bead of crownBeads) {
        bead.angle += dt * 1.1 * (1 + pop * 2)
        bead.sprite.position.set(Math.cos(bead.angle) * 0.5, 0, Math.sin(bead.angle) * 0.5)
      }

      const s = 0.5 - 0.5 * Math.cos(clock * 0.9) // 0 at the feet, 1 overhead, smoothly back and forth
      scan.position.y = 0.04 + s * FIGURE_HEIGHT
      scan.scale.set(1 + pop * 0.15, 1, 1 + pop * 0.15)
      scanMaterial.opacity = Math.min(1, 0.25 + Math.sin(s * Math.PI) * 0.4 + pop * 0.3)

      sparks.update(dt, pop)
    },
    dispose: release,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Motif -> layer, and the controller that keeps a figure dressed
// ---------------------------------------------------------------------------------------------------------------

/**
 * Builds the effect layer for a motif. New layers start in `color` so a swap never flashes. The switch is exhaustive:
 * adding an `AuraMotif` does not compile until it has a layer here.
 */
export function createMotifLayer(motif: AuraMotif, glow: THREE.Texture, color: THREE.Color): AuraLayer {
  switch (motif) {
    // common
    case 'stone':
      return createStoneLayer(color)
    case 'mist':
      return createMistLayer(color)
    case 'wind':
      return createWindLayer(color)
    // uncommon
    case 'leaf':
      return createLeafLayer(color)
    case 'bloom':
      return createBloomLayer(glow, color)
    case 'firefly':
      return createFireflyLayer(glow, color)
    // rare
    case 'water':
      return createWaterLayer(color)
    case 'frost':
      return createFrostLayer(glow, color)
    case 'storm':
      return createStormLayer(glow, color)
    // epic
    case 'sky':
      return createSkyLayer(glow, color)
    case 'crystal':
      return createCrystalLayer(glow, color)
    case 'nebula':
      return createNebulaLayer(glow, color)
    // legendary
    case 'eclipse':
      return createEclipseLayer(glow, color)
    case 'phoenix':
      return createPhoenixLayer(glow, color)
    case 'genesis':
      return createGenesisLayer(glow, color)
  }
}

export interface AuraFx {
  /**
   * Accent colors of every mounted layer (halo, the motif layer and any that is still leaving). The list changes when the
   * motif changes, so read it every frame rather than caching it.
   */
  readonly accent: readonly THREE.Color[]
  /** Swaps the motif layer: the old one shrinks away, the new one grows in. `null` = none (only the halo). Same motif = no-op. */
  setMotif(motif: AuraMotif | null, color: THREE.Color): void
  update(ctx: FocalContext): void
  /** Removes and disposes every layer. Does not touch the figure or the glow texture. */
  dispose(): void
}

const ENTER_TIME = 0.5
const LEAVE_TIME = 0.3

interface Mounted {
  layer: AuraLayer
  /** Scaled about the anchor to grow a layer in and shrink it out. */
  holder: THREE.Group
  /** 0..1, how far in the layer is. */
  presence: number
  leaving: boolean
}

/**
 * Mounts the halo (chest) on `figure` and manages the motif layer (ground). `glow` is the shared soft texture and
 * `color` the starting tint. `haloStrength` scales the halo's brightness (the small preview wants it brighter).
 */
export function createAuraFx(figure: Figure, glow: THREE.Texture, color: THREE.Color, haloStrength = 1): AuraFx {
  const mounted: Mounted[] = []
  const accent: THREE.Color[] = []
  let motif: AuraMotif | null = null
  let active: Mounted | null = null

  function refreshAccent(): void {
    accent.length = 0
    for (const item of mounted) accent.push(...item.layer.accent)
  }

  function applyPresence(item: Mounted): void {
    const s = smooth(item.presence)
    item.holder.visible = s > 0.12
    item.holder.scale.setScalar(Math.max(s, 0.001))
  }

  function mount(layer: AuraLayer, anchor: AnchorName, presence: number): Mounted {
    const holder = new THREE.Group()
    holder.add(layer.object)
    figure.anchors[anchor].add(holder)
    const item: Mounted = { layer, holder, presence, leaving: false }
    mounted.push(item)
    applyPresence(item)
    refreshAccent()
    return item
  }

  function unmount(item: Mounted): void {
    item.holder.removeFromParent()
    item.layer.dispose()
    mounted.splice(mounted.indexOf(item), 1)
    refreshAccent()
  }

  mount(createHaloLayer(glow, color, haloStrength), 'chest', 1)

  return {
    accent,
    setMotif(next: AuraMotif | null, tint: THREE.Color): void {
      if (next === motif) return
      motif = next
      if (active) {
        active.leaving = true
        active = null
      }
      if (next !== null) active = mount(createMotifLayer(next, glow, tint), 'ground', 0)
    },
    update(ctx: FocalContext): void {
      for (let i = mounted.length - 1; i >= 0; i--) {
        const item = mounted[i]!
        if (item.leaving) item.presence = Math.max(0, item.presence - ctx.dt / LEAVE_TIME)
        else if (item.presence < 1) item.presence = Math.min(1, item.presence + ctx.dt / ENTER_TIME)
        if (item.leaving && item.presence <= 0) {
          unmount(item)
          continue
        }
        applyPresence(item)
        item.layer.update(ctx)
      }
    },
    dispose(): void {
      for (const item of mounted) {
        item.holder.removeFromParent()
        item.layer.dispose()
      }
      mounted.length = 0
      accent.length = 0
      active = null
      motif = null
    },
  }
}