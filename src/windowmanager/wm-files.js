// The scene as a .blend file, which Blender's own writer writes from Main (blenkernel/main-sync.js), downloaded as
// `name` (the open file's), else the scene's name.
export function saveBlend(world, name = world.sceneSettings.state.name || 'untitled') {
  const file = name.replace(/[\\/:*?"<>|]/g, '_');
  const bytes = world.mainSync.writeBlend(`/${file}.blend`);
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes], { type: 'application/x-blender' })), download: `${file}.blend` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return bytes.length;
}
