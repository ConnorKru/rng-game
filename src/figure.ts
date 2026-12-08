import * as THREE from 'three'

/** Per-frame inputs shared by the figure and every aura layer. */
export interface FocalContext {
  /** Seconds since page load. */
  t: number
  /** Seconds since the previous frame (clamped). */
  dt: number
  /** 1 right after a roll, decays to 0. */
  pop: number
  /** Eased hover amount, 0..1. */
  hover: number
}

/**
 * Named attachment points on the figure. Layers (and future props) parent themselves to one of these.
 * - `ground`: the figure's root (feet, y = 0, never scaled or swayed)
 * - `chest`: follows the torso
 * - `head`: the head's center, follows the neck
 * - `handL` / `handR`: the center of each glove, follow the whole arm chain (figure's left is +x, it faces +z)
 */
export type AnchorName = 'ground' | 'chest' | 'head' | 'handL' | 'handR'

/**
 * A pluggable visual that rides on the figure (halo, rocks, leaves, waves, light...). `AuraFx` (effects.ts) adds `object`
 * to an anchor, calls `update` every frame, and tints every color in `accent` toward the current stage accent color.
 * The layer owns and disposes its own resources.
 */
export interface AuraLayer {
  readonly object: THREE.Object3D
  /** Colors that should follow the stage accent. */
  readonly accent: readonly THREE.Color[]
  update(ctx: FocalContext): void
  dispose(): void
}

// ---------------------------------------------------------------------------------------------------------------
// Pose hooks (for cutscenes and anything else that wants to drive the joints)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Every animatable joint. Each is a pivot group sitting exactly at the joint, so rotating it swings the limb around
 * the joint instead of around its center.
 *
 *   body       turn / tilt about the feet (the whole figure; legs hang from it)
 *   hips       pelvis and everything above it (weight shift, crouch via `hipsOffset`)
 *   spine      torso lean / twist
 *   neck       head nod / turn
 *   shoulderL/R  whole arm      elbowL/R  forearm      hipL/R  whole leg      kneeL/R  shin and boot
 */
export const JOINT_NAMES = [
  'body',
  'hips',
  'spine',
  'neck',
  'shoulderL',
  'shoulderR',
  'elbowL',
  'elbowR',
  'hipL',
  'hipR',
  'kneeL',
  'kneeR',
] as const
export type JointName = (typeof JOINT_NAMES)[number]

/**
 * Absolute joint rotation in radians (Euler XYZ, joint-local). Leave an axis out to keep whatever the idle is doing there.
 * Rotation conventions (the figure faces +z, its left side is +x). Positive angle means:
 * - `x`: top of a part tips forward (nod down, lean forward). Arms and legs swing BACK; use negative x to raise them forward.
 *        Elbows bend forward with negative x; knees bend (shin goes back) with positive x.
 * - `y`: turn toward the figure's left (+x).
 * - `z`: tilt toward the figure's right. For limbs hanging down, shoulderL +z swings the arm OUT, shoulderR -z swings it out.
 *        Right-side joints are NOT mirrored automatically.
 */
export interface JointRotation {
  x?: number
  y?: number
  z?: number
}

export interface Pose {
  /** Joint targets. Joints (or single axes) that are left out keep their procedural idle / pop motion. */
  joints?: Partial<Record<JointName, JointRotation>>
  /** Added to the hips' position (figure units, e.g. `{ y: -0.15 }` to crouch). Missing axes mean no offset. */
  hipsOffset?: { x?: number; y?: number; z?: number }
}

export interface PoseOptions {
  /** 0 = pure idle, 1 = the pose fully replaces the idle on the joints it names (default 1). */
  weight?: number
  /** Seconds to settle into the pose, about 98% of the way (default 0.3, 0 = snap). */
  blend?: number
}

/** Cheer: both arms up in a V, elbows slightly bent, chin up. */
export const POSE_HANDS_UP: Pose = {
  joints: {
    shoulderL: { x: -0.1, z: 2.6 },
    shoulderR: { x: -0.1, z: -2.6 },
    elbowL: { x: -0.2 },
    elbowR: { x: -0.2 },
    neck: { x: -0.2 },
  },
}

/** A slight bow: lean forward from the spine, nod the head, arms relaxed a little forward. */
export const POSE_BOW: Pose = {
  joints: {
    spine: { x: 0.55 },
    neck: { x: 0.25 },
    shoulderL: { x: -0.15 },
    shoulderR: { x: -0.15 },
  },
  hipsOffset: { z: -0.04 },
}

