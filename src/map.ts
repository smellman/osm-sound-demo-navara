import ThreeView, {
  Color,
  geodeticToVector3,
  vector3ToGeodetic,
  type FeatureEvaluator,
} from '@navaramap/three'
import {
  Vector3,
  type BufferAttribute,
  type Material,
  type Object3D,
} from 'three'
import type {
  AmbientLightDesc,
  InstancedSphereMeshDesc,
  PolylineMeshDesc,
  SelectiveBloomEffectDesc,
  SelectiveOutlineEffectDesc,
} from '@navaramap/three-default-descs'
import {
  DefaultPlugin,
  type DefaultDescriptions,
} from '@navaramap/three-default-plugin'
import { TileJsonPlugin, TreesPlugin } from '@navaramap/three-plugins'
import {
  TrafficMotionDesc,
  loadTraffic,
  type TrafficConfig,
  type TrafficRoads,
} from './traffic'

/**
 * OpenStreetMap Japan's OpenMapTiles vector tileset — the same data the
 * maplibre-gl version of this demo renders, minus the MapLibre style: Navara
 * does not read the MapLibre Style Spec, so each source layer is styled here
 * with Navara's own vector materials.
 *
 * TileJSON, so the tile URL template, zoom range and attribution all come from
 * the document rather than being hardcoded.
 */
const OSM_JP_TILEJSON_URL = 'https://tile.openstreetmap.jp/data/planet.json'

/** Camera pose the demo opens on: a tilted view over Tokyo, as in the original. */
const INITIAL_CAMERA = {
  lng: 139.767165,
  lat: 35.680655,
  height: 0,
  distance: 1600,
  heading: 20,
  pitch: -25,
  roll: 0,
} as const

/** How the fly-to and locate controls frame their destination. */
const ARRIVAL_FRAMING = {
  height: INITIAL_CAMERA.height,
  distance: INITIAL_CAMERA.distance,
  pitch: INITIAL_CAMERA.pitch,
  roll: INITIAL_CAMERA.roll,
} as const

/**
 * A point on the ground plus how far the camera sits from it. Passing one to
 * `setCamera` with a heading aims the camera at the point from that side.
 */
type CameraTarget = {
  lng: number
  lat: number
  height: number
  distance: number
  pitch: number
  roll: number
}

/**
 * Derives an orbit target from where the camera is actually looking: the ground
 * point at the centre of the view, and the camera's distance to it. Returns
 * `null` before the depth buffer has anything in it to pick against.
 */
const readOrbitTarget = (
  view: MapView,
  container: HTMLElement,
): CameraTarget | null => {
  const bounds = container.getBoundingClientRect()
  const picked = view.pickTerrainPosition(
    bounds.left + bounds.width / 2,
    bounds.top + bounds.height / 2,
  )
  if (!picked) return null

  const { lng, lat, height } = vector3ToGeodetic(picked)
  const camera = view.camera.positionECEF
  const { pitch = INITIAL_CAMERA.pitch, roll = 0 } = view.camera.orientation

  return {
    lng,
    lat,
    height,
    distance: Math.hypot(
      camera.x - picked.x,
      camera.y - picked.y,
      camera.z - picked.z,
    ),
    pitch,
    roll,
  }
}

/** Dark palette, in the spirit of the toner style the original demo uses. */
const PALETTE = {
  background: '#14141a',
  earth: '#1b1b21',
  landcover: '#20261f',
  landuse: '#1f1f26',
  park: '#1d2a20',
  water: '#0e1727',
  road: '#4a4a55',
  building: '#7c7c8a',
} as const

/** Contact shadows where the buildings meet the ground and each other. */
const SSAO = {
  intensity: 3,
  radius: 20,
} as const

/** Bloom around the glowing buildings; nothing else is in its mask. */
const BLOOM = {
  strength: 1.2,
  radius: 0.6,
  threshold: 0,
} as const

/**
 * The edges that flash on the beat. Inner edges too, so every roof line and
 * step of a building lights up, not just the outline of the whole skyline.
 */
