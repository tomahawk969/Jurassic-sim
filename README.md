# Dinosaur-Era Forest Simulation

A 3D web-based Mesozoic forest environment simulation focused on beauty, realism, performance, and exploration across desktop and mobile browsers, backed by deterministic ecological simulation, procedural Web Audio soundscapes, interactive species Info Cards, and full English / Thai / Lao localization.

## V9 Forest weather and water

Low mist drifts below the canopy near dawn and after rainfall. Wet foliage bends under the weight of water and flutters less in gusts. Drinking and wading disturb the water normals, so nearby wavefronts move reflected light. The shader tracks up to six active wavefronts. Low, medium and high quality limit the number of mist patches to 12, 32 and 54.

Open `#ecology` for the live field map or `#gallery` for stills, including a V9 dawn capture. The map runs a separate simulation and uses a software portrait renderer. The map and portrait work without WebGL 2.

## V8 Nests and families

In the field map choose **Find nest** to fast-forward up to 1,200 simulation seconds and pause at a nest. Select **Play** to resume. Tap an egg to follow a parent. A nest represents one viable egg. Incubation is scaled to each species' compressed life cycle. Attendance speeds development, rain slows it, and ten continuous seconds of flooding destroy the egg. Births are counted at hatching. Ground parents alternate nest duty when their immediate needs and safety permit. The timing and social behaviour are illustrative simulation assumptions.

## V7 Steering

Open `#models?turn` for the turning demonstration. Select **เดินเลี้ยวซ้าย–ขวา** for linked turns or **กลับตัว** for reversals. The head leads, the outer foot covers more distance and the tail follows the arc. Straight walking and running use the existing stride curves. All 13 dinosaur rigs support the software fallback. The full forest needs WebGL 2.

## Publishing and offline preview

The Vite build uses relative paths for project sites. In GitHub **Settings → Pages**, select **GitHub Actions** under **Source**. Push to `main` or run **Deploy GitHub Pages** manually. While Pages is disabled the workflow reports a warning, skips deployment and still uploads the **Jurassic-Sim-offline** artifact. A successful build alone does not mean the site is live.

To generate a local copy after `npm ci`, run `node tools/offline.mjs`. The resulting `Jurassic-Sim.html` contains the bundled application, model data and gallery. Open the file in a browser. Run `npm run verify` for the regression suite and `npm run check:ecology` for extended population checks.

## V6.2 Dinosaur models

Open `/#models` to select a species. For any of the 13 dinosaurs, choose a pose and press **ใบหน้า** to follow the head. **เต็มตัว** returns to the whole animal. Pause, orbit and zoom work in either view. **คืนมุมกล้อง** restores the default camera.

All three eras now use the same skinned dinosaur models in the forest, the turntable and the ecosystem portrait. The 12 additional profiles in `src/v6/profiles.ts` describe proportions and joint locations in metres. The sculptor adds species-specific facial sections, movable jaws, lids, markings and structures such as the ceratopsian shield and the stegosaur plates. Plateosaurus now walks on two legs at both distances. Postosuchus and the pterosaur retain their original rigs. Colours, soft tissues and movement are illustrative reconstructions.

Low, medium and high quality show up to 2, 4 and 10 nearby dinosaur skins respectively. A followed animal takes priority. Individuals share geometry and textures with separate skeletons. Distant animals use the lightweight instanced meshes. Foot placement is solved in the local ground plane. Pitch and bank follow the animal on a slope.

After building, `node tools/offline.mjs --models` produces a standalone turntable at `dist/Jurassic-Models.html`.

Run `node tools/check-species.mjs` to check skin weights, finite geometry, floor contact and drinking height across all six poses. These checks also run in `npm run verify`.

## V6.1 Allosaurus prototype

This revision reshapes the brow crests, eye sockets, muzzle and tooth rows, deepens the ribcage and blends the hips into the tail base. The face and body use the same deterministic scale pattern in both viewers. Switch to the face camera and scanning motion to inspect the eyelids and jaw.

