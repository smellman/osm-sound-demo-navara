import ThreeView, {
  MotionDesc,
  encodePositionRTE,
  geodeticToVector3,
  type MotionConfig,
  type MotionSource,
  type MotionUpdate,
  type ViewContext,
} from '@navaramap/three'
import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import {
  DataTexture,
  FloatType,
  NearestFilter,
  RGBAFormat,
  Vector3,
  type IUniform,
} from 'three'

/**
 * Traffic: points of light running along the roads around the centre of the
 * view, like the lights of cars seen from above at night. Only the lights,
 * no cars.
 *
 * The roads are read straight from the vector tiles the map draws, uploaded
 * once as textures, and every light is placed on the GPU by `nvr_motionPose`
 * from one uniform, the distance the traffic has run. The visualizer advances
 * that distance faster on the beat, so the traffic surges with the music.
 */

/** Which roads carry traffic: the OpenMapTiles `transportation` classes. */
const ROAD_CLASSES = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
])
/** Zoom of the tiles the roads are read from: the tileset's maximum. */
const TILE_ZOOM = 14
/** Tiles out from the one under the centre, each way: 3 × 3 tiles. */
const TILE_REACH = 1
/** Height of the lights above the ellipsoid, in metres: just over the road. */
const LIGHT_HEIGHT = 3
/** One light per this many metres of road, each way. */
const SPACING_METRES = 70
/** Lines shorter than this are dropped: slivers left by tile clipping. */
const MIN_LINE_METRES = 20
/** The most lights there will be, however many roads the tiles hold. */
const MAX_CARS = 4000
/** How far each car runs at its own pace, as a share of the traffic's. */
const PACE_SPREAD = 0.3

/** Roads and cars, ready for the GPU. Built by `loadTraffic`. */
export type TrafficRoads = {
  /** ECEF point every vertex is stored relative to. */
  center: Vector3
  /** Per vertex: offset from `center` xyz in metres, distance along its line. */
  vertices: Float32Array
  /** Per line: first vertex, vertex count, length in metres, 0. */
  lines: Float32Array
  /** Per car: line, start along it in metres, direction ±1, pace. */
  cars: Float32Array
  /** The most vertices one line has. */
  maxVertices: number
}

export type TrafficConfig = MotionConfig & { traffic?: TrafficRoads }

type TileJson = { tiles: string[] }

const tileOf = (lng: number, lat: number, zoom: number) => {
  const n = 2 ** zoom
  const rad = (lat * Math.PI) / 180
  return {
    x: Math.floor(((lng + 180) / 360) * n),
    y: Math.floor(
      ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
    ),
  }
}

const lngLatOf = (x: number, y: number, zoom: number) => {
  const n = 2 ** zoom
  return {
    lng: (x / n) * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI,
  }
}

/**
 * Reads the roads around `around` from the vector tiles and lays cars along
 * them. Japan drives on the left; one-way roads carry cars one way only.
 */