const EDGES = {
  thickness: 1,
  innerEdges: true,
  /**
   * Metres from the camera over which inner edges fade out. Past that the
   * blocks are a few pixels each and their edges would fill them solid.
   */
  innerEdgeFadeDistance: [1500, 3000],
} as const

/**
 * The water layer. OpenMapTiles' `water` covers rivers, moats and bays rather
 * than open ocean, so the wave scale is capped at the body of water a city
 * actually has; `ocean` would roll swell up the Sumida.
 *
 * The waves only advance while frames are rendered, which here means while
 * something is playing — so the water is a still mirror on the idle map and
 * comes alive with the music, the same bargain the buildings make.
 */
const WATER = {
  /** Slab thickness, in metres: enough to clear the draped land under it. */
  slabHeight: 0.5,
  scale: 'medium',
  /** `waveStrength` with nothing playing, and at a full beat. */
  calmWaves: 1,
  loudWaves: 14,
  /** Metres per second the current carries the waves north. */
  flowSpeed: 0.4,
  /** Camera zoom the material switches on at; see `syncWaterToZoom`. */
  minZoom: 12,
} as const

/**
 * Trees in the woods: OpenMapTiles `landcover` of class `wood`, which in Tokyo
 * is the Imperial Palace, the shrine and temple groves and the park woods. The
 * lawns (`grass`, subclass `park`) stay flat. The model is the low-poly tree
 * `scripts/make-tree.py` writes. They are scenery, not a beat effect: a sway
 * is a slow swing the engine runs, so the wind only follows the loudness over
 * a passage, as the water does, and the trees stand still on the idle map.
 */
const TREES = {
  url: `${import.meta.env.BASE_URL}models/tree.glb`,
  /** Metres tall, give or take `sizeVariation`. */
  size: 11,
  sizeVariation: 0.3,
  /** Trees per hectare: a grove, not a closed forest. */
  density: 150,
  /** Sway of a tree top, as a fraction of its height, quiet and at full level. */
  calmWind: 0,
  loudWind: 0.04,
} as const

/**
 * Colours for Navara's built-in attribution UI, so its popover matches the
 * demo's dark Bootstrap theme instead of its own light default. The credits
 * themselves come from the TileJSON, via `TileJsonPlugin`.
 */
const ATTRIBUTION_STYLE = {
  backgroundColor: 'rgba(33, 37, 41, 0.9)',
  titleColor: '#dee2e6',
  textColor: '#adb5bd',
  nestedTextColor: '#8c949c',
  linkColor: '#6ea8fe',
  listStyleColor: '#6c757d',
  borderColor: 'rgba(255, 255, 255, 0.15)',
} as const

/**
 * The roads that glow with the beat. A draped line bakes into the tile texture
 * and never reaches the emissive buffer the bloom reads, so the glow is a
 * second, undraped copy of the road network floated just off the ground over
 * the draped one, as the water does.
 */
const LIT_ROADS = {
  /** Metres above the ground: enough to clear the draped roads under it. */
  height: 1,
  width: 2,
} as const

/**
 * The ring that runs out over the ground on a bass hit. Undraped, like the lit
 * roads: a tile bakes at most five draped layers, and a draped line would not
 * reach the bloom anyway.
 */
const GROUND_RING = {
  /** Points around the circle. */
  segments: 96,
  /** Metres above the ground the orbit turns around. */
  height: 2,
  /** Pixels. */
  width: 8,
} as const

/** Metres per degree of latitude, near enough for a ring a kilometre across. */
const METRES_PER_DEGREE = 111_320

/** Fallback block height for buildings the data has no height for. */
export const MIN_BUILDING_HEIGHT = 3

/** Baseline fill-light intensity; the visualizer drives it away from this. */
const FILL_LIGHT_INTENSITY = 0.6

const color = (hex: string) => new Color().setStyle(hex)

type MapView = ThreeView<DefaultDescriptions>

/**
 * Decides how tall a building renders. The idle implementation just returns the
 * feature's own height; the audio visualizer swaps in one driven by the
 * spectrum.
 *
 * @param renderHeight - The feature's `render_height`, in metres.
 * @param minHeight - The feature's `render_min_height`, in metres.
 * @param position - Where the building stands, as the centroid of its mesh in
 * world (ECEF) coordinates, or `undefined` when it could not be read.
 */