Open `/#v6` to inspect the original Allosaurus study. Drag to orbit or press the 45° button. The Thai controls select walking, running, scanning, feeding, drinking or sleeping, with full-body, face and foot cameras, pause and half speed. The animal walks in place for inspection. The WebGL foot camera shows a gently uneven surface. The CPU fallback draws the same skeleton on a flat floor. The original ecosystem and its population are unchanged.

The 29-bone rig uses distance-based foot travel and a two-link leg solver. Muscle movement is approximated with weighted deformation, breathing and changes in thigh volume. Colours, skin pattern and movement are artistic reconstructions.

After `npm run build`, use Node 24 to build each review copy.

- `node tools/v6-studio.mjs` writes a self-contained viewer at `dist/v6.html`.
- `node tools/v6-glb.mjs` writes `dist/Allosaurus-V6.glb` with six baked flat-floor clips, a colour map and a normal map. Runtime terrain adjustment lives in the viewer.
- `node tools/inline/allosaurus.mjs` builds the lightweight conversation fragment at `dist/allosaurus.html`.
- `node tools/check-v6.mjs` checks skin weights, floor clearance and foot targets.

## V5.2 animal detail and motion

The portrait renders at up to 1620 × 684 pixels, with filtered scale patterns and a smoother silhouette. Drag or press **Rotate** while paused to inspect the skin. During playback the portrait follows the browser refresh cycle. Actual frame rate depends on the device and scene.

The forest interpolates position, heading and stride between simulation ticks. The follow camera tracks that same pose. Walking and running clips share a distance-based phase, so changing speed or model detail preserves the footfall cycle. The ecosystem still advances at its original fixed timestep.

Run `node tools/fauna.mjs` to regenerate the three close-up GLBs and `npm run verify` to check the rigs, clips and motion tests.

## V5.1 field observations

In the ecosystem map, select a marker to follow the individual. Drag the portrait or press the rotate button to turn the animal, even while paused. A small software renderer draws the original procedural rigs, including their gait and skin pattern, without WebGL. The backdrop illustrates the light and weather in a representative habitat. It does not reproduce the selected animal’s exact surroundings. Motion in the portrait plays at an observation pace even when the simulation clock runs faster.

The population graph counts living animals by diet at 12-minute intervals on the simulation clock. It includes the latest readings and retains up to one day. Shading marks forced rain and drought periods. Switching era or restarting clears the history.

Run `node tools/inline/build.mjs` to build a self-contained Thai fragment in `dist/jurassic-valley.html` for the conversation viewer. The compact edition uses the same FieldStudy simulation. It restores the selected controls when supported by the host. Each load starts a fresh population. The full 3D forest remains available at the application root.

## V5 animal behavior and ecosystem

Open `/#ecology` or choose **Ecosystem map** in the 3D view. Browsers without WebGL 2 open the live map automatically. Tap an animal or use the arrows to follow individuals. The trail shows recent movement, dashes connect the selected animal to its goal, and circles mark remembered water, food and danger. The water gauge shows meters above or below the baseline. The gallery at `/#gallery` contains six previously captured views of the forest. All views are included in the offline HTML.

The map runs its own seeded experiment with the same terrain, animal, plant, weather and season systems. It uses medium quality, quarter-second steps, simplified daylight and no disasters. Changing era or restarting resets the experiment. The 3D scene has a separate clock and population. In the map, compare seasonal conditions with the drought and rain presets at 1×, 5× or 20×. Water levels change gradually. The simulation may advance more slowly on busy devices.