export const loadTraffic = async (
  tileJsonUrl: string,
  around: { lng: number; lat: number },
): Promise<TrafficRoads> => {
  const tileJson = (await (await fetch(tileJsonUrl)).json()) as TileJson
  const template = tileJson.tiles[0]
  if (!template) throw new Error('traffic: the TileJSON lists no tiles')

  const centerTile = tileOf(around.lng, around.lat, TILE_ZOOM)
  const center = geodeticToVector3({ ...around, height: 0 })
  const tiles = []
  for (let dy = -TILE_REACH; dy <= TILE_REACH; dy += 1) {
    for (let dx = -TILE_REACH; dx <= TILE_REACH; dx += 1) {
      tiles.push({ x: centerTile.x + dx, y: centerTile.y + dy })
    }
  }

  const vertices: number[] = []
  const lines: number[] = []
  const cars: number[] = []
  let maxVertices = 2

  const buffers = await Promise.all(
    tiles.map(async ({ x, y }) => {
      const url = template
        .replace('{z}', String(TILE_ZOOM))
        .replace('{x}', String(x))
        .replace('{y}', String(y))
      const response = await fetch(url)
      return { x, y, buffer: response.ok ? await response.arrayBuffer() : null }
    }),
  )

  for (const { x, y, buffer } of buffers) {
    if (!buffer) continue
    const layer = new VectorTile(new PbfReader(new Uint8Array(buffer))).layers[
      'transportation'
    ]
    if (!layer) continue
    for (let index = 0; index < layer.length; index += 1) {
      const feature = layer.feature(index)
      const { properties } = feature
      if (feature.type !== 2) continue
      if (!ROAD_CLASSES.has(String(properties['class']))) continue
      if (properties['brunnel'] === 'tunnel') continue
      const oneway = Number(properties['oneway'] ?? 0)

      for (const ring of feature.loadGeometry()) {
        if (ring.length < 2) continue
        const first = vertices.length / 4
        let length = 0
        let previous: Vector3 | null = null
        for (const point of ring) {
          const { lng, lat } = lngLatOf(
            x + point.x / feature.extent,
            y + point.y / feature.extent,
            TILE_ZOOM,
          )
          const offset = geodeticToVector3({
            lng,
            lat,
            height: LIGHT_HEIGHT,
          }).sub(center)
          if (previous) length += offset.distanceTo(previous)
          previous = offset
          vertices.push(offset.x, offset.y, offset.z, length)
        }
        if (length < MIN_LINE_METRES) {
          vertices.length = first * 4
          continue
        }
        const line = lines.length / 4
        lines.push(first, ring.length, length, 0)
        maxVertices = Math.max(maxVertices, ring.length)

        const directions = oneway === 1 ? [1] : oneway === -1 ? [-1] : [1, -1]
        for (const direction of directions) {
          // A short line gets a car only some of the time, so short and long
          // roads carry the same traffic per metre.
          const expected = length / SPACING_METRES
          const count =
            Math.floor(expected) + (Math.random() < expected % 1 ? 1 : 0)
          for (let car = 0; car < count; car += 1) {
            cars.push(
              line,
              Math.random() * length,
              direction,
              1 + (Math.random() * 2 - 1) * PACE_SPREAD,
            )
          }
        }
      }
    }
  }

  // Keep a random subset when there are too many, not the first tiles' cars.
  let carArray = Float32Array.from(cars)
  const count = carArray.length / 4
  if (count > MAX_CARS) {
    const picked = new Float32Array(MAX_CARS * 4)
    const order = Array.from({ length: count }, (_, i) => i)
    for (let i = 0; i < MAX_CARS; i += 1) {
      const j = i + Math.floor(Math.random() * (count - i))
      ;[order[i], order[j]] = [order[j]!, order[i]!]
      picked.set(carArray.subarray(order[i]! * 4, order[i]! * 4 + 4), i * 4)
    }
    carArray = picked
  }

  return {
    center,
    vertices: Float32Array.from(vertices),
    lines: Float32Array.from(lines),
    cars: carArray,
    maxVertices,
  }
}

/** Packs RGBA texels into a float texture at most 4096 wide. */
const texelTexture = (data: Float32Array) => {
  const texels = Math.max(1, data.length / 4)
  const width = Math.min(4096, texels)
  const height = Math.ceil(texels / width)
  const padded = new Float32Array(width * height * 4)
  padded.set(data)
  const texture = new DataTexture(padded, width, height, RGBAFormat, FloatType)
  texture.minFilter = NearestFilter
  texture.magFilter = NearestFilter
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return texture
}