export type BuildingHeights = (
  renderHeight: number,
  minHeight: number,
  position: Readonly<Vector3> | undefined,
) => { height: number; extrudedHeight: number }

/**
 * Per-building centroids of one tile's building mesh, keyed by batch id as
 * `centroidKey` rounds it.
 *
 * Navara hands the evaluator a feature's properties but not its geometry, and
 * OpenMapTiles' building layer carries no coordinates of its own, so the only
 * place a building's position can be read is the mesh's vertex buffers. Those
 * are dropped from the JS heap on their first GPU upload, so this has to run
 * from `featureCreated`, which Navara emits right after building the mesh and
 * before it is rendered. That reaches into the evaluator's private mesh: if a
 * Navara release changes the layout, this returns `undefined` and the
 * buildings simply have no position, rather than breaking the map.
 */
/**
 * The mesh stores each vertex's batch id as a 32-bit float, which rounds ids
 * past 2^24 — and OpenMapTiles' ids get there. Rounding the evaluator's id the
 * same way makes the two meet.
 */
const centroidKey = (batchId: number) => Math.fround(batchId)

/**
 * Navara draws every undraped vector polyline with the depth test off
 * (`PolylineMesh.initMaterial`), as an overlay: right for a route over the
 * map, wrong for roads in a city, which then shine through every building in
 * front of them. The lit roads turn it back on for their own meshes. Reaches
 * into the evaluator's private mesh, as the centroids below do.
 */
const restoreDepthTest = (evaluator: FeatureEvaluator) => {
  const obj = (evaluator as unknown as { obj?: Object3D }).obj
  obj?.traverse((child) => {
    const { material } = child as Object3D & {
      material?: Material | Material[]
    }
    for (const m of Array.isArray(material) ? material : material ? [material] : []) {
      m.depthTest = true
    }
  })
}

const readBuildingCentroids = (
  evaluator: FeatureEvaluator,
): Map<number, Vector3> | undefined => {
  const mesh = (evaluator as unknown as { obj?: Object3D }).obj as
    | (Object3D & {
        geometry?: { getAttribute: (name: string) => BufferAttribute | undefined }
      })
    | undefined
  const geometry = mesh?.geometry
  if (!mesh || !geometry) return undefined

  const batchIds = geometry.getAttribute('attrBatchId')
  // Tile-local positions, placed by the mesh's transform...
  const local = geometry.getAttribute('position')
  // ...or, for relative-to-eye rendering, absolute positions split into a
  // high and a low part for precision.
  const high = geometry.getAttribute('position_3d_high')
  const low = geometry.getAttribute('position_3d_low')
  if (!batchIds?.array) return undefined
  const isLocal = Boolean(local?.array)
  const read: ((i: number, axis: 0 | 1 | 2) => number) | undefined = isLocal
    ? (i, axis) => local!.getComponent(i, axis)
    : high?.array && low?.array
      ? (i, axis) => high.getComponent(i, axis) + low.getComponent(i, axis)
      : undefined
  if (!read) return undefined

  const sums = new Map<number, [number, number, number, number]>()
  for (let i = 0; i < batchIds.count; i += 1) {
    const id = batchIds.getX(i)
    const x = read(i, 0)
    const y = read(i, 1)
    const z = read(i, 2)
    const sum = sums.get(id)
    if (sum) {
      sum[0] += x
      sum[1] += y
      sum[2] += z
      sum[3] += 1
    } else {
      sums.set(id, [x, y, z, 1])
    }
  }

  if (isLocal) mesh.updateMatrixWorld(true)
  const centroids = new Map<number, Vector3>()
  for (const [id, [x, y, z, count]] of sums) {
    const centroid = new Vector3(x / count, y / count, z / count)
    if (isLocal) centroid.applyMatrix4(mesh.matrixWorld)
    centroids.set(id, centroid)
  }
  return centroids
}

/** Buildings at their real heights — how the map looks with no music playing. */
/**
 * Decides how a building glows into the bloom, from its `render_height` in
 * metres: the colour and the emissive intensity, 0 for none.
 */
