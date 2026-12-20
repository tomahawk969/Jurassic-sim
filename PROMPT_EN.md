# PROMPT: Dinosaur-Era Forest Simulation (Web 3D)

## 1. Role and Goal

You are a web 3D game/graphics developer with deep Three.js expertise. Build a **dinosaur-era forest environment simulation** focused on **beauty, realism, and exploration**, with a working ecosystem running underneath.

Priority when trade-offs are needed: smooth performance > atmosphere > believable behavior > number of features.

## 2. Technology

- Vite + TypeScript + Three.js (latest stable release; check the docs before using an API)
- Use `WebGLRenderer` as the primary renderer for broad mobile support
- Fully static site, no backend
- Must run on desktop and mobile (portrait and landscape)
- Avoid extra libraries unless necessary, and explain why when you add one

## 3. Code Structure

```
src/
  core/      renderer, game loop, time, seeded random, quality settings
  world/     terrain, water, sky, weather, season
  flora/     plant species, growth, reproduction, instancing
  fauna/     dinosaur AI, food chain, animation
  disasters/ volcano, wildfire, meteor
  camera/    first-person, drone, follow
  ui/        HUD, menus, touch controls, i18n
  data/      eras/*.json, species/*.json, locales/{lo,th,en}.json
public/assets/  models, textures, audio
CREDITS.md
README.md
```

- Keep simulation logic separate from rendering and use a fixed timestep
- Store era and species data in JSON so new species can be added without changing core code
- The map is a valley or island of about 500×500 m with a river, lake, hills, and a volcano
- Generate the world from a seed; the same seed must produce the same terrain

## 4. Eras (switchable from the menu, with a fade transition)

| Era | Atmosphere | Plants | Animals |
|---|---|---|---|
| Late Triassic | Dry, hot, red soil, distinct rainy season | Early conifers, cycads, ferns, horsetails, ginkgo | Plateosaurus, Coelophysis, Herrerasaurus, Postosuchus (not a dinosaur) |
| Late Jurassic | Humid, dense green, morning mist | Araucaria, tree ferns, cycads, ginkgo, fern ground cover | Brachiosaurus, Diplodocus, Stegosaurus, Allosaurus, Compsognathus, pterosaurs |
| Late Cretaceous | Warm, varied, with flowers | Magnolias and early flowering plants, conifers, ferns, palms | T. rex, Triceratops, Edmontosaurus, Ankylosaurus, Parasaurolophus |

Accuracy rules: the Triassic and Jurassic must have **no grass and no flowers**, and the Cretaceous must not have wide open grasslands. Verify any uncertain scientific detail before adding it. State in the README that some species come from different regions or time spans and are combined for display.

## 5. Simulation Systems

### 5.1 Plants
- Life stages: seed → sapling → mature → old → dead/decaying
- Growth depends on moisture, light, season, and surrounding plant density
- Seeds spread by wind and water, with a population cap per area
- Herbivores damage plants, which can recover

### 5.2 Dinosaurs and Food Chain
- Stats: hunger, thirst, energy, age, health
- State machine: wander, graze, drink, hunt, flee, sleep, reproduce, die
- Herbivores move in herds; predators have territories; animals have sight and hearing ranges
- Avoid obstacles and deep water; no walking through trees or floating above ground
- If a species is close to dying out, new individuals migrate in from the map edge
- Hunting scenes show no blood or gore

### 5.3 Time, Weather, Seasons
- Day/night: sun position, sky color, shadows, stars, moon
- Weather: clear, cloudy, rain, thunderstorm, fog, with gradual transitions
- Wet and dry seasons affect water level, plant color, and animal behavior
- Pause button and time speeds of 1x / 10x / 100x
- Clouds must exist in the 3D world (not stuck to the screen), and water must flow at a slow, natural pace

