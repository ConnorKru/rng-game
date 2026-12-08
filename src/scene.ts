import * as THREE from 'three'
import { createAuraFx } from './effects.ts'
import { FIGURE_HEIGHT, createFigure, type FocalContext, type Pose, type PoseOptions } from './figure.ts'
import type { AuraMotif } from './types.ts'

export interface SceneOptions {
  /** Fired when the player clicks/taps (not drags) the focal object. */
  onFocalClick?: () => void
}

/**
 * How the figure is dressed for an aura: the stage tint (0xRRGGBB) and the motif that picks its effect layer.
 * Built by `main` from a discovered aura. The scene never sees tiers, names or odds.
 */
export interface AuraLook {
  color: number
  motif: AuraMotif
}

export interface SceneController {
  /** Dresses the figure and stage in the look (tint + motif effect) and plays a short pop animation. */
  triggerRoll(look: AuraLook): void
  /** Dresses the figure and stage without the pop (used when inspecting). `null` = idle tint, no motif effect. */
  setLook(look: AuraLook | null): void
  /**
   * Cutscene hook: blends the stage figure toward `pose` (see `Pose` / `PoseOptions` in figure.ts). Idle, roll pop and hover keep
   * running on every joint the pose does not name. `null` blends back to the pure idle. The preview figure is never posed.
   */
  setPose(pose: Pose | null, options?: PoseOptions): void
  /** Eases the camera back to its default orbit position. */
  resetCamera(): void
  /**
   * Mounts a small separate live preview (the humanoid figure on a turntable, with the look's tint and motif effect)
   * into `host`. Replaces any preview already mounted.
   */
  showPreview(host: HTMLElement, look: AuraLook): void
  /** Tears the preview down and frees its WebGL context. Safe to call when none is mounted. */
  hidePreview(): void
  dispose(): void
}

const IDLE_COLOR = 0x9aa3b2
const FOG_COLOR = 0x0b0d14
/** World y of the pedestal's top surface; the figure's feet stand here. */
const PEDESTAL_TOP = 0.8
const FOCAL_CENTER_Y = PEDESTAL_TOP + FIGURE_HEIGHT / 2

/**
 * Framing constants. Everything the camera must keep in view is expressed as a half-extent in world units and turned into
 * a camera distance with `fitDistance`, so a wider aura effect or a narrower screen moves the camera back instead of clipping.
 */
const STAGE_FOV = 50
const PREVIEW_FOV = 40
/** Half-width the stage's home view must show: the widest effect (Genesis shock rings, about 2.2 at the peak of a pop) plus margin. */
const STAGE_HALF_W = 2.7
/** Preview: default reach of an effect from the figure's axis, and per-motif overrides for the effects that spread wider. */
const PREVIEW_REACH_DEFAULT = 1.7
const PREVIEW_REACH: Partial<Record<AuraMotif, number>> = { genesis: 2.4 }
/** Preview: half-height to keep in view (figure half-height plus head-top parts such as crowns, coronas and crests). */
const PREVIEW_HALF_H = FIGURE_HEIGHT / 2 + 1.0
/** Preview: closest the camera ever sits. */
const PREVIEW_MIN_DIST = 5.2

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))

/** Distance at which a half-extent `half` (horizontal if `aspect` is given, else vertical) just fits a camera of vertical `fov` degrees. */
function fitDistance(half: number, fov: number, aspect = 1): number {
  return half / (Math.tan(THREE.MathUtils.degToRad(fov) / 2) * aspect)
}