export type BuildingGlow = (renderHeight: number) => {
  color: Color
  intensity: number
}

const NO_GLOW = { color: color('#000000'), intensity: 0 }

/** No building glows — how the map looks with no music playing. */
export const noBuildingGlow: BuildingGlow = () => NO_GLOW

export const realBuildingHeights: BuildingHeights = (renderHeight, minHeight) => ({
  height: minHeight,
  // Buildings with no height tag still deserve a footprint block.
  extrudedHeight: Math.max(renderHeight, minHeight + MIN_BUILDING_HEIGHT),
})

/**
 * The lights of the traffic: white head lights and red tail lights, half
 * each.
 */
const TRAFFIC = {
  headColor: '#fff1d6',
  tailColor: '#ff3020',
  /** Radius of a light, in metres. */
  size: 2.5,
  /** Never smaller than this on screen, in pixels. */
  minimumPixelSize: 2.5,
  segments: 6,
  /** Metres left of a road's centre line the cars keep to. */
  lane: 3,
  /**
   * Metres the centre of the view moves before the roads are read again
   * around it: about half the reach of the tiles read.
   */
  reloadMetres: 1500,
} as const

export type MapScene = {
  view: MapView
  /**
   * The ground point the camera orbits, in world (ECEF) coordinates — the
   * centre of the view as of the last `beginOrbit` or `flyTo`.
   */
  orbitCenter: () => Readonly<Vector3>
  /** Swaps the function that decides building heights, and re-renders with it. */
  setBuildingHeights: (heights: BuildingHeights) => void
  /**
   * Swaps the function that decides how each building glows, and re-renders
   * with it.
   */
  setBuildingGlow: (glow: BuildingGlow) => void
  /**
   * How the roads glow into the bloom, or `null` to put them back to the
   * plain draped roads. Intensity 0 leaves them showing, unlit.
   */
  setRoadGlow: (glow: { color: Color; intensity: number } | null) => void
  /**
   * Draws the ground ring around the orbit centre at `radius` metres, or
   * `null` to clear it.
   */
  setGroundRing: (
    ring: { radius: number; color: Color; intensity: number } | null,
  ) => void
  /**
   * Runs the traffic: every car `distance` metres along its road from where
   * it started, its lights at `intensity`. `null` hides it.
   */
  setTraffic: (traffic: { distance: number; intensity: number } | null) => void
  /** Lines the buildings' edges in a colour. Strength 0 is off. */
  setBuildingEdges: (edges: { color: Color; strength: number }) => void
  /**
   * How rough the water runs, from 0 (a still mirror) to 1 (whipped up). The
   * visualizer drives it from the music; `stop` puts it back to 0.
   */
  setWaterChop: (level: number) => void
  /**
   * How hard the wind blows through the trees, from 0 (still) to 1. The
   * visualizer drives it with the water; `stop` puts it back to 0.
   */
  setTreeWind: (level: number) => void
  /** Tints the scene's fill light, as the original demo does with `map.setLight`. */
  setFillLight: (light: { color: Color; intensity: number }) => void
  /** Restores the fill light the map opens with. */
  resetFillLight: () => void
  /**
   * Re-reads the ground point at the centre of the view, so the following
   * `orbitTo` calls turn around whatever the camera is looking at now.
   *
   * @returns The heading the camera is on, to orbit onward from.
   */
  beginOrbit: () => number
  /** Points the camera at the orbit target from the given compass heading. */
  orbitTo: (heading: number) => void
  /** Flies to a location and frames it the way the map opens on Tokyo. */
  flyTo: (to: { lng: number; lat: number }) => Promise<boolean>
  /** Whether the engine redraws every frame or only on change. */
  setContinuousRendering: (enabled: boolean) => void
}

/**
 * Builds the vector basemap: one vector-tile source, one layer per
 * OpenMapTiles source layer.
 */