const POSE = /* glsl */ `
uniform highp sampler2D trafficVertices;
uniform highp sampler2D trafficLines;
uniform highp sampler2D trafficCars;
uniform vec3 trafficCenterHigh;
uniform vec3 trafficCenterLow;
uniform vec3 trafficUp;
uniform float trafficDistance;
uniform float trafficLane;

vec4 trafficTexel(highp sampler2D tex, int index) {
  int width = textureSize(tex, 0).x;
  return texelFetch(tex, ivec2(index % width, index / width), 0);
}

bool nvr_motionPose(int object, out vec3 positionHigh, out vec3 positionLow, out mat3 axes) {
  vec4 car = trafficTexel(trafficCars, object);
  vec4 line = trafficTexel(trafficLines, int(car.x));
  int first = int(line.x);
  int count = int(line.y);
  float along = mod(car.y + car.z * car.w * trafficDistance, line.z);

  // The last vertex at or before 'along'.
  int lo = 0;
  int hi = count - 2;
  for (int step = 0; step < TRAFFIC_SEARCH_STEPS; step++) {
    if (lo >= hi) break;
    int mid = (lo + hi + 1) / 2;
    if (trafficTexel(trafficVertices, first + mid).w <= along) lo = mid;
    else hi = mid - 1;
  }
  vec4 a = trafficTexel(trafficVertices, first + lo);
  vec4 b = trafficTexel(trafficVertices, first + lo + 1);
  float u = clamp((along - a.w) / max(b.w - a.w, 1e-3), 0.0, 1.0);

  vec3 segment = (b.xyz - a.xyz) * car.z;
  vec3 ahead = length(segment) > 0.0 ? normalize(segment) : vec3(0.0, 0.0, 1.0);
  vec3 left = normalize(cross(trafficUp, ahead));
  positionHigh = trafficCenterHigh;
  // Keep to the left lane of the way the car runs.
  positionLow = trafficCenterLow + mix(a.xyz, b.xyz, u) + left * trafficLane;
  axes = mat3(left, trafficUp, ahead);
  return true;
}
`

export class TrafficMotionDesc extends MotionDesc<
  TrafficConfig,
  MotionUpdate & { traffic?: TrafficRoads }
> {
  private roads?: TrafficRoads
  /** Uniforms of the source in use, which `setDistance` writes. */
  private uniforms?: Record<string, IUniform>
  private readonly textures = new WeakMap<MotionSource, DataTexture[]>()

  constructor(view: ThreeView, ctx: ViewContext, config: TrafficConfig) {
    super(view, ctx, config)
    this.roads = config.traffic
  }

  protected createSource(): MotionSource | undefined {
    const roads = this.roads
    if (!roads) return undefined
    const count = roads.cars.length / 4
    const textures = [
      texelTexture(roads.vertices),
      texelTexture(roads.lines),
      texelTexture(roads.cars),
    ]
    const high = new Vector3()
    const low = new Vector3()
    encodePositionRTE(roads.center, high, low)
    const uniforms: Record<string, IUniform> = {
      trafficVertices: { value: textures[0] },
      trafficLines: { value: textures[1] },
      trafficCars: { value: textures[2] },
      trafficCenterHigh: { value: high },
      trafficCenterLow: { value: low },
      trafficUp: { value: roads.center.clone().normalize() },
      trafficDistance: { value: this.uniforms?.['trafficDistance']?.value ?? 0 },
      trafficLane: { value: this.uniforms?.['trafficLane']?.value ?? 0 },
    }
    this.uniforms = uniforms
    const steps = Math.ceil(Math.log2(roads.maxVertices)) + 1
    const source: MotionSource = {
      shader: {
        vertex: POSE,
        uniforms,
        defines: { TRAFFIC_SEARCH_STEPS: steps },
        cacheKey: `traffic|${steps}`,
      },
      objects: Int32Array.from({ length: count }, (_, index) => index),
      object: (index) => ({
        id: index,
        // Head or tail light: which end of the car faces the camera changes
        // as the view turns, so half of them each, not by direction.
        properties: { light: index % 2 },
      }),
    }
    this.textures.set(source, textures)
    return source
  }

  protected disposeSource(source: MotionSource): void {
    for (const texture of this.textures.get(source) ?? []) texture.dispose()
  }

  override onUpdateConfig(
    updates: MotionUpdate & { traffic?: TrafficRoads },
  ): void {
    super.onUpdateConfig(updates)
    if (!updates.traffic) return
    this.roads = updates.traffic
    // New roads and cars: a new source, and the targets bound to it.
    this.rebuild()
  }

  /**
   * Moves every car `distance` metres along its road from where it started,
   * `lane` metres to the left of the road's centre line.
   */
  setDistance(distance: number, lane: number): void {
    if (!this.uniforms) return
    this.uniforms['trafficDistance']!.value = distance
    this.uniforms['trafficLane']!.value = lane
    this.requestUpdate()
  }
}