export interface Figure {
  /** Feet at local y = 0, centered on the origin, facing +z. Add this to the stage. */
  readonly root: THREE.Group
  readonly anchors: Readonly<Record<AnchorName, THREE.Object3D>>
  /** The joint pivot groups, by name. Read their world transforms (attach props, aim a camera); to move them use `setPose`. */
  readonly joints: Readonly<Record<JointName, THREE.Object3D>>
  /** Trim colors (visor, core, belt, shoulders) that follow the stage accent. */
  readonly accent: readonly THREE.Color[]
  /** Idle breathing / sway plus the roll "pop" and hover reactions, then the active pose blended on top. */
  update(ctx: FocalContext): void
  /**
   * Blends toward `pose` (see `Pose`, `PoseOptions`). Calling it again while a pose is active cross-fades per axis, with no
   * snap. Idle and pop keep running underneath for every joint the pose does not name.
   */
  setPose(pose: Pose, options?: PoseOptions): void
  /** Blends back to the pure idle over `blend` seconds (default 0.3). */
  clearPose(blend?: number): void
  /** True while any pose is applied or still blending out. */
  isPosed(): boolean
  dispose(): void
}

/** Standing height of the figure in world units (feet to top of head). */
export const FIGURE_HEIGHT = 1.85

// ---- Proportions (figure units). Stack, bottom to top: legs 0.82, pelvis, torso 0.6, neck, head 0.3 = 1.85. ----
const THIGH = 0.41
const SHIN = 0.41
const HIP_Y = THIGH + SHIN // hip pivot height above the feet
const LEG_X = 0.115 // hip pivot x offset
const SPINE_Y = 0.08 // spine origin above the hips
const TORSO_H = 0.6
const SHOULDER_X = 0.32
const SHOULDER_Y = 0.58 // above the spine origin
const UPPER_ARM = 0.31
const FOREARM = 0.31
const NECK_Y = 0.62 // neck pivot above the spine origin
const HEAD_H = 0.3
const ARM_REST = 0.1 // radians out from vertical at idle
const DEFAULT_BLEND = 0.3

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/**
 * Stylized Roblox-like blocky humanoid: box torso, box head with a visor face, box arms and legs, neutral suit colors,
 * and the tier color only in the trim (belt, shoulder caps, chest core, visor eyes, head side lights). Pure Three.js, no DOM,
 * no game knowledge.
 *
 * Rig (every name below is a pivot group sitting at the real joint):
 *
 *   root                      feet at y = 0 (the `ground` anchor)
 *   └ body                    turn / scale about the feet
 *     ├ hipL, hipR            leg pivots at hip height; each > thigh, knee > shin + boot
 *     └ hips                  pelvis, weight shift
 *       └ spine               torso, belt, chest core (the `chest` anchor)
 *         ├ neck              > head, visor face (the `head` anchor is the head's center)
 *         └ shoulderL, shoulderR   > upper arm, elbow > forearm + glove (the `handL` / `handR` anchors)
 *
 * The legs hang from `body`, so the feet stay planted while the upper body moves. Each frame `update` computes the
 * procedural idle + pop/hover rotations for every joint, then blends the active `Pose` (if any) over them per axis.
 */