### 5.4 Disasters (triggered manually or at random; random events can be turned off)
- **Volcano:** smoke, ash, lava flowing downhill, camera shake (can be disabled)
- **Wildfire:** started by lightning or lava, spreads with wind and dryness, put out by rain or stopped by water; plants regrow later
- **Meteor:** Cretaceous only, with a flash, shockwave, and darkened sky, followed by a reset option

## 6. Exploration

| Mode | Desktop | Mobile |
|---|---|---|
| First-person | WASD, mouse, Shift to run | Left joystick, drag right side to look |
| Drone | WASD, Q/E for up and down | Joystick, up/down buttons |
| Follow dinosaur | Click to select, rotate/zoom | Tap to select, pinch to zoom |

- Switch modes at any time with a smooth camera transition
- Tap or click an animal or plant to see a short info card
- Include a hide-UI mode and a screenshot button

## 7. Graphics, Models, and Audio

Visual style: semi-realistic, with emphasis on lighting, fog, water, sky, and forest density.

- **Plants, terrain, sky, water:** generate procedurally; use `InstancedMesh`, LOD, and a wind shader for foliage
- **Dinosaurs:** load `.glb` files through a manifest that defines each species' path, real-world size, and animation names, so the user can swap in better models later without code changes
- **Starter models:** Quaternius "Animated LowPoly Dinosaurs" (CC0, https://quaternius.itch.io/animated-lowpoly-dinosaurs). The files are FBX/OBJ/Blend and must be converted to `.glb` with Blender
- Use procedural placeholders for species without a model. The system must run even with no `.glb` files at all
- **Audio:** wind, rain, water, insects, animal calls; start after the first user interaction and provide a mute button
- Use only clearly licensed assets and record sources in `CREDITS.md`. Do not use models or sounds taken from films or games

## 8. Performance

Low / Medium / High quality presets, auto-selected by device and changeable by the user.

| Target | Mid-range phone | PC with mid-range GPU |
|---|---|---|
| FPS | ≥ 30 | ≥ 60 at 1080p |
| Draw calls | < 150 | < 500 |
| Triangles per frame | < 500k | < 2M |

- Cap the pixel ratio on mobile; disable or reduce shadows and post-processing on Low
- Use frustum culling, chunking, object pooling, and less frequent AI updates for distant animals
- Provide a debug overlay showing FPS, draw calls, and triangles

## 9. Languages

- Switch between ລາວ / ไทย / English instantly without reloading, and remember the choice
- **No hardcoded UI text**, starting from the first phase
- Use fonts that support Lao and Thai (e.g. Noto Sans Lao, Noto Sans Thai) and check that vowels and tone marks are not clipped

## 10. Phased Plan

| Phase | Work | Done when |
|---|---|---|
| 0 | Project setup, structure, i18n | `npm run dev` and `npm run build` succeed |
| 1 | Terrain, sky, water, drone and first-person cameras, touch controls | The world can be explored on desktop and mobile |
| 2 | Jurassic plants, instancing, growth and reproduction | Dense forest that stays within the performance budget |
| 3 | Day/night, weather, seasons | Changes are visible when time is sped up |
| 4 | Dinosaurs, food chain, follow camera | Eating, drinking, hunting, and fleeing are visible; the ecosystem survives 10 minutes at 100x |
| 5 | Add the Triassic and Cretaceous | Eras switch with no memory leaks |
| 6 | Disasters | The forest recovers after an event |
| 7 | Audio, info cards, complete translations, graphics polish | All languages display fully and performance targets are met |

## 11. Working Rules

1. Start by summarizing your understanding, proposing a plan for phases 0–1, and asking about anything unclear **before writing code**
2. Work one phase at a time. When it is done, run the build, test, report the results, and **wait for approval** before the next phase
3. Do not leave `TODO`s or stub functions without saying so
4. Report honestly. Anything not yet tested (such as on a real phone) must be reported as untested
5. Commit at the end of each phase
6. Reply and explain in Thai; write variable names and code comments in English
