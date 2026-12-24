// The strips' bodies in Blender's own Sequencer, which its draw code draws with a GPU batch the module cannot record
// (sequencer_strips_batch.cc): each a box of its strip's theme color, under the names, handles and ruler it records.
import { contextStruct, inPythonContext } from '../../python/bpy_rna.js';
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { RGN_TYPE_WINDOW } from '../../windowmanager/wm-window.js';

const { exports: x, withArrays } = blenderModule;
// STRIP_OFSBOTTOM and STRIP_OFSTOP (sequencer_intern.hh): a strip's edges within its channel.
const BOTTOM = 0.05, TOP = 0.95;
const RADIUS = 4, ALL_CORNERS = 15, MUTED_ALPHA = 0.4;
const SELECTED = [1, 1, 1, 1], OUTLINE = [0, 0, 0, 0.5];
const THEME = { SOUND: 'audio_strip', CROSS: 'transition_strip', WIPE: 'transition_strip', GAMMA_CROSS: 'transition_strip' };

const bodyColor = (strip, theme) => (strip.type === 'COLOR' ? strip.color : theme[THEME[strip.type] ?? `${strip.type.toLowerCase()}_strip`] ?? theme.effect_strip);

export function withStripBodies(area, recording) {
  const bodies = area.inContext(RGN_TYPE_WINDOW, (C) => {
    const [xmin, xmax, ymin, ymax, left, right, bottom, top] = withArrays([new Float32Array(8)], ([p]) => { x.region_view2d(C, p); return Array.from(new Float32Array(x.memory.buffer, p >>> 0, 8)); });
    const px = (frame) => left + ((frame - xmin) * (right - left)) / (xmax - xmin), py = (channel) => bottom + ((channel - ymin) * (top - bottom)) / (ymax - ymin);
    return inPythonContext(C, () => {
      const { space_data: space, sequencer_scene: scene, preferences } = contextStruct(), theme = preferences.themes[0].sequence_editor;
      if (space.view_type === 'PREVIEW') return [];
      const { sequence_editor: editing } = scene ?? {}, strips = editing?.meta_stack?.at?.(-1)?.strips ?? editing?.strips ?? [];
      return [...strips].map((strip) => ({ op: 'roundbox', rect: [px(strip.left_handle), py(strip.channel + BOTTOM), px(strip.right_handle), py(strip.channel + TOP)],
        inner: [...Array.from(bodyColor(strip, theme)).slice(0, 3), strip.mute ? MUTED_ALPHA : 1], outline: strip.select ? SELECTED : OUTLINE, outlineWidth: 1, radius: RADIUS, corners: ALL_CORNERS }));
    });
  });
  const at = recording.draw.findIndex(({ op }) => op !== 'clear' && op !== 'lines');
  return { ...recording, draw: recording.draw.toSpliced(at < 0 ? recording.draw.length : at, 0, ...bodies) };
}