export function createFigure(color: number): Figure {
  const geometries = new Map<string, THREE.BufferGeometry>()
  const materials: THREE.Material[] = []
  const mat = <T extends THREE.Material>(m: T): T => {
    materials.push(m)
    return m
  }
  /** Boxes with the same size share one geometry. */
  const boxGeometry = (w: number, h: number, d: number): THREE.BoxGeometry => {
    const key = `${w}/${h}/${d}`
    let g = geometries.get(key)
    if (!g) {
      g = new THREE.BoxGeometry(w, h, d)
      geometries.set(key, g)
    }
    return g as THREE.BoxGeometry
  }
  /** Adds a box of size w x h x d, centered at (x, y, z) in `parent`. */
  const part = (
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    material: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(boxGeometry(w, h, d), material)
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
  const pivot = (parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Group => {
    const g = new THREE.Group()
    g.position.set(x, y, z)
    parent.add(g)
    return g
  }

  const suit = mat(new THREE.MeshStandardMaterial({ color: 0x4a5272, roughness: 0.55, metalness: 0.25 }))
  const dark = mat(new THREE.MeshStandardMaterial({ color: 0x242a40, roughness: 0.6, metalness: 0.3 }))
  const glass = mat(new THREE.MeshStandardMaterial({ color: 0x0b0e1a, roughness: 0.2, metalness: 0.6 }))
  const trim = mat(
    new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.6, roughness: 0.35 }),
  )
  const glow = mat(new THREE.MeshBasicMaterial({ color }))

  const root = new THREE.Group()
  const body = pivot(root) // scaled by pop/hover, turned by sway; origin at the feet

  // ---- Legs: hip pivot > thigh, knee pivot > shin + boot. Hang from `body` so the feet stay planted. ----
  function makeLeg(side: 1 | -1): { hip: THREE.Group; knee: THREE.Group } {
    const hip = pivot(body, side * LEG_X, HIP_Y) // +x is the figure's left (it faces +z)
    part(hip, 0.21, THIGH, 0.23, dark, 0, -THIGH / 2)
    const knee = pivot(hip, 0, -THIGH)
    part(knee, 0.15, 0.15, 0.17, suit) // knee block: hides the seam when the knee bends
    part(knee, 0.19, SHIN, 0.21, dark, 0, -SHIN / 2)
    part(knee, 0.21, 0.1, 0.29, suit, 0, -SHIN + 0.05, 0.035) // boot, its sole is at y = 0 when standing
    return { hip, knee }
  }
  const legL = makeLeg(1)
  const legR = makeLeg(-1)

  // ---- Hips > spine > torso ----
  const hips = pivot(body, 0, HIP_Y)
  part(hips, 0.44, 0.14, 0.25, dark, 0, 0.03) // pelvis

  const spine = pivot(hips, 0, SPINE_Y)
  const torso = part(spine, 0.46, TORSO_H, 0.26, suit, 0, TORSO_H / 2 + 0.02) // spans spine y 0.02..0.62
  part(spine, 0.48, 0.07, 0.28, trim, 0, 0.06) // belt
  part(spine, 0.3, 0.22, 0.01, dark, 0, 0.38, 0.136) // chest plate
  const core = part(spine, 0.075, 0.075, 0.02, glow, 0, 0.38, 0.146) // chest core, a diamond
  core.rotation.z = Math.PI / 4

  // ---- Neck > head, with a visor face ----
  const neck = pivot(spine, 0, NECK_Y)
  part(neck, 0.1, 0.08, 0.1, dark, 0, 0.01)
  const head = pivot(neck, 0, HEAD_H / 2 + 0.03) // head center, 0.18 above the neck pivot
  part(head, 0.3, HEAD_H, 0.3, suit)
  part(head, 0.25, 0.085, 0.012, glass, 0, 0.02, 0.153) // visor glass
  part(head, 0.05, 0.035, 0.01, glow, -0.055, 0.02, 0.16) // eyes
  part(head, 0.05, 0.035, 0.01, glow, 0.055, 0.02, 0.16)
  part(head, 0.08, 0.012, 0.008, dark, 0, -0.07, 0.152) // mouth line
  part(head, 0.02, 0.08, 0.08, trim, -0.155, 0, 0) // head side lights
  part(head, 0.02, 0.08, 0.08, trim, 0.155, 0, 0)

  // ---- Arms: shoulder pivot > upper arm + cap, elbow pivot > forearm + glove ----
  function makeArm(side: 1 | -1): { shoulder: THREE.Group; elbow: THREE.Group; hand: THREE.Group } {
    const shoulder = pivot(spine, side * SHOULDER_X, SHOULDER_Y)
    part(shoulder, 0.19, 0.06, 0.21, trim, 0, -0.01) // shoulder cap
    part(shoulder, 0.16, UPPER_ARM, 0.18, suit, 0, -UPPER_ARM / 2)
    const elbow = pivot(shoulder, 0, -UPPER_ARM)
    part(elbow, 0.13, 0.13, 0.15, dark) // elbow block
    part(elbow, 0.15, FOREARM, 0.17, suit, 0, -FOREARM / 2)
    part(elbow, 0.165, 0.09, 0.185, dark, 0, -FOREARM + 0.045) // glove
    const hand = pivot(elbow, 0, -FOREARM + 0.045)
    return { shoulder, elbow, hand }
  }
  const armL = makeArm(1)
  const armR = makeArm(-1)

  // ---- Anchors for aura layers ----
  const chest = pivot(spine, 0, 0.38)

  const joints: Record<JointName, THREE.Object3D> = {
    body,
    hips,
    spine,
    neck,
    shoulderL: armL.shoulder,
    shoulderR: armR.shoulder,
    elbowL: armL.elbow,
    elbowR: armR.elbow,
    hipL: legL.hip,
    hipR: legR.hip,
    kneeL: legL.knee,
    kneeR: legR.knee,
  }

  // ---- Pose blending state. One slot per joint (x, y, z) plus a final slot for the hips offset. ----
  const IDX = {} as Record<JointName, number>
  JOINT_NAMES.forEach((name, i) => {
    IDX[name] = i
  })
  const jointObjects = JOINT_NAMES.map((name) => joints[name])
  const OFFSET_SLOT = JOINT_NAMES.length
  const AXES = (OFFSET_SLOT + 1) * 3
  const base = new Float32Array(AXES) // idle / pop values this frame (the offset slot stays 0)
  const target = new Float32Array(AXES).fill(NaN) // pose goals; NaN = axis not driven by the pose
  const value = new Float32Array(AXES) // eased pose values
  const amount = new Float32Array(AXES) // eased per-axis blend 0..1
  let weightGoal = 1
  let blendTime = DEFAULT_BLEND

  const writeTarget = (slot: number, x?: number, y?: number, z?: number): void => {
    if (x !== undefined) target[slot * 3] = x
    if (y !== undefined) target[slot * 3 + 1] = y
    if (z !== undefined) target[slot * 3 + 2] = z
  }
  const idle = (name: JointName, x: number, y: number, z: number): void => {
    const i = IDX[name] * 3
    base[i] = x
    base[i + 1] = y
    base[i + 2] = z
  }
  const mixed = (i: number): number => {
    const b = base[i]!
    return b + (value[i]! - b) * amount[i]!
  }

  return {
    root,
    anchors: { ground: root, chest, head, handL: armL.hand, handR: armR.hand },
    joints,
    accent: [trim.color, trim.emissive, glow.color],

    update({ t, dt, pop, hover }: FocalContext): void {
      const breath = Math.sin(t * 1.7)
      const sway = Math.sin(t * 0.55)
      const shift = Math.sin(t * 0.8 + 1.3)
      const swing = Math.sin(t * 0.9)
      const lift = pop * 0.6 + hover * 0.1

      // 1) Procedural idle + pop/hover rotations, per joint.
      base.fill(0)
      idle('body', 0, sway * 0.1, 0) // slow stance turn
      idle('hips', 0, 0, shift * 0.02) // weight shift through the hips...
      idle('spine', breath * 0.008 - pop * 0.05, 0, -shift * 0.035) // ...countered by the spine; leans back on pop
      idle('neck', swing * 0.02 - pop * 0.18, Math.sin(t * 0.45) * 0.2, 0) // look around, chin lifts on pop
      idle('shoulderL', swing * 0.03, 0, ARM_REST + lift) // arms rest slightly out, tiny counter-swing, raise on pop
      idle('shoulderR', -swing * 0.03, 0, -(ARM_REST + lift))
      idle('elbowL', -(0.06 + pop * 0.5), 0, 0) // slight bend, bends more on pop so the hands stay inside the effects
      idle('elbowR', -(0.06 + pop * 0.5), 0, 0)

      // 2) Ease the pose in or out, per axis.
      const k = blendTime > 0 ? 1 - Math.exp((-dt * 4) / blendTime) : 1
      for (let i = 0; i < AXES; i++) {
        const goal = target[i]!
        const driven = !Number.isNaN(goal)
        const a = amount[i]! + ((driven ? weightGoal : 0) - amount[i]!) * k
        amount[i] = a
        if (driven) value[i] = a < 0.001 ? goal : value[i]! + (goal - value[i]!) * k // enter from the goal, no sweep
      }

      // 3) Apply: idle blended toward the pose, joint by joint.
      for (let j = 0; j < jointObjects.length; j++) {
        const i = j * 3
        jointObjects[j]!.rotation.set(mixed(i), mixed(i + 1), mixed(i + 2))
      }
      const o = OFFSET_SLOT * 3
      hips.position.set(shift * 0.012 + mixed(o), HIP_Y + mixed(o + 1), mixed(o + 2))

      // Whole body: pop/hover scale about the feet (not a pose joint).
      body.scale.setScalar(1 + pop * 0.06 + hover * 0.02)

      // Breathing.
      torso.scale.set(1 + breath * 0.012, 1 + breath * 0.02, 1 + breath * 0.015)
      armL.shoulder.position.y = SHOULDER_Y + breath * 0.006
      armR.shoulder.position.y = SHOULDER_Y + breath * 0.006

      // Accent trim reacts to the roll.
      trim.emissiveIntensity = 0.6 + pop * 1.2 + hover * 0.3
      core.scale.setScalar(1 + pop * 0.9 + Math.sin(t * 3) * 0.08)
    },

    setPose(pose: Pose, options: PoseOptions = {}): void {
      weightGoal = clamp01(options.weight ?? 1)
      blendTime = Math.max(0, options.blend ?? DEFAULT_BLEND)
      target.fill(NaN)
      for (const name of JOINT_NAMES) {
        const r = pose.joints?.[name]
        if (r) writeTarget(IDX[name], r.x, r.y, r.z)
      }
      const off = pose.hipsOffset
      if (off) writeTarget(OFFSET_SLOT, off.x, off.y, off.z)
    },

    clearPose(blend: number = DEFAULT_BLEND): void {
      blendTime = Math.max(0, blend)
      target.fill(NaN)
    },

    isPosed(): boolean {
      for (let i = 0; i < AXES; i++) if (amount[i]! > 0.001) return true
      return false
    },

    dispose(): void {
      for (const g of geometries.values()) g.dispose()
      for (const m of materials) m.dispose()
    },
  }
}