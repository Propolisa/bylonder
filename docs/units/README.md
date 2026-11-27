# Units

A unit computes one Blender type in an exported page: a modifier, a driver, a constraint, a shader node, a Geometry
Nodes node or a block of Blender's code outside them. Each type key (`modifier:BEVEL`, `constraint:IK`) runs on a
licence-free implementation in the runtime, on Blender's own kernel (GPL, shipped as its own file) or as the baked
result, picked per scene by the export; a unit the page registers takes over from any of them.

| Page | What it holds |
|---|---|
| [registry.md](registry.md) | Generated: what each type key runs on today, with licence and fidelity |
| [licence-free-live.md](licence-free-live.md) | The model, the work order and the inventory of types by reach |
| [escaping-the-gpl.md](escaping-the-gpl.md) | How to write your own unit, check it against Blender's and ship it |
| [clean-room/](clean-room/README.md) | How the clean-room units were made, with the audits |

## Contract by kind

| Kind | Contract | Template |
|---|---|---|
| Entity (modifier, driver, F-Curve) | `run(inputs, { frame })` gives its outputs (`{ mesh }` for a modifier); plain IR values in, may be async | [modifier.js](modifier.js), [simple-deform.js](simple-deform.js) |
| Geometry Nodes node | `run(inputs, context)`, per element for a function node, per geometry for a geometry node; a field node feeding a node on Blender's kernels runs there with it | [geometry-node.js](geometry-node.js) |
| Shader node | `shader(node)` gives its GLSL as one function and its parameters | [shader-node.js](shader-node.js) |
| Block | `apply(material)` or the data it names (`block:icons`); changes what it is given | |

Simulation zones and nodes with dynamic items are not evaluated.

## Where the code is

| Tier | Where |
|---|---|
| Registry and scheduler | `src/io_scene_babylon/runtime/units.js`, `scheduler.js`, `implementations.json` |
| Licence-free | `runtime/drivers/` (drivers, F-Curves), `runtime/native/` (constraints and rig), `runtime/constraints-evaluator.js` (object constraints on Babylon) |
| Blender kernels | built by `tools/blender-port/`: modifiers (`bylonder-modifiers/`), constraints (`bylonder-constraints/`), Geometry Nodes kernels, shader GLSL |
| Checks | `tests/export-parity/unit-oracle.mjs` (a unit against the shipped one), `docs/units/clean-room/` (the oracle process) |