- Animals differ in caution. Stress affects energy and vigilance, fades with rest, and recent threats influence where individuals choose to eat, drink or wander. During dry periods a herd can shift its range toward a still-wet bank remembered by a member.
- Terrestrial animals must reach a resource and stop to feed or drink. If progress stalls they can search locally for a detour. Food and water memories expire. Juveniles favor a familiar adult and nearby healthy adults can deter predators.
- Browsing damages individual plants. Invertebrates are a renewable resource per 20 m cell and fish use a shared renewable stock. Predators and scavengers share a limited amount of meat. Decomposed remains temporarily boost local plant recovery and growth.
- The ledger separates births, deaths and arrivals. Existing immigration rules allow one arrival per species every 42 simulation seconds when numbers are at or below the species minimum. This is an open population. The rates, memory spans and protective behaviors are illustrative modeling assumptions.
- In 3D, **Follow** shows stress and current activity. Walking and feeding use separate poses. Wet ground records passing feet and shallow water ripples near animals. These visual traces are local to the camera.

Run `npm run check:ecology` for a simulated year in each era with drought, rain and a return to seasonal weather. It checks population accounting, vital ranges and resource use and reports causes of mortality. To produce the offline file, run `npm run build` followed by `node tools/offline.mjs`.

## V4 forest light and understory

The opening view looks across the lake at about 07:06. Press `V` to descend to eye level, drag to look around, or use the First-Person camera control. Toggle **Debug** for the rendering statistics. Choose **Rain** and then **Clear** to see the ground and leaves dry over time.

- Forest-floor detail is generated in 10 m tiles around the camera. Fern colonies favor sheltered banks. Cycads occur in Triassic and Jurassic scenes and flowering shrubs in Cretaceous scenes. These decorative instances, roots, fallen wood and leaf litter do not add food, collision obstacles or entries to population statistics.
- The renderer uses the existing plant pool to estimate shade and position root flares. A local texture provides soft contact shading below trunks and terrestrial animals. Simulated rain changes leaf and soil reflectance. Solar intensity controls drying.
- The sky uses a wind-driven cloud layer, backlit cloud clusters and low mist that keeps its depth at eye level. Light shafts use translucent geometry and sample the directional shadow map. Airborne spores drift with the wind. These are visual approximations.
- Low, Medium and High use 26, 44 and 62 m detail radii. Low omits light shafts and uses simplified fern meshes. The same seed and quality reproduce the initial layout.

Run `npm run verify` with Node 24 after `npm ci` to run the unit tests, production build and model checks.

## Forest surfaces and plant models

The active project uses the checked-in `src/` and `public/` directories.

The terrain uses a seeded detail texture for soil, gravel, moss and rock strata. Slope, humidity and seasonal water level affect shading. Small stone clusters follow the visible terrain triangles. These are decorative and do not change collision or navigation heights.

Each of the ten plant types has near and far geometry with curved sprays and a generated leaf silhouette. Wind and cutout shadows use the same shape. The textures and colors are visual interpretations. Run `node tools/check-forest.mjs` after installing dependencies to check both model resolutions and all three eras.

## Animal viewer and offline edition

Use Node 24. Run `npm ci`, then `npm run dev` and open `/#models` for the turntable. The root URL opens the forest. Drag to orbit, zoom with a mouse wheel or pinch, and use the pause control to inspect a pose. Use the forest button to enter the ecosystem.

Run `npm run build` and then `node tools/offline.mjs` to generate `Jurassic-Sim.html`. The file contains the application, fonts, model generators and any enabled GLBs. Open the downloaded file in a WebGL 2 browser with JavaScript enabled. It opens in the forest. Select **ดูโมเดล 3D** to inspect the animal models.

The renderer projects a shared tile of simulated scales and pigmentation in rest space. This skin effect is applied in Three.js, so a separate GLB viewer will only show the base colors. The gait uses distance traveled to set stride phase. Terrestrial animals have separate stance and lift phases for each foot. Local slopes are approximated by torso pitch without per-foot terrain contact. Colors and locomotion are visual interpretations.

## Features (Phases 0–7 Complete)

