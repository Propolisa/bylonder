import { binaryFile, textFile } from "./project-model.js";
import { blendProjectSource } from "./default-project.js";

// Each example is a project folder under examples/, shipped as text, and its binary files (.blend files, sounds, pictures) as
// assets fetched when it opens.
const sources = import.meta.glob(["../../examples/**/*", "!**/*.{blend,blend1,wav,ogg,jpg,png}", "!**/downloads/**"], { query: "?raw", import: "default", eager: true });
const blends = import.meta.glob(["../../examples/**/*.{blend,wav,ogg,jpg,png}", "!**/downloads/**"], { query: "?url", import: "default", eager: true });
const json = (value) => textFile(JSON.stringify(value, null, 2));
const inExample = (id, all) => Object.entries(all).filter(([path]) => path.startsWith(`../../examples/${id}/`)).map(([path, value]) => [path.slice(`../../examples/${id}/`.length), value]);
const files = async (id) => ({
  "importmap.json": json({ imports: {} }),
  "types.json": json({ imports: {} }),
  ...Object.fromEntries(inExample(id, sources).map(([path, source]) => [path, textFile(source)])),
  ...Object.fromEntries(await Promise.all(inExample(id, blends).map(async ([path, url]) => [path, binaryFile(new Uint8Array(await (await fetch(url)).arrayBuffer()))]))),
});

// The files File > New gives in Blender, General and each application template's, saved from it
// (scripts/blender-screens.mjs): a new project's files, whose workspaces open with the .blend.
const startups = import.meta.glob("./startup/*.blend", { query: "?url", import: "default", eager: true });
export const startupFiles = async (name) => ({
  "importmap.json": json({ imports: {} }),
  "types.json": json({ imports: {} }),
  "index.js": textFile(blendProjectSource("startup.blend")),
  "startup.blend": binaryFile(new Uint8Array(await (await fetch(startups[`./startup/${name}.blend`])).arrayBuffer())),
});
// Blender's application templates (File > New) but 2D Animation, which is an example with a feature page of its own.
const templates = ["Sculpting", "Storyboarding", "VFX", "Video_Editing"].map((name) =>
  ({ id: `template-${name.toLowerCase().replace("_", "-")}`, title: name.replace("_", " "), template: true, files: () => startupFiles(name) }));

// Blender's default workspaces with their object modes (startup.blend's WorkSpace.object_mode). A workspace's third item
// is where its 3D View's overlay starts other than Blender's default (View3DOverlay settings), its fourth its areas where
// they are a file's, its fifth whether it shows the status bar.
export const GENERAL = [["Layout", "OBJECT"], ["Modeling", "EDIT"], ["Sculpting", "SCULPT"], ["UV Editing", "EDIT"], ["Texture Paint", "TEXTURE_PAINT"], ["Shading", "OBJECT"],
  ["Animation", "POSE"], ["Rendering", "OBJECT"], ["Compositing", "OBJECT"], ["Geometry Nodes", "OBJECT"], ["Scripting", "OBJECT"]];
// A character's rig drawn only where it is posed: Layout's Overlays > Bones off, Animation's on.
const NO_BONES = { show_bones: false };
const characterWorkspaces = GENERAL.map(([name, mode]) => (name === "Layout" ? [name, mode, NO_BONES] : [name, mode]));

export const examples = [
  // Newest first, as the splash lists them.
  // Opens on Bylonder's Game workspace: the 3D View beside a large Export area in Game mode.
  { id: "meditation", title: "Meditation", workspaces: characterWorkspaces },
  { id: "rock-hard-cafe", title: "Rock Hard Café", template: true, workspaces: [["Game", "OBJECT", NO_BONES], ["Layout", "OBJECT", NO_BONES], ["Modeling", "EDIT"], ["Shading", "OBJECT"], ["Animation", "POSE"], ["Scripting", "OBJECT"]] },
  { id: "project-files", title: "Project Files" },
  { id: "character-controller", title: "Snow at the Bar" },
  { id: "compositor", title: "Akari Noodle House" },
  { id: "volumes", title: "Temple Light" },
  { id: "light-probes", title: "Reading Corner" },
  { id: "bouncing-ball", title: "Bouncing Ball" },
  { id: "framed-print", title: "Framed Print" },
  { id: "tin-cans", title: "Tin Cans" },
  { id: "robot-arm", title: "Robot Arm" },
  { id: "geometry-node-editor", title: "Sunflowers" },
  { id: "sculpting", title: "Ceramic Owl" },
  { id: "desk-lamp", title: "Desk Lamp" },
  { id: "neon-sign", title: "Neon Sign" },
  { id: "blue-planet", title: "Blue Planet" },
  { id: "newtons-cradle", title: "Newton's Cradle" },
  { id: "chess", title: "Chess Endgame" },
  { id: "lotus", title: "Lotus" },
  { id: "particle-hair", title: "Grass Hill" },
  { id: "carousel", title: "Carousel" },
  { id: "mesh-modeling", title: "Rangefinder Camera" },
  { id: "drivers-and-graph-editor", title: "Steam Engine" },
  { id: "vertex-and-weight-paint", title: "Koi Pond" },
  { id: "rendering", title: "Window Light" },
  { id: "link-append", title: "Link and Append" },
  { id: "shader-gallery", title: "Shader Node Gallery" },
  { id: "python", title: "Python Scripts and Add-ons" },
  { id: "nla", title: "Nonlinear Animation" },
  { id: "video-sequencer", title: "Video Sequencer" },
  { id: "shape-keys", title: "Shape Keys" },
  { id: "geometry-nodes", title: "Geometry Nodes Planet" },
  { id: "import-export", title: "Import and Export" },
  { id: "motion-tracking", title: "Motion Tracking" },
  { id: "grease-pencil", title: "Dusk Lake" },
  { id: "texture-paint", title: "Texture Paint" },
  { id: "lava", title: "Lava Sphere" },
  { id: "rigged-character", title: "Rigged Character" },
  { id: "basic-character", title: "Basic Character", workspaces: characterWorkspaces },
  { id: "hair-dynamics", title: "Sea Anemone" },
  { id: "island", title: "Volcanic Island" },
  { id: "still-life", title: "Still Life" },
  { id: "orrery", title: "Orrery" },
  { id: "lumen", title: "Lumen" },
  { id: "coast", title: "Dusk Coast" },
  { id: "text", title: "3D Text" },
  { id: "solar", title: "Solar System" },
  { id: "shader", title: "Shader Waves" },
  { id: "materials", title: "Materials & Nodes" },
  { id: "cube", title: "Default Cube" },
  { id: "city", title: "Procedural City" },
  { id: "arrays", title: "Spiral Stair" },
  { id: "animation", title: "Keyframe Animation" },
  // An application template: its startup file and workspaces (File > New > 2D Animation).
  { id: "2d-animation", title: "2D Animation", template: true, workspaces: [["2D Animation", "PAINT_GREASE_PENCIL"], ["2D Full Canvas", "PAINT_GREASE_PENCIL", {}, undefined, false]] },
].map((example) => ({ ...example, files: () => files(example.id) })).concat(templates);
