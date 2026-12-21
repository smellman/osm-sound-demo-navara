# OSM Sound demo — Navara edition

A port of [osm-sound-demo](https://github.com/smellman/osm-sound-demo) from
MapLibre GL JS to [Navara](https://github.com/maplibre/navara), the 3D map
engine (Rust/WASM GIS core + Three.js rendering).

The basemap here is not a style document. Each
[OpenMapTiles](https://openmaptiles.org/) source layer is styled directly with
Navara's own vector materials, and the buildings are extruded per feature from
`render_height` / `render_min_height` — the properties the maplibre-gl version
feeds into `fill-extrusion-height`.

Navara does ship an experimental `MapLibreStylePlugin` that reads a MapLibre
Style JSON, and the demo's original style renders through it. It is not used:
see the note at the end.

## Status

Implemented:

- 3D vector basemap on Navara: land cover, land use, parks, water, roads, and
  per-feature extruded buildings
- Vector tiles from [OpenStreetMap Japan](https://openstreetmap.jp/) (the same
  tileset the original uses), registered from its TileJSON
- Bootstrap UI from the original: About modal, Fly To dropdown, Locate Me, and
  the player navbar (release picker, transport, volume, Go To Release)
- Audio playback of the [Otherman Records](https://www.otherman-records.com/)
  catalogue, streamed through the same CORS proxy the original uses
- The audio-reactive "dancing buildings": each building keeps its real height
  and is lifted from the ground by its frequency band, while the camera slowly
  orbits and the fill light sweeps through the hue circle
- Wave mode (the water button in the player): instead of dancing by band, the
  buildings ripple outward from the centre of the view with the beat, as in
  the original's wave mode
- A bloom glow on the buildings that pulses with the beat, band by band: each
  building glows on its own band's beats and in its own band's colour, so the
  low city lights up with the bass and the towers with the highs, while the
  hue sweep turns all the colours together
- An edge flash on the stronger beats: the buildings' outlines and roof lines
  light up at once and die in about 120 ms, a strobe over the slower glow
- Streets that glow with the bass: the road network lights up on the lowest
  band's beats, in its colour, at a little over half the low buildings' glow
- A ring of light that runs out over the ground from the centre of the view
  on a hard bass hit, 700 m in 0.35 s, fading as it goes
- Traffic on the main roads: small white and red lights, head and tail
  lights seen from above, run along the roads around the centre of the view,
  keeping to the left lane. They cruise between beats and surge forward on the
  bass
- Screen-space ambient occlusion, so the city reads as blocks rather than a
  field of flat panels
- Rivers and bays on Navara's water material, lit and with travelling waves
  that get rougher the louder the music is
- Trees in the woods — the Imperial Palace, the shrine and temple groves, the
  park woods — swaying harder the louder the music is
- VJ mode: the visualizer runs off a live audio input and the interface gets
  out of the way, so the map can be projected

## How to run

Requires [asdf](https://asdf-vm.com/) for the Node.js and pnpm versions pinned
in `.tool-versions`.

```bash
pnpm install
pnpm dev
```

```bash
pnpm build    # tsc && vite build
pnpm preview
```

## VJ mode

VJ mode drives the buildings from a live audio input rather than from the
built-in player, and hides the interface so the map fills the screen. The input
is meant to be a loopback of the system output, so route that first, then press
**Turn On VJ Mode** and grant the microphone permission. Press <kbd>Esc</kbd> to
leave.

The captured audio is deliberately not played back — it is only analysed —
because feeding a loopback of the output back into the output would echo.

Desktop browsers only; the button hides itself where `getUserMedia` is
unavailable.

### macOS

Install [Loopback.app](https://rogueamoeba.com/loopback/) and route the system
output into a virtual input device.

![Loopback screenshot](https://i.gyazo.com/051fe278806212ef0061b2d18acd7359.png)

### Linux

Tested on Ubuntu Studio 25.04 + PipeWire.

```bash
pactl load-module module-remap-source master=VirtualSink.monitor source_name=VirtualMic source_properties=device.description=VirtualMic
```

Use [Helvum](https://gitlab.freedesktop.org/pipewire/helvum) to check the
connection.

![Helvum screenshot](https://i.gyazo.com/3e7d026299a4966a1c306ce6a911385f.png)

## Notes

- The building layer takes a while to fully populate on first load: the vector
  tileset maxes out at zoom 14 and the building geometry is the heaviest part
  of each tile.
- Where the maplibre version splits buildings into 16 `fill-extrusion` layers
  so each can carry one uniform height, Navara evaluates heights per feature
  (`FeatureEvaluator`), so one layer covers all 16 frequency bands. That is
  also why the buildings keep their real heights while they dance: a band
  scales each building from its own height rather than flattening every
  building in the band to one value, so the skyline stays recognisable.
- Wave mode needs each building's distance from the centre of the view, but
  the evaluator passes properties, not geometry, and OpenMapTiles' building
  layer has no coordinates of its own. So when a tile's building mesh is
  created, its vertex buffers are averaged per batch id into one centroid per
  building — before the first GPU upload, after which Navara frees the CPU
  copies. This reads the evaluator's private mesh; if a Navara release
  changes that, wave mode loses its positions and every building rides the
  outermost ring, but the map keeps working. Where the maplibre version sorts
  buildings into 24 concentric 80 m layers, this one delays the beat per
  building by its own distance, over the same 1.9 km reach and at the same
  pace.
- The band levels run through a fast-attack / slow-release envelope, so a beat
  throws the buildings up and they sink back down instead of jittering.
- The lift has a flat part in metres on top of the part proportional to a
  building's own height, so low buildings — and the handful the data gives no
  `render_height` at all, which stand at a fallback 3 m — visibly move too
  rather than only the towers swinging.
- With nothing playing, the buildings stand at their real heights and the
  engine only redraws on change; playback switches on continuous rendering.
- The basemap credits come from the TileJSON's `attribution` field, which
  `TileJsonPlugin` hands to Navara's built-in attribution UI — nothing is
  declared by hand. That UI docks itself to the bottom of the *viewport*, where
  the fixed-bottom player navbar would cover it, so `style.scss` lifts it by
  the navbar height that `fitMapToNavbar` publishes as a CSS variable.
- **Screen-space effects have to be added after the first tiles are built.**
  Allocating their G-buffers during setup leaves the base render white — with
  the bloom threshold at 1.0, extracting nothing, the frame is still white, so
  it is the base render rather than the extraction. Both the bloom and the
  ambient occlusion therefore wait for the first batch of building features.
  `idle` is no use as a signal: at this zoom tile processing never stops.
- The glow follows what a beat adds over a 1.2s baseline, not the loudness
  itself. Every signal in the chain sits near its ceiling — the loudest band's
  median is 0.82 against a maximum of 0.93 — so driving the glow from one
  directly gives a city that glows flat out instead of pulsing. Each band has
  its own baseline, so a band glows on its own beats.
- The glow is a per-feature emissive, evaluated with the heights, which
  Navara 0.4 supports. The evaluator returns both the colour and the intensity
  for every building, every time, including the unlit ones: a building given
  an intensity but no colour multiplies black, and one given neither keeps
  the last values it had. Setting the glow on the layer with `update()` every
  frame, as before, would also re-run the whole evaluation a second time.
- The edge flash is Navara 0.4's `selectiveOutline` with `innerEdges`, which
  also draws roof lines and steps, not only the outline of the skyline. It
  follows the same beat signal as the glow, against the loudest band, but only
  past a floor: over three tracks of the catalogue that signal sits under 0.03
  three quarters of the time, and a floor of 0.04 flashes the edges about once
  every one to two seconds. Inner edges fade out from 1.5 to 3 km, where the
  blocks are too small for their edges not to fill them solid. Like the bloom,
  the outline pass waits for the first beat, so the idle map does not pay for
  it.
- The road glow is a second, undraped copy of the road network, 1 m over the
  draped one: a draped line bakes into the tile texture and never reaches the
  bloom, the same reason the water is a slab. It waits for the first beat and
  is hidden on stop. It is not free — with the road glow on, a test run went
  from about 36 to about 28 fps — and `blur` on the lines made it worse
  (12 fps) and broke the render, so the lines are sharp.
- The ground ring is a `PolylineMeshDesc` around the orbit centre, undraped
  like the lit roads, its positions rebuilt every frame while it runs and
  emptied between rings. It fires when the lowest band's punch crosses 0.06,
  and again only once it has fallen under half of that: over the first two
  minutes of three tracks of the catalogue, 0.4 to 0.8 rings a second. A
  330 ms gap caps it at about three a second, the most a flash should repeat.
- The traffic is a custom Navara motion (`MotionDesc`, in `src/traffic.ts`)
  moving two instanced sphere meshes, one for the white lights and one for
  the red. Navara keeps tile geometry to itself, so the roads are read
  straight from the same vector tiles: the 3 × 3 zoom-14 tiles around the
  centre of the view, decoded with `@mapbox/vector-tile` and `pbf`, keeping
  the `transportation` classes `motorway` to `tertiary` above ground. They
  are read again when the centre moves 1.5 km. The roads and the cars, one
  every 70 m each way and at most 4000, go to the GPU once as float
  textures, and the motion's shader places every light along its road from a
  single uniform: the distance the traffic has run, which the visualizer
  advances at 40 m/s plus up to 160 m/s more on the bass. One-way roads carry
  cars one way only. Tokyo's main roads are mostly mapped as a one-way line
  per carriageway, so a light's colour is not its direction: half are white
  and half red. In a test run the frame rate stayed at about 29 fps.
- **Navara draws undraped vector polylines with the depth test off.**
  `PolylineMesh.initMaterial` sets `depthTest = false`, as an overlay, so the
  floating roads drew over every building in front of them, and the edge
  flash then outlined them across the roofs. The lit road layer turns the
  depth test back on for its own meshes on `featureCreated`, through the
  evaluator's private mesh, as the building centroids do. Still the case in
  0.4.0.
- Screen-space reflections were tried and dropped. With the buildings given a
  reflectivity, the pass changed exactly zero pixels at both the demo's camera
  and a street-level one.
- The water is two layers over the same source. Navara's water material only
  reaches the lit shader on a polygon that is *not* draped — a draped one bakes
  into the tile texture — so the lit water is a thin extruded slab, and the old
  draped fill stays underneath it. The slab is only shown from zoom 12 up:
  seen from orbit every ocean becomes one sheet of sky reflection and the dark
  globe turns into a pale grey ball. Waves also only advance while frames are
  being rendered, which in this demo means while something is playing, so the
  idle map gets a still mirror for free.
- The trees come from `TreesPlugin` over the OpenMapTiles `landcover` of class
  `wood`. Park lawns are their own class (`grass`, subclass `park`) and stay
  flat. Navara ships no tree model, so `public/models/tree.glb` is a low-poly
  one that `scripts/make-tree.py` writes (`python3 scripts/make-tree.py` after
  changing its shape or colours). They are scenery rather than a beat effect:
  a sway is a slow swing the engine runs, so the wind follows the smoothed
  loudness, as the water does.
- **A tile bakes at most five draped layers.** The ground cover (`landcover`,
  `landuse`, `park`), the water fill and the roads take all five. A sixth —
  `TreesPlugin`'s `canopy` fill — logs `Exceeded maximum MVT texture slots`
  and the roads stop rendering, so the trees go without a canopy. Anything
  else draped needs one of the five, or has to be undraped.
- `depthOfField` cannot be used: Navara's wrapper builds the underlying
  `DepthOfFieldEffect` without passing the camera, so every frame throws
  `Cannot read properties of null (reading 'elements')`. `addEffect` itself
  succeeds, which makes it look like a scene problem rather than a one-line
  upstream bug. Still the case in 0.4.0.
- The experimental `MapLibreStylePlugin` works — the demo's original
  `maptiler-toner-ja` style renders, labels and all — but is not used here. It
  needs `text-font` rewritten as `["literal", [...]]`, cannot read the legacy
  `{stops: ...}` form, does not read the style's `glyphs` endpoint so fonts
  must be supplied by hand, and keeps its sources private, which means a second
  copy of the same tileset. The hand-written dark palette is also the look this
  demo wants.
- `@navaramap/three` ships the navara-usage and navara-issue skills, for AI
  coding agents working on this project. `pnpm-workspace.yaml` permits them,
  so `pnpm install` links them into `.claude/skills/`, and they follow the
  installed Navara version.

## License of the code

BSD 3-Clause License — see [LICENSE](LICENSE).

## Attribution

Vector tiles by [OpenStreetMap Japan](https://openstreetmap.jp/), data ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
The original sound example was developed by
[Mapbox](https://docs.mapbox.com/mapbox-gl-js/example/dancing-buildings/), and
the music in the original demo is by
[Otherman Records](https://www.otherman-records.com/) (CC BY-NC 2.1 JP).