- **Three Switchable Mesozoic Eras:** Switch live between **Late Triassic** (`~228–201 Ma`, dry terracotta red-soil uplands with sharp monsoon rains), **Late Jurassic** (`~163–145 Ma`, humid misty conifer and fern forests), and **Late Cretaceous** (`~100–66 Ma`, sunlit coastal valleys with early flowering plants) via the header Era selector. Each switch plays a smooth fade-to-black veil, disposes all previous WebGL and simulation resources with zero leaks, and rebuilds the valley for the active era and seed while preserving weather mode, audio mute, random-disaster, and camera-shake settings.
- **10 Era-Specific Flora Species & 5-Stage Lifecycle:** Fixed-timestep plant simulation (`seed` → `sapling` → `mature` → `old` → `dead`) with instanced 2-LOD wind-animated rendering and wind/water dispersal:
  - **Late Triassic:** `early-conifer`, `cycad`, `ground-fern`, `horsetail`, `ginkgo`
  - **Late Jurassic:** `araucaria`, `tree-fern`, `cycad`, `ginkgo`, `ground-fern`
  - **Late Cretaceous:** `magnolia`, `flowering-shrub`, `araucaria`, `ground-fern`, `palm`
- **15 Era-Specific Fauna Species & Autonomous AI:** Fixed-timestep ecosystem simulation with 8-state AI (`wander`, `graze`, `drink`, `hunt`, `flee`, `sleep`, `reproduce`, `die`), age stages (`juvenile`, `adult`, `elder`), herd/pack cohesion, territorial hunting, peaceful non-violent predation, and anti-extinction valley migration:
  - **Late Triassic:** `plateosaurus`, `coelophysis`, `herrerasaurus`, `postosuchus` *(rauisuchian archosaur — not a dinosaur)*
  - **Late Jurassic:** `brachiosaurus`, `diplodocus`, `stegosaurus`, `allosaurus`, `compsognathus`, `pterosaur` *(flying reptile — not a dinosaur)*
  - **Late Cretaceous:** `tyrannosaurus`, `triceratops`, `edmontosaurus`, `ankylosaurus`, `parasaurolophus`
- **Dynamic Sky, Seasons & 5 Weather States:** Full 24-hour diurnal sun and opposing moon arcs with dynamic exposure adjustment, twinkling starfield, era-shaped Wet/Dry annual seasons (varying lake/river water levels, soil moisture, growth rates, and foliage dryness), and `Auto` or manual weather across `Clear`, `Cloudy`, `Rain`, `Thunderstorm`, and `Fog` with 3D clouds, wind-tilted rain streaks, ripples, and lightning flashes.
- **Natural Disasters & Forest Recovery:** Compact **Disasters** popover (with optional **Random Events** and **Camera Shake** toggles):
  - **Volcanic Eruption:** Full eruption cycle with drifting instanced ash plume, falling ash, downhill molten lava channels, sky darkening, camera shake, scorching, and wildfire ignition.
  - **Wildfire:** 50 × 50 cell wind- and dryness-driven spread (also triggered by dry lightning or lava). Rivers and the central lake act as hard **water firebreaks**, rain extinguishes active fires cleanly, charred terrain regenerates via pioneer seeding, and wildlife flees active fronts.
  - **Chicxulub-Scale Meteor Impact *(Late Cretaceous only)*:** Blazing approach, impact flash, expanding 3D shockwave ring, darkened impact-winter sky, and aftermath **Reset World** banner.