function gradientTexture(stops: readonly [number, string][]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 4
  canvas.height = 256
  const g = canvas.getContext('2d')!
  const grad = g.createLinearGradient(0, 0, 0, 256)
  for (const [at, color] of stops) grad.addColorStop(at, color)
  g.fillStyle = grad
  g.fillRect(0, 0, 4, 256)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function glowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const g = canvas.getContext('2d')!
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128)
  grad.addColorStop(0, 'rgba(255,255,255,0.9)')
  grad.addColorStop(0.35, 'rgba(255,255,255,0.28)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 256, 256)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createScene(container: HTMLElement, options: SceneOptions = {}): SceneController {
  const disposables: { dispose(): void }[] = []
  const track = <T extends { dispose(): void }>(obj: T): T => {
    disposables.push(obj)
    return obj
  }

  const scene = new THREE.Scene()
  scene.background = track(
    gradientTexture([
      [0, '#04050a'],
      [0.55, '#0b0d14'],
      [1, '#141831'],
    ]),
  )
  scene.fog = new THREE.Fog(FOG_COLOR, 11, 26)

  const camera = new THREE.PerspectiveCamera(STAGE_FOV, 1, 0.1, 120)

  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.1
  container.appendChild(renderer.domElement)
  const canvas = renderer.domElement
  canvas.style.touchAction = 'none'
  canvas.style.cursor = 'grab'

  // ---- Lighting ----
  scene.add(new THREE.HemisphereLight(0x8fa6ff, 0x1a1020, 0.7))
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.0)
  keyLight.position.set(4, 8, 5)
  scene.add(keyLight)
  const rimLight = new THREE.DirectionalLight(0x6a7cff, 0.7)
  rimLight.position.set(-5, 4, -6)
  scene.add(rimLight)
  const focalLight = new THREE.PointLight(IDLE_COLOR, 14, 13)
  focalLight.position.set(0, 2.5, 1.6)
  scene.add(focalLight)

  // ---- Backdrop: stars ----
  const starCount = 700
  const starPos = new Float32Array(starCount * 3)
  for (let i = 0; i < starCount; i++) {
    const r = 35 + Math.random() * 25
    const theta = Math.random() * Math.PI * 2
    const phi = Math.acos(1 - Math.random() * 1.15) // keep mostly above the horizon
    starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta)
    starPos[i * 3 + 1] = r * Math.cos(phi) - 2
    starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta)
  }
  const starGeo = track(new THREE.BufferGeometry())
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3))
  const starMat = track(
    new THREE.PointsMaterial({
      color: 0xaab6ff,
      size: 0.22,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      fog: false,
    }),
  )
  const stars = new THREE.Points(starGeo, starMat)
  scene.add(stars)

  // ---- Stage: floor, grid, rings ----
  const floorGeo = track(new THREE.CircleGeometry(40, 64))
  const floorMat = track(new THREE.MeshStandardMaterial({ color: 0x10131f, roughness: 0.85, metalness: 0.1 }))
  const floor = new THREE.Mesh(floorGeo, floorMat)
  floor.rotation.x = -Math.PI / 2
  scene.add(floor)

  const grid = new THREE.GridHelper(40, 40, 0x2a3358, 0x1a2038)
  const gridMat = grid.material as THREE.LineBasicMaterial
  gridMat.transparent = true
  gridMat.opacity = 0.55
  track(grid.geometry)
  track(gridMat)
  grid.position.y = 0.01
  scene.add(grid)

  const glowTex = track(glowTexture())
  const floorGlowGeo = track(new THREE.PlaneGeometry(10, 10))
  const floorGlowMat = track(
    new THREE.MeshBasicMaterial({
      map: glowTex,
      color: IDLE_COLOR,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  )
  const floorGlow = new THREE.Mesh(floorGlowGeo, floorGlowMat)
  floorGlow.rotation.x = -Math.PI / 2
  floorGlow.position.y = 0.02
  scene.add(floorGlow)

  const outerRingGeo = track(new THREE.RingGeometry(3.74, 3.78, 96))
  const outerRingMat = track(
    new THREE.MeshBasicMaterial({ color: 0x3a4468, transparent: true, opacity: 0.6, side: THREE.DoubleSide }),
  )
  const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat)
  outerRing.rotation.x = -Math.PI / 2
  outerRing.position.y = 0.03
  scene.add(outerRing)

  const accentRingGeo = track(new THREE.RingGeometry(2.36, 2.42, 96))
  const accentRingMat = track(
    new THREE.MeshBasicMaterial({ color: IDLE_COLOR, transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
  )
  const accentRing = new THREE.Mesh(accentRingGeo, accentRingMat)
  accentRing.rotation.x = -Math.PI / 2
  accentRing.position.y = 0.035
  scene.add(accentRing)

  // ---- Pedestal: base, body, glowing lip ----
  const baseGeo = track(new THREE.CylinderGeometry(2.1, 2.3, 0.25, 64))
  const bodyGeo = track(new THREE.CylinderGeometry(1.4, 1.7, 0.55, 64))
  const pedestalMat = track(new THREE.MeshStandardMaterial({ color: 0x252b3f, roughness: 0.5, metalness: 0.35 }))
  const base = new THREE.Mesh(baseGeo, pedestalMat)
  base.position.y = 0.125
  const body = new THREE.Mesh(bodyGeo, pedestalMat)
  body.position.y = 0.525
  scene.add(base, body)

  const lipGeo = track(new THREE.TorusGeometry(1.42, 0.035, 12, 96))
  const lipMat = track(new THREE.MeshBasicMaterial({ color: IDLE_COLOR }))
  const lip = new THREE.Mesh(lipGeo, lipMat)
  lip.rotation.x = Math.PI / 2
  lip.position.y = 0.8
  scene.add(lip)

  // ---- Focal rig: humanoid figure on the pedestal + its aura effects ----
  const focal = new THREE.Group()
  focal.position.y = PEDESTAL_TOP
  scene.add(focal)

  const figure = createFigure(IDLE_COLOR)
  focal.add(figure.root)

  // Invisible, generous pick volume: thin limbs are hard to hit, so hover/click test this instead.
  const hitHeight = FIGURE_HEIGHT + 0.1
  const hitProxy = new THREE.Mesh(
    track(new THREE.CylinderGeometry(0.55, 0.55, hitHeight, 12)),
    track(new THREE.MeshBasicMaterial({ visible: false })),
  )
  hitProxy.position.y = hitHeight / 2
  focal.add(hitProxy)

  // The stage's own accent-colored things plus the figure's trim. The aura effects keep their own list (`fx.accent`),
  // because it changes whenever the motif does.
  const accentColors: THREE.Color[] = [
    focalLight.color,
    floorGlowMat.color,
    accentRingMat.color,
    lipMat.color,
    ...figure.accent,
  ]

  // Halo plus the current motif's effect. Per-aura visuals live in effects.ts as AuraLayers; the scene only picks the motif.
  const fx = createAuraFx(figure, glowTex, new THREE.Color(IDLE_COLOR))

  const focalCtx: FocalContext = { t: 0, dt: 0, pop: 0, hover: 0 }
  const targetColor = new THREE.Color(IDLE_COLOR)
  let pop = 0 // 1 right after a roll, decays to 0

  /** Retargets the accent color and swaps the motif effect. New effects start in the current (eased) color. */
  function applyLook(look: AuraLook | null): void {
    targetColor.set(look?.color ?? IDLE_COLOR)
    fx.setMotif(look?.motif ?? null, focalLight.color)
  }

  // ---- Orbit camera (spherical around the focal figure) ----
  const target = new THREE.Vector3(0, FOCAL_CENTER_Y, 0)
  const PHI_MIN = 0.75
  const PHI_MAX = 1.5
  const RADIUS_MIN = 4.5
  const RADIUS_MAX = 13
  /**
   * Default distance: the old comfortable value (7.2 landscape, 10 portrait) but never closer than what shows the widest
   * effect across the screen, so narrow phones back off instead of cropping Genesis' rings. Clamped to the zoom range.
   */
  const homeRadius = (): number =>
    clamp(
      Math.max(camera.aspect < 1 ? 10 : 7.2, fitDistance(STAGE_HALF_W, STAGE_FOV, camera.aspect)),
      RADIUS_MIN,
      RADIUS_MAX,
    )
  const HOME_PHI = 1.3
  const view = { theta: 0, phi: HOME_PHI, radius: 7.2 }
  const goal = { theta: 0, phi: HOME_PHI, radius: 7.2 }
  let userZoomed = false
  let idleFor = 0

  function placeCamera(): void {
    const s = Math.sin(view.phi)
    camera.position.set(
      target.x + view.radius * s * Math.sin(view.theta),
      target.y + view.radius * Math.cos(view.phi),
      target.z + view.radius * s * Math.cos(view.theta),
    )
    camera.lookAt(target)
  }

  function resize(): void {
    const width = container.clientWidth
    const height = container.clientHeight
    if (width === 0 || height === 0) return
    renderer.setSize(width, height)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    if (!userZoomed) goal.radius = homeRadius()
  }

  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)
  resize()
  view.radius = goal.radius
  placeCamera()

  // ---- Pointer interaction: drag = orbit, wheel = zoom, click focal = inspect ----
  const raycaster = new THREE.Raycaster()
  const pointer = new THREE.Vector2()
  let dragging = false
  let moved = 0
  let lastX = 0
  let lastY = 0
  let hovering = false
  let hoverAmt = 0

  function hitsFocal(event: PointerEvent): boolean {
    const rect = canvas.getBoundingClientRect()
    pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(pointer, camera)
    return raycaster.intersectObject(hitProxy, false).length > 0
  }

  function onPointerDown(event: PointerEvent): void {
    dragging = true
    moved = 0
    lastX = event.clientX
    lastY = event.clientY
    canvas.setPointerCapture(event.pointerId)
    canvas.style.cursor = 'grabbing'
  }

  function onPointerMove(event: PointerEvent): void {
    if (dragging) {
      const dx = event.clientX - lastX
      const dy = event.clientY - lastY
      lastX = event.clientX
      lastY = event.clientY
      moved += Math.abs(dx) + Math.abs(dy)
      goal.theta -= dx * 0.006
      goal.phi = clamp(goal.phi - dy * 0.005, PHI_MIN, PHI_MAX)
      idleFor = 0
      return
    }
    hovering = hitsFocal(event)
    canvas.style.cursor = hovering ? 'pointer' : 'grab'
  }

  function endDrag(event: PointerEvent, allowClick: boolean): void {
    if (!dragging) return
    dragging = false
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    const overFocal = hitsFocal(event)
    hovering = overFocal
    canvas.style.cursor = overFocal ? 'pointer' : 'grab'
    if (allowClick && moved < 5 && overFocal) options.onFocalClick?.()
  }

  const onPointerUp = (event: PointerEvent): void => endDrag(event, true)
  const onPointerCancel = (event: PointerEvent): void => endDrag(event, false)
  const onPointerLeave = (): void => {
    if (!dragging) hovering = false
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault()
    goal.radius = clamp(goal.radius * Math.exp(event.deltaY * 0.001), RADIUS_MIN, RADIUS_MAX)
    userZoomed = true
    idleFor = 0
  }

  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerCancel)
  canvas.addEventListener('pointerleave', onPointerLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })

  // ---- Aura preview: a small separate renderer, alive only while the preview pop-up is open ----
  let previewRig: { dispose(): void } | null = null

  function hidePreview(): void {
    previewRig?.dispose()
    previewRig = null
  }

  function showPreview(host: HTMLElement, look: AuraLook): void {
    hidePreview()

    const own: { dispose(): void }[] = []
    const mine = <T extends { dispose(): void }>(obj: T): T => {
      own.push(obj)
      return obj
    }
    const tint = new THREE.Color(look.color)

    const pScene = new THREE.Scene()
    const pCamera = new THREE.PerspectiveCamera(PREVIEW_FOV, 1, 0.1, 50)
    const reach = PREVIEW_REACH[look.motif] ?? PREVIEW_REACH_DEFAULT
    pCamera.position.set(0, 0.6, PREVIEW_MIN_DIST)
    pCamera.lookAt(0, 0.2, 0)

    const pRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    pRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    pRenderer.toneMapping = THREE.ACESFilmicToneMapping
    pRenderer.toneMappingExposure = 1.1
    pRenderer.setClearColor(0x000000, 0)
    const pCanvas = pRenderer.domElement
    pCanvas.style.display = 'block'
    pCanvas.style.width = '100%'
    pCanvas.style.height = '100%'
    host.appendChild(pCanvas)

    pScene.add(new THREE.HemisphereLight(0x8fa6ff, 0x1a1020, 0.8))
    const pKey = new THREE.DirectionalLight(0xffffff, 1.0)
    pKey.position.set(3, 5, 4)
    pScene.add(pKey)
    const pLight = new THREE.PointLight(tint, 8, 12)
    pLight.position.set(0, 1.2, 2.4)
    pScene.add(pLight)

    // Same figure as the stage, standing on a turntable and centered on the origin.
    const pFigure = mine(createFigure(look.color))
    pFigure.root.position.y = -FIGURE_HEIGHT / 2
    const turntable = new THREE.Group()
    turntable.add(pFigure.root)
    pScene.add(turntable)

    // Same halo and motif effect as the stage. The preview never eases between colors, so they are tinted once.
    // The glow texture is owned (and disposed) by the main scene; the effects only borrow it.
    const pFx = mine(createAuraFx(pFigure, glowTex, tint, 1.5))
    pFx.setMotif(look.motif, tint)

    function fit(): void {
      const w = host.clientWidth
      const h = host.clientHeight
      if (w === 0 || h === 0) return
      pRenderer.setSize(w, h, false)
      pCamera.aspect = w / h
      // Back off for wide effects or tall/narrow hosts so the effect is never cropped by the pop-up.
      const dist = Math.max(
        PREVIEW_MIN_DIST,
        fitDistance(PREVIEW_HALF_H, PREVIEW_FOV),
        fitDistance(reach, PREVIEW_FOV, pCamera.aspect),
      )
      pCamera.position.set(0, 0.6, dist)
      pCamera.lookAt(0, 0.2, 0)
      pCamera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(fit)
    ro.observe(host)
    fit()

    const pCtx: FocalContext = { t: 0, dt: 0, pop: 0, hover: 0 }
    let prev = performance.now()
    let intro = 1 // short pop when the preview opens
    pRenderer.setAnimationLoop((now: number) => {
      const dt = Math.min((now - prev) / 1000, 0.1)
      prev = now
      intro = Math.max(0, intro - dt * 1.6)
      turntable.rotation.y += dt * (0.6 + intro * 5)
      pCtx.t = now / 1000
      pCtx.dt = dt
      pCtx.pop = intro
      pFigure.update(pCtx)
      pFx.update(pCtx)
      pRenderer.render(pScene, pCamera)
    })

    previewRig = {
      dispose(): void {
        pRenderer.setAnimationLoop(null)
        ro.disconnect()
        // Reverse order: the effects (created last) detach from the figure's anchors before the figure is disposed.
        for (let i = own.length - 1; i >= 0; i--) own[i].dispose()
        pRenderer.forceContextLoss()
        pRenderer.dispose()
        pCanvas.remove()
      },
    }
  }

  // ---- Render loop ----
  let last = performance.now()
  renderer.setAnimationLoop((now: number) => {
    const dt = Math.min((now - last) / 1000, 0.1)
    last = now
    const t = now / 1000

    pop = Math.max(0, pop - dt * 1.8)
    hoverAmt += ((hovering ? 1 : 0) - hoverAmt) * (1 - Math.exp(-dt * 10))

    // Camera: drift slowly when idle, otherwise ease toward the dragged goal.
    idleFor += dt
    if (!dragging && idleFor > 5) goal.theta += dt * 0.1
    const ck = 1 - Math.exp(-dt * 8)
    view.theta += (goal.theta - view.theta) * ck
    view.phi += (goal.phi - view.phi) * ck
    view.radius += (goal.radius - view.radius) * ck
    placeCamera()

    // Focal figure + aura effects
    focalCtx.t = t
    focalCtx.dt = dt
    focalCtx.pop = pop
    focalCtx.hover = hoverAmt
    figure.update(focalCtx)
    fx.update(focalCtx)

    // Stage motion
    stars.rotation.y += dt * 0.005
    accentRingMat.opacity = 0.4 + pop * 0.5 + Math.sin(t * 2) * 0.05
    floorGlowMat.opacity = 0.45 + pop * 0.4

    // Smooth accent transition (frame-rate independent)
    const k = 1 - Math.exp(-dt * 6)
    for (const color of accentColors) color.lerp(targetColor, k)
    for (const color of fx.accent) color.lerp(targetColor, k)
    focalLight.intensity = 14 + pop * 14

    renderer.render(scene, camera)
  })

  return {
    triggerRoll(look: AuraLook): void {
      applyLook(look)
      pop = 1
    },
    setLook: applyLook,
    setPose(pose: Pose | null, options?: PoseOptions): void {
      if (pose) figure.setPose(pose, options)
      else figure.clearPose(options?.blend)
    },
    resetCamera(): void {
      goal.theta = 0
      goal.phi = HOME_PHI
      goal.radius = homeRadius()
      userZoomed = false
      idleFor = 0
      // Take the shortest way around so the camera doesn't unwind several turns.
      view.theta = ((((view.theta + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI
    },
    showPreview,
    hidePreview,
    dispose(): void {
      hidePreview()
      renderer.setAnimationLoop(null)
      resizeObserver.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerCancel)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
      fx.dispose()
      figure.dispose()
      for (const item of disposables) item.dispose()
      // Release the GPU context right away: browsers cap live contexts, and every hot reload would otherwise leak one.
      renderer.forceContextLoss()
      renderer.dispose()
      canvas.remove()
    },
  }
}