export const createMapScene = async (
  container: HTMLElement,
): Promise<MapScene> => {
  const view = new ThreeView<DefaultDescriptions>({
    container,
    backgroundColor: color(PALETTE.background),
    defaultAttribution: { style: ATTRIBUTION_STYLE },
  })

  // Every plugin has to be registered before init() — addPlugin() throws after.
  const defaultPlugin = new DefaultPlugin()
  const tilejson = new TileJsonPlugin()
  const treesPlugin = new TreesPlugin()
  view.addPlugin(defaultPlugin)
  view.addPlugin(tilejson)
  view.addPlugin(treesPlugin)

  // Initializes the WASM engine and its workers. Sources and layers can only
  // be added once this resolves.
  await view.init()
  // Custom motions register after init(), like any descriptor.
  view.registerMotion('traffic', TrafficMotionDesc)

  // The extruded buildings are lit geometry, so without a light they render
  // black. The draped (clampToGround) layers bake into tile textures and
  // ignore lighting entirely. The sun gives the building faces different tones
  // so the blocks read as 3D; the ambient fill keeps the shaded sides visible.
  const fillLight = view.addLight<AmbientLightDesc>({
    ambient: { intensity: FILL_LIGHT_INTENSITY },
  })
  view.addLight({ sun: { intensity: 1.5 } })
  // Pin a global instant so the sun lands in the same place on every machine.
  view.atmosphere.date = new Date('2026-06-21T02:00:00Z')

  // The bare globe surface shows through wherever the tiles have no ground
  // cover, so paint it the basemap's base tone instead of the default white.
  view.globe.color = color(PALETTE.earth)

  let orbitTarget: CameraTarget = INITIAL_CAMERA
  view.setCamera(INITIAL_CAMERA)

  // A plain ellipsoid surface for the draped layers to bake onto: this scene
  // has no terrain or raster base of its own.
  view.addLayer({ type: 'terrain', ellipsoid: {} })

  const tiles = await tilejson.addSource({
    type: 'vector-tile',
    url: OSM_JP_TILEJSON_URL,
  })

  // Layer render order follows add order, so the ground cover goes first and
  // roads and buildings stack on top of it.
  view.addLayer({
    type: 'vector',
    source: tiles,
    sourceLayers: ['landcover'],
    polygon: { color: color(PALETTE.landcover), clampToGround: true },
  })
  view.addLayer({
    type: 'vector',
    source: tiles,
    sourceLayers: ['landuse'],
    polygon: { color: color(PALETTE.landuse), clampToGround: true },
  })
  view.addLayer({
    type: 'vector',
    source: tiles,
    sourceLayers: ['park'],
    polygon: { color: color(PALETTE.park), clampToGround: true },
  })
  const { trees } = treesPlugin.addLayer({
    source: tiles,
    sourceLayers: ['landcover'],
    trees: {
      models: [{ url: TREES.url, values: ['wood'] }],
      modelProperty: 'class',
      size: TREES.size,
      sizeVariation: TREES.sizeVariation,
      density: TREES.density,
      wind: TREES.calmWind,
    },
    // No `canopy`: a tile bakes at most five draped layers, and the ground
    // cover, water and roads already take all five — a sixth drops the roads.
  })
  let treeWind: number = TREES.calmWind
  // The flat fill the map has always had, kept as the far-away and fallback
  // look for water.
  view.addLayer({
    type: 'vector',
    source: tiles,
    sourceLayers: ['water'],
    polygon: { color: color(PALETTE.water), clampToGround: true },
  })
  // Over it, Navara 0.3's water material: rivers and bays that catch the sky
  // and the sun, with waves that travel. It has to be extruded rather than
  // draped, because a draped polygon bakes into the tile texture and never
  // reaches the lit shader — a thin slab keeps it off the ground plane
  // without z-fighting the land under it.
  const water = view.addLayer({
    type: 'vector',
    source: tiles,
    sourceLayers: ['water'],
    polygon: {
      color: color(PALETTE.water),
      clampToGround: false,
      height: 0,
      extrudedHeight: WATER.slabHeight,
      water: true,
      waterScale: WATER.scale,
      waveStrength: WATER.calmWaves,
      flowSpeed: WATER.flowSpeed,
      show: false,
    },
  })

  /**
   * Lit water is a city-scale effect. Seen from orbit the oceans are a single
   * sheet of sky reflection, which turns the dark globe into a pale grey ball,
   * so the material only comes on once the camera is down among the rivers;
   * above that the draped fill underneath is all that shows.
   */
  let waterLit = false
  const syncWaterToZoom = () => {
    const lit = (view.camera.zoom ?? 0) >= WATER.minZoom
    if (lit === waterLit) return
    waterLit = lit
    water.update({ polygon: { show: lit } })
  }
  view.on('postRender', syncWaterToZoom)

  view.addLayer({
    type: 'vector',
    source: tiles,
    sourceLayers: ['transportation'],
    polyline: {
      color: color(PALETTE.road),
      width: 2,
      clampToGround: true,
    },
  })

  // Extruded, not draped. The heights come per feature from OpenMapTiles'
  // `render_height` / `render_min_height`, the same properties the maplibre
  // version feeds into `fill-extrusion-height`.
  const buildings = view.addLayer({
    type: 'vector',
    source: tiles,
    sourceLayers: ['building'],
    polygon: {
      color: color(PALETTE.building),
      clampToGround: false,
      height: 0,
      extrudedHeight: 0,
      // The glow the music drives; the visualizer sets both the colour and the
      // intensity, and the bloom mask is attached with the effect.
      emissiveIntensity: 0,
    },
  })

  /**
   * Screen-space effects can only be added once the city exists: allocating
   * their G-buffers before the first tiles are built leaves the base render
   * white. The first batch of building features is the signal — `idle` never
   * arrives at this zoom, because tile processing does not stop.
   *
   * Only ambient occlusion lives here. Screen-space reflections were tried and
   * dropped: with the buildings given a reflectivity, the pass changed exactly
   * zero pixels at both the demo's camera and a street-level one.
   */
  let sceneEffectsAdded = false
  const addSceneEffects = () => {
    if (sceneEffectsAdded) return
    sceneEffectsAdded = true
    view.addEffect({ ssao: SSAO })
    // With `animation` off the engine only redraws on change, and nothing
    // else marks the scene dirty, so the new passes would go unseen.
    view.forceUpdate()
  }

  /**
   * The glow and the edges read the scene through an id mask, so only the
   * layers that name them in `effectIds` take them: the buildings, and the
   * lit roads for the glow. All of it waits for the first beat, so the idle
   * map pays for none of it.
   */
  let beatEffects:
    | {
        edges: ReturnType<typeof view.addEffect<SelectiveOutlineEffectDesc>>
        litRoads: ReturnType<typeof view.addLayer>
        groundRing: ReturnType<typeof view.addMesh<PolylineMeshDesc>>
        bloomId: string
      }
    | undefined
  let litRoadsShown = false
  let groundRingShown = false
  const ensureBeatEffects = () => {
    if (beatEffects) return beatEffects
    const bloom = view.addEffect<SelectiveBloomEffectDesc>({
      selectiveBloom: BLOOM,
    })
    const edges = view.addEffect<SelectiveOutlineEffectDesc>({
      selectiveOutline: { ...EDGES, edgeStrength: 0 },
    })
    buildings.update({ polygon: { effectIds: [bloom.id, edges.id] } })
    const litRoads = view.addLayer({
      type: 'vector',
      source: tiles,
      sourceLayers: ['transportation'],
      polyline: {
        ...LIT_ROADS,
        color: color(PALETTE.road),
        clampToGround: false,
        emissiveIntensity: 0,
        effectIds: [bloom.id],
        show: false,
      },
    })
    litRoads.on('featureCreated', ({ evaluator }) => {
      restoreDepthTest(evaluator)
    })
    // Empty until a hit: a line without positions draws nothing.
    const groundRing = view.addMesh<PolylineMeshDesc>({
      polyline: {
        positions: [],
        ring: true,
        clampToGround: false,
        height: GROUND_RING.height,
        width: GROUND_RING.width,
        emissiveIntensity: 0,
      },
      effectIds: [bloom.id],
    })
    beatEffects = { edges, litRoads, groundRing, bloomId: bloom.id }
    return beatEffects
  }

  /**
   * The traffic waits for the first frame of music, and for its roads: they
   * are read from the tiles around the centre of the view, again whenever
   * the centre moves far enough. Until then nothing runs.
   */
  let traffic:
    | {
        motion: ReturnType<typeof view.addMotion<TrafficMotionDesc>>
        lights: ReturnType<typeof view.addMesh<InstancedSphereMeshDesc>>[]
      }
    | undefined
  let trafficCenter: Vector3 | null = null
  let trafficLoading = false
  let trafficShown = false
  const addTraffic = (roads: TrafficRoads) => {
    const { bloomId } = ensureBeatEffects()
    const lights = [TRAFFIC.headColor, TRAFFIC.tailColor].map((light) =>
      view.addMesh<InstancedSphereMeshDesc>({
        scale: { x: TRAFFIC.size, y: TRAFFIC.size, z: TRAFFIC.size },
        spheres: {
          widthSegments: TRAFFIC.segments,
          heightSegments: TRAFFIC.segments / 2,
          // Black under the light, so a car is only its emissive glow.
          color: color('#000000'),
          emissiveColor: color(light),
          emissiveIntensity: 0,
          minimumPixelSize: TRAFFIC.minimumPixelSize,
        },
        effectIds: [bloomId],
      }),
    )
    // A variable, not a literal: addMotion is typed for the built-in motions,
    // and a literal's `traffic` key would be refused as unknown.
    const config: TrafficConfig = {
      traffic: roads,
      targets: lights.map((mesh, index) => ({
        mesh,
        filter: ({ properties }) => properties['light'] === index,
      })),
      visible: trafficShown,
    }
    traffic = { motion: view.addMotion<TrafficMotionDesc>(config), lights }
  }
  const readTraffic = () => {
    const center = orbitCenter().clone()
    if (
      trafficLoading ||
      (trafficCenter && trafficCenter.distanceTo(center) < TRAFFIC.reloadMetres)
    ) {
      return
    }
    trafficLoading = true
    trafficCenter = center
    loadTraffic(OSM_JP_TILEJSON_URL, orbitTarget)
      .then((roads) => {
        if (traffic) traffic.motion.update({ traffic: roads })
        else addTraffic(roads)
      })
      .catch((error: unknown) => {
        console.warn('Could not read the roads for the traffic:', error)
      })
      .finally(() => {
        trafficLoading = false
      })
  }

  /** Keyed by evaluator, so a tile's centroids go when the tile does. */
  const centroidsByTile = new WeakMap<FeatureEvaluator, Map<number, Vector3>>()
  buildings.on('featureCreated', ({ evaluator }) => {
    const centroids = readBuildingCentroids(evaluator)
    if (centroids) centroidsByTile.set(evaluator, centroids)
  })

  let buildingHeights = realBuildingHeights
  let buildingGlow = noBuildingGlow
  buildings.on('featureUpdated', ({ evaluator }) => {
    addSceneEffects()
    const centroids = centroidsByTile.get(evaluator)
    evaluator.evaluate(
      ({ properties, batchId }) => {
        const renderHeight =
          (properties?.['render_height'] as number | undefined) ?? 0
        const glow = buildingGlow(renderHeight)
        return {
          ...buildingHeights(
            renderHeight,
            (properties?.['render_min_height'] as number | undefined) ?? 0,
            centroids?.get(centroidKey(batchId)),
          ),
          // Both, every time, even unlit: a building given an intensity but
          // no colour multiplies black, and one given neither keeps the last
          // values it had.
          emissive: glow.color,
          emissiveIntensity: glow.intensity,
        }
      },
      { filters: ['render_height', 'render_min_height'] },
    )
  })

  const orbitCenterECEF = new Vector3()
  const orbitCenter = () =>
    orbitCenterECEF.copy(
      geodeticToVector3({
        lng: orbitTarget.lng,
        lat: orbitTarget.lat,
        height: orbitTarget.height,
      }),
    )

  return {
    view,
    orbitCenter,
    setBuildingHeights: (heights) => {
      buildingHeights = heights
      // Marks the layer for re-evaluation on the next frame, which is what
      // fires `featureUpdated` again for the features already loaded.
      buildings.forceUpdate()
    },
    setBuildingGlow: (glow) => {
      if (glow !== noBuildingGlow) ensureBeatEffects()
      buildingGlow = glow
      // The same re-evaluation as the heights; two calls in one frame still
      // make one pass.
      buildings.forceUpdate()
    },
    setRoadGlow: (glow) => {
      if (!glow) {
        if (!litRoadsShown) return
        litRoadsShown = false
        beatEffects?.litRoads.update({ polyline: { show: false } })
        return
      }
      const { litRoads } = ensureBeatEffects()
      litRoads.update({
        polyline: {
          // Only sent when it changes: the colour and the intensity are all
          // that move from frame to frame.
          ...(litRoadsShown ? {} : { show: true }),
          emissiveColor: glow.color,
          emissiveIntensity: glow.intensity,
        },
      })
      litRoadsShown = true
    },
    setGroundRing: (ring) => {
      if (!ring) {
        if (!groundRingShown) return
        groundRingShown = false
        beatEffects?.groundRing.update({ polyline: { positions: [] } })
        return
      }
      const { groundRing } = ensureBeatEffects()
      const { lng, lat, height } = orbitTarget
      const metresPerLng = METRES_PER_DEGREE * Math.cos((lat * Math.PI) / 180)
      const positions = []
      for (let i = 0; i < GROUND_RING.segments; i += 1) {
        const angle = (2 * Math.PI * i) / GROUND_RING.segments
        positions.push({
          lng: lng + (Math.sin(angle) * ring.radius) / metresPerLng,
          lat: lat + (Math.cos(angle) * ring.radius) / METRES_PER_DEGREE,
          height,
        })
      }
      groundRing.update({
        polyline: {
          positions,
          color: ring.color,
          emissiveColor: ring.color,
          emissiveIntensity: ring.intensity,
        },
      })
      groundRingShown = true
    },
    setTraffic: (state) => {
      if (!state) {
        if (!trafficShown) return
        trafficShown = false
        traffic?.motion.update({ visible: false })
        return
      }
      readTraffic()
      if (!traffic) {
        trafficShown = true
        return
      }
      if (!trafficShown) traffic.motion.update({ visible: true })
      trafficShown = true
      traffic.motion.ref.setDistance(state.distance, TRAFFIC.lane)
      for (const lights of traffic.lights) {
        lights.update({ spheres: { emissiveIntensity: state.intensity } })
      }
    },
    setBuildingEdges: ({ color: edgeColor, strength }) => {
      if (strength <= 0 && !beatEffects) return
      ensureBeatEffects().edges.update({
        selectiveOutline: { color: edgeColor, edgeStrength: strength },
      })
    },
    setTreeWind: (level) => {
      const wind = TREES.calmWind + (TREES.loudWind - TREES.calmWind) * level
      if (wind === treeWind) return
      treeWind = wind
      trees.update({ type: 'vector', scatter: { wind } })
    },

    setWaterChop: (level) => {
      water.update({
        polygon: {
          waveStrength:
            WATER.calmWaves + (WATER.loudWaves - WATER.calmWaves) * level,
        },
      })
    },

    setFillLight: ({ color: lightColor, intensity }) => {
      fillLight.update({ ambient: { color: lightColor, intensity } })
    },
    resetFillLight: () => {
      fillLight.update({
        ambient: { color: color('#ffffff'), intensity: FILL_LIGHT_INTENSITY },
      })
    },
    beginOrbit: () => {
      orbitTarget = readOrbitTarget(view, container) ?? orbitTarget
      return view.camera.orientation.heading ?? INITIAL_CAMERA.heading
    },

    orbitTo: (heading) => {
      // Re-aiming at a fixed target from a turning heading orbits the city,
      // which is what `map.setBearing` does in the maplibre version.
      view.setCamera({ ...orbitTarget, heading })
    },

    flyTo: async (to) => {
      const target = { ...ARRIVAL_FRAMING, ...to }
      // Keep the same local solar time at the destination, so the buildings
      // are lit the same way wherever the camera lands.
      view.atmosphere.setDateFromCameraAt({ lng: to.lng })
      orbitTarget = target
      return view.flyTo(target)
    },
    setContinuousRendering: (enabled) => {
      view.animation = enabled
    },
  }
}