- **Procedural Web Audio Soundscape:** Synthesized entirely in real time with the Web Audio API (zero external audio files, zero 404s). Unlocks cleanly on the first user interaction and provides layered wind gusts, rain and thunder rumbles, stream/lake wash near water, humid forest insect ambience, distance-attenuated periodic calls per creature archetype, volcanic rumble, wildfire crackle, and meteor impact boom. Mute/unmute from the header button or `M` hotkey (persisted in `localStorage`).
- **Interactive Species Info Cards:** Click or tap any living animal or plant in the 3D scene to inspect a glassmorphic Info Card with its localized name, italic scientific name, accurate taxonomic badge (`Dinosaur` / `Flying Reptile` / `Non-Dinosaur Reptile` / `Plant`), ecological traits (layer, dispersal, diet, size), live condition bars, and species description. Selecting a plant renders a subtle pulsing ground highlight ring; selecting an animal enters **Follow** mode with live telemetry sync. Press `Escape` or click empty sky/ground to close.
- **Multilingual UI (EN / TH / LO):** Instant live switching between **English**, **Thai (`ไทย`)**, and **Lao (`ລາວ`)** with bundled offline Noto Sans fonts (`@fontsource/noto-sans`, `@fontsource/noto-sans-thai`, `@fontsource/noto-sans-lao`), zero hardcoded UI text, and generous line-height so Thai/Lao diacritics never clip.
- **Seeded 500 × 500 m Valley & Triple Cameras:** Deterministic era-tinted terrain with cratered volcano, river, and central lake; smooth **Drone**, **First-Person**, and **Follow** cameras with trunk/cliff/water collision; screenshot export (`PNG`); hide/show UI mode; and responsive touch controls for mobile portrait and landscape screens.

## Controls

- **Desktop:**
  - `WASD` / `Arrow Keys`: Move (Drone flight or First-Person walk)
  - `Q` / `E`: Descend / Ascend (Drone mode)
  - `Shift`: Boost / Run
  - `Click + Drag` or `Double-Click` (pointer lock, `Esc` to release): Look around
  - `Click` on animal: Enter Follow camera mode and open the live Animal Info Card
  - `Click` on plant: Highlight the plant and open the Plant Info Card
  - `Drag` / `Scroll` (Follow mode): Orbit and zoom around the followed creature
  - `V`: Toggle Drone / First-Person camera mode (or exit Follow back to Drone)
  - `M`: Mute / Unmute procedural Web Audio soundscape
  - `H`: Hide / Show HUD
  - `Space`: Pause / Resume simulation clock
  - `Escape`: Close open Info Card or Disasters popover (or release pointer lock)
- **Touch / Mobile:**
  - Left virtual joystick: Move
  - Right touch pad: Drag to look around
  - `Up` / `Down` (Drone) or `Run` toggle (First-Person): Vertical flight / sprint
  - `Tap` animal / plant: Open Info Card (and enter Follow mode for animals)
  - `Drag` / `Pinch` (Follow mode): Orbit and zoom around the followed creature

## Swapping External `.glb` Models

All 15 species use animated instanced rigs at a distance. The three legacy GLB files for Brachiosaurus, Stegosaurus and Allosaurus are disabled by default so the V6 skins appear at close range and in Follow mode. The switch distance scales with the quality preset. The source meshes are generated locally with Three.js. Skin colors and markings are artistic reconstructions.

Run `node tools/check-fauna.mjs` to verify the meshes, foot heights and animation clips after installing dependencies. Run `node tools/fauna.mjs` after `npm ci` to regenerate the three bundled GLBs. Their forward axis is +X, so their manifest entries use a rotation of −π/2 about Y. The simulation uses +Z. Set an entry to `"enabled": false` to keep its procedural rig at every distance.

To replace a species with another licensed model, follow these steps.

1. Place the `.glb` file in `public/assets/models/<species-id>.glb` (for example, `plateosaurus.glb`, `brachiosaurus.glb`, `tyrannosaurus.glb`, `triceratops.glb`, `ankylosaurus.glb`, or `parasaurolophus.glb`).
2. Open `public/assets/models/manifest.json` and set `"enabled": true` for that species.
3. Adjust `realWorldHeightM`, `yOffset`, `rotationYOffset`, and animation clip names (`idle`, `walk`, `run`, `eat`, `drink`, `attack`, `sleep`, `die`) to match your `.glb`.
4. Reload or rebuild — the renderer loads enabled `.glb` models via `GLTFLoader` and automatically falls back to the procedural rig if a file fails to load.

