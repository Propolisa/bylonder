/** Bylonder's counts in Blender Only, where the additions that stay are named by why. */
export const plainCounts = ({ blenderOnly: { overrides, additions } }) => `${overrides.length} overrides, 0 additions${additions.length ? ` but ${[...new Set(additions.map(({ stays }) => stays))].join(', ')}` : ''}`;
/** The share of a node's places where Blender's own code works. */
export const percent = ({ counts, total }) => (total ? Math.round(((counts.ran + counts.available) / total) * 100) + "%" : "n/a");

// Editor icons as Blender shows them in the editor type menu.
export const AREA_ICONS = {
  TOPBAR: "topbar", VIEW_3D: "view3d", OUTLINER: "outliner", PROPERTIES: "properties", TIMELINE: "time", DOPESHEET: "action",
  FCURVES: "graph", DRIVERS: "driver", NLA_EDITOR: "nla", ShaderNodeTree: "node_material", CompositorNodeTree: "node_compositing",
  GeometryNodeTree: "geometry_nodes", SEQUENCE_EDITOR: "sequence", IMAGE_EDITOR: "image", UV: "uv", TEXT_EDITOR: "text",
  CONSOLE: "console", INFO: "info", SPREADSHEET: "spreadsheet", ASSETS: "asset_manager", FILES: "filebrowser", CLIP_EDITOR: "tracker",
  PREFERENCES: "preferences",
};
export const KIND_ICONS = { mode: "object_datamode", menu: "collapsemenu", panel: "menu_panel", keymap: "keyingset", group: "file_folder" };
export const KIND_LABELS = { menu: "Menu", panel: "Panel", op: "Operator", key: "Key binding", keymap: "Keymap", group: "Group", mode: "Mode", area: "Editor" };