## Automatic quality and graphics recovery

- **Automatic quality:** if the average frame rate stays below 24 FPS for 3 seconds (after a 4-second warm-up), quality drops one level (High → Medium → Low). It never raises quality by itself, waits 10 seconds between changes, and pauses while the simulation runs at 10x or 100x because graphics settings cannot fix that. The change is not saved, so the next visit starts from the detected level again. Choosing a level in the HUD turns automatic changes off for that session. Logic: `src/core/adaptiveQuality.ts`.
- **Lost graphics context:** Three.js already restores the WebGL context. The app also shows a short notice when it is lost and restored, and lowers quality if it is lost twice within a minute.

## Tests

```bash
npm test           # unit tests (vitest): adaptive quality, clock, seeded random, era data, locales
npm run check:ecology  # extended three-era population test
npm run check      # model and forest checks in tools/
npm run verify     # typecheck + tests + build + checks (the same steps CI runs)
```

The tests cannot run WebGL, so frame rate, visuals, touch controls, and memory use across era switches still need a manual check in a real browser.

## Performance Budgets

Rendering uses instanced meshes, distance LOD, frustum culling, pooled simulation records, and strict DPR clamping (capped at `1.5` on mobile/coarse-pointer devices and `2.0` on desktop) to stay comfortably within target budgets even during active disasters:

| Preset | Draw Calls Target | Triangles Target |
| --- | --- | --- |
| **Low** | `< 150` | `< 500,000` |
| **Medium** | `< 300` | `< 1,200,000` |
| **High** | `< 500` | `< 2,000,000` |

## Tech Stack

- **Vite** — fast static build tooling and dev server (`base: "./"` for portable static hosting)
- **TypeScript** — strict static typing across simulation, rendering, audio, and UI
- **Three.js (`WebGLRenderer`)** — broad desktop and mobile WebGL2/WebGL compatibility with zero backend dependencies
- **Web Audio API** — real-time procedural soundscape synthesis with zero external audio assets
- **Bundled Fonts** — `@fontsource/noto-sans`, `@fontsource/noto-sans-thai`, and `@fontsource/noto-sans-lao` for 100% offline English, Thai, and Lao rendering

## Commands

```bash
npm run dev        # Start local Vite development server
npm run typecheck  # Run strict TypeScript type checking (tsc --noEmit)
npm run build      # Typecheck and build static production bundle into dist/
npm run preview    # Preview the production build locally
```

## World & Simulation Design

- **Map Layout (~500 × 500 m Valley):** Bounded valley surrounded by hills and ridges, with a volcano on one side and a meandering river feeding a central lake.
- **Deterministic Seeded Generation:** Terrain, flora, fauna, weather schedules, and disaster randomness derive from the active seed string for reproducible worlds.
- **Fixed-Timestep Simulation:** Decoupled from rendering via `SimulationClock` with pause and `1x` / `10x` / `100x` speed multipliers.
- **Multilingual UI (EN / TH / LO):** Reactive `I18n` controller with persisted locale preference and zero hardcoded UI text.

## Scientific Accuracy Disclaimer

- Era flora and fauna rules follow broad paleobotanical boundaries: Late Triassic and Late Jurassic ecosystems exclude true grasses and flowering plants, while Late Cretaceous introduces early flowering plants (`magnolia`, `flowering-shrub`) while still excluding true grasses and wide open grasslands.
- Not every prehistoric reptile featured is a dinosaur: **Postosuchus** (Late Triassic) is a crocodile-line rauisuchian archosaur, and **Pterosaurs** (Late Jurassic) are flying reptiles. Info Cards label each group accurately.
- **Combined Assemblages Note:** Across all three eras (Late Triassic, Late Jurassic, and Late Cretaceous), featured flora and fauna species originate from different geographic regions (such as North America, Europe, South America, and Asia) or slightly different geological time spans within their broader era, and are combined inside this single valley for educational display and interactive ecosystem simulation.
