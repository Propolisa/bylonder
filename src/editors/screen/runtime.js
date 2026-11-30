import { mountDock } from './dock.js';
import { RUNTIME_LAYOUT_KEY } from './model.js';
import { saveArea } from '../space_export/export-view.js';
import { treeTypes } from '../space_node/node-editor.js';
import { areaTree } from './file-screen.js';
// Split positions of the Layout screen in Blender's startup.blend, from its area vertices in pixels (1920 x 1080
// window, vertex ranges 1919 and 1033): Blender scales them with the window, so they are fractions here.
const share=(a,b)=>[100*a/(a+b),100*b/(a+b)];
const LAYOUT_SPLITS={root:share(1577,342),animation:share(956,77),inspector:share(191,842)};
// The Scripting screen: the 3D Viewport over the Python Console and Info, the Text Editor, and the Outliner over the
// Properties editor (Blender's two Outliners are one here).
const SCRIPTING_SPLITS={root:share(561,1358),left:share(395,638),console:share(466,172),rest:share(1016,342),side:share(425,608)};
const SCRIPTING_AREAS=['viewport','console','info','text','objects','properties'];
// The Shading screen: the File Browser over the Image Editor, the 3D Viewport over the Shader Editor, and the Outliner
// over the Properties editor.
const SHADING_SPLITS={root:share(292,1627),left:share(516,517),rest:share(1285,342),middle:share(516,517),side:share(191,842)};
const SHADING_AREAS=['files','image','viewport','nodes','objects','properties'];
// The UV Editing and Texture Paint screens: the Image Editor (as the UV Editor, or painting) beside the 3D Viewport, and
// the Outliner over the Properties editor. Each screen's Image Editor shows its own mode (SpaceImage.mode).
const IMAGE_SPLITS={root:LAYOUT_SPLITS.root,main:share(789,787),inspector:LAYOUT_SPLITS.inspector};
const IMAGE_AREAS=['image','viewport','objects','properties'];
export const IMAGE_MODES={shading:'VIEW',compositing:'VIEW','uv-editing':'UV','texture-paint':'PAINT'};
// The Modeling and Sculpting screens: the 3D Viewport, and the Outliner over the Properties editor as in Layout.
const MODELING_AREAS=['viewport','objects','properties'];
// The Geometry Nodes screen: the Spreadsheet beside the 3D Viewport, over the Geometry Node Editor over the Timeline,
// and the Outliner over the Properties editor.
const GEOMETRY_NODES_SPLITS={root:LAYOUT_SPLITS.root,main:share(476,557),top:share(657,920),lower:share(480,77),inspector:LAYOUT_SPLITS.inspector};
const GEOMETRY_NODES_AREAS=['spreadsheet','viewport','nodes','timeline','objects','properties'];
// The Compositing screen: the Image Editor beside the Properties editor, over the Compositor, over the Timeline (its
// header and a row, as in Geometry Nodes': an area's minimum here).
const COMPOSITING_SPLITS={root:share(477,553),top:LAYOUT_SPLITS.root,rest:GEOMETRY_NODES_SPLITS.lower};
const COMPOSITING_AREAS=['image','properties','nodes','timeline'];
// Bylonder's Game screen, for a project with game code: the 3D Viewport beside a large Export area, and the Outliner over
// the Properties editor (where Object properties > Behaviors is) as in Layout.
const GAME_SPLITS={root:LAYOUT_SPLITS.root,main:share(42,58),inspector:LAYOUT_SPLITS.inspector};
const GAME_AREAS=['viewport','export','objects','properties'];
// The 2D Animation template's screens (bl_app_templates_system/2D_Animation/startup.blend): 2D Animation's 3D Viewport
// over the Dope Sheet beside the Outliner over the Properties editor, and 2D Full Canvas's 3D Viewport over the Dope Sheet.
const ANIMATION_2D_SPLITS={root:share(1583,330),main:share(856,172),inspector:share(179,849)};
const ANIMATION_2D_AREAS=['viewport','dopesheet','objects','properties'];
const FULL_CANVAS_SPLITS={main:share(962,87)};
const FULL_CANVAS_AREAS=['viewport','dopesheet'];
const hiddenBut=(items,areas)=>items.map(x=>x.id).filter(id=>!areas.includes(id));
const areaOrder=(items,areas)=>[...areas,...hiddenBut(items,areas)];
export function mountRuntimeLayout(){
  const host=document.querySelector('main');host.classList.add('runtime-dock');
  const viewport=document.createElement('section');viewport.id='viewport-section';
  const panel=document.querySelector('#panel');
  const properties=document.createElement('section');properties.id='properties-section';properties.append(document.querySelector('#pane'));
  for(const child of [...host.children]){
    if(child===panel)continue;
    viewport.append(child);
  }
  const timeline=document.createElement('section');timeline.id='timeline-section';
  const dopesheet=document.createElement('section');dopesheet.id='dopesheet-section';
  const graph=document.createElement('section');graph.id='graph-section';
  const drivers=document.createElement('section');drivers.id='drivers-section';
  const nla=document.createElement('section');nla.id='nla-section';
  const nodes=document.createElement('section');nodes.id='nodes-section';
  const spreadsheet=document.createElement('section');spreadsheet.id='spreadsheet-section';
  const sequencer=document.createElement('section');sequencer.id='sequencer-section';
  const files=document.createElement('section');files.id='files-section';
  const [text,pythonConsole,info,image,preferences,exportArea]=['text','console','info','image','preferences','export'].map(id=>Object.assign(document.createElement('section'),{id:id+'-section'}));
  // Blender's SpaceImage is the Image Editor and the UV Editor (its editor type menu's two entries, Area.ui_type).
  const imageModes=[['Image Editor','image','VIEW'],['UV Editor','uv','UV']].map(([label,icon,mode])=>({label,icon,run:()=>image.dispatchEvent(new CustomEvent('image-mode',{detail:mode}))}));
  const variants=Object.entries(treeTypes).map(([id,t])=>({label:t.label,icon:t.icon,run:()=>nodes.dispatchEvent(new CustomEvent('node-tree',{detail:id}))}));
  const items=[{id:'viewport',blenderHeader:true,title:'3D Viewport',icon:'view3d',element:viewport,overlap:true},{id:'objects',blenderHeader:true,title:'Outliner',icon:'outliner',element:panel},{id:'properties',blenderHeader:true,title:'Properties',icon:'properties',element:properties},{id:'timeline',blenderHeader:true,title:'Timeline',icon:'time',element:timeline},{id:'dopesheet',blenderHeader:true,title:'Dope Sheet',icon:'action',element:dopesheet},{id:'graph',blenderHeader:true,title:'Graph Editor',icon:'graph',element:graph},{id:'drivers',blenderHeader:true,title:'Drivers',icon:'driver',element:drivers},{id:'nla',blenderHeader:true,title:'Nonlinear Animation',icon:'nla',element:nla},{id:'nodes',title:'Node Editor',icon:'nodetree',element:nodes,variants},{id:'spreadsheet',blenderHeader:true,title:'Spreadsheet',icon:'spreadsheet',element:spreadsheet},{id:'sequencer',title:'Video Sequencer',icon:'sequence',element:sequencer},{id:'files',title:'File Browser',icon:'filebrowser',element:files},{id:'text',blenderHeader:true,title:'Text Editor',icon:'text',element:text},{id:'image',blenderHeader:true,title:'Image Editor',icon:'image',element:image,variants:imageModes},{id:'console',blenderHeader:true,title:'Python Console',icon:'console',element:pythonConsole},{id:'info',blenderHeader:true,title:'Info',icon:'info',element:info},{id:'preferences',blenderHeader:true,title:'Preferences',icon:'preferences',element:preferences},{id:'export',type:'export',title:'Export',icon:'BYLONDER',element:exportArea}];
  const scripting={
    tree:{id:'root',children:[{id:'left',children:[0,{id:'console',children:[1,2]}]},{id:'rest',children:[3,{id:'side',children:[4,5]}]}]},
    defaults:()=>({order:areaOrder(items,SCRIPTING_AREAS),hidden:hiddenBut(items,SCRIPTING_AREAS),sizes:structuredClone(SCRIPTING_SPLITS),horizontal:{root:false,left:true,console:true,rest:false,side:true}}),
    headerless:['info'],
  };
  const shading={
    tree:{id:'root',children:[{id:'left',children:[0,1]},{id:'rest',children:[{id:'middle',children:[2,3]},{id:'side',children:[4,5]}]}]},
    defaults:()=>({order:areaOrder(items,SHADING_AREAS),hidden:hiddenBut(items,SHADING_AREAS),sizes:structuredClone(SHADING_SPLITS),horizontal:{root:false,left:true,rest:false,middle:true,side:true}}),
  };
  const imageScreen={
    tree:{id:'root',children:[{id:'main',children:[0,1]},{id:'inspector',children:[2,3]}]},
    defaults:()=>({order:areaOrder(items,IMAGE_AREAS),hidden:hiddenBut(items,IMAGE_AREAS),sizes:structuredClone(IMAGE_SPLITS),horizontal:{root:false,main:false,inspector:true}}),
  };
  const modeling={
    tree:{id:'root',children:[0,{id:'inspector',children:[1,2]}]},
    defaults:()=>({order:areaOrder(items,MODELING_AREAS),hidden:hiddenBut(items,MODELING_AREAS),sizes:{root:LAYOUT_SPLITS.root,inspector:LAYOUT_SPLITS.inspector},horizontal:{root:false,inspector:true}}),
  };
  const geometryNodes={
    tree:{id:'root',children:[{id:'main',children:[{id:'top',children:[0,1]},{id:'lower',children:[2,3]}]},{id:'inspector',children:[4,5]}]},
    defaults:()=>({order:areaOrder(items,GEOMETRY_NODES_AREAS),hidden:hiddenBut(items,GEOMETRY_NODES_AREAS),sizes:structuredClone(GEOMETRY_NODES_SPLITS),horizontal:{root:false,main:true,top:false,lower:true,inspector:true}}),
  };
  const compositing={
    tree:{id:'root',children:[{id:'top',children:[0,1]},{id:'rest',children:[2,3]}]},
    defaults:()=>({order:areaOrder(items,COMPOSITING_AREAS),hidden:hiddenBut(items,COMPOSITING_AREAS),sizes:structuredClone(COMPOSITING_SPLITS),horizontal:{root:true,top:false,rest:true}}),
  };
  const animation2d={
    tree:{id:'root',children:[{id:'main',children:[0,1]},{id:'inspector',children:[2,3]}]},
    defaults:()=>({order:areaOrder(items,ANIMATION_2D_AREAS),hidden:hiddenBut(items,ANIMATION_2D_AREAS),sizes:structuredClone(ANIMATION_2D_SPLITS),horizontal:{root:false,main:true,inspector:true}}),
  };
  const fullCanvas={
    tree:{id:'main',children:[0,1]},
    defaults:()=>({order:areaOrder(items,FULL_CANVAS_AREAS),hidden:hiddenBut(items,FULL_CANVAS_AREAS),sizes:structuredClone(FULL_CANVAS_SPLITS),horizontal:{main:true}}),
  };
  const gameScreen={
    tree:{id:'root',children:[{id:'main',children:[0,1]},{id:'inspector',children:[2,3]}]},
    defaults:()=>({order:areaOrder(items,GAME_AREAS),hidden:hiddenBut(items,GAME_AREAS),sizes:structuredClone(GAME_SPLITS),horizontal:{root:false,main:false,inspector:true}}),
  };
  migrateExportAreas(RUNTIME_LAYOUT_KEY);
  const dock = mountDock({host,items,storageKey:RUNTIME_LAYOUT_KEY,tree:{id:'root',children:[{id:'animation',children:[0,3]},{id:'inspector',children:[1,2]}]},defaults:()=>({order:items.map(x=>x.id),hidden:['dopesheet','graph','drivers','nla','nodes','spreadsheet','sequencer','files','text','image','console','info','preferences','export'],sizes:structuredClone(LAYOUT_SPLITS),horizontal:{animation:true,root:false,inspector:true}}),screens:{scripting,shading,modeling,'geometry-nodes':geometryNodes,compositing,'uv-editing':imageScreen,'texture-paint':imageScreen,'2d-animation':animation2d,'2d-full-canvas':fullCanvas,game:gameScreen}});
  const setScreen=dock.setScreen;
  dock.setScreen=(name,areas)=>setScreen(name,areas?.length?fileScreen(name,areas,items):undefined);
  return dock;
}

// Area.ui_type as Bylonder's editor: its own, else the nearest (the Movie Clip Editor's is the Image Editor).
const EDITORS={VIEW_3D:'viewport',IMAGE_EDITOR:'image',UV:'image',CLIP_EDITOR:'image',SEQUENCE_EDITOR:'sequencer',DOPESHEET:'dopesheet',TIMELINE:'timeline',FCURVES:'graph',DRIVERS:'drivers',NLA_EDITOR:'nla',
  TEXT_EDITOR:'text',CONSOLE:'console',INFO:'info',OUTLINER:'objects',PROPERTIES:'properties',FILES:'files',ASSETS:'files',SPREADSHEET:'spreadsheet',PREFERENCES:'preferences'};
export const editorOf=uiType=>EDITORS[uiType]??(uiType.endsWith('NodeTree')?'nodes':'properties');
// A .blend's screen (file-screen.js): each area the editor of its type, a second one of a type an area of its own.
export function fileScreen(name,areas,items){
  const {tree,sizes,horizontal}=areaTree(areas),used=new Set(),extras=[];
  const order=areas.map(({ui_type},slot)=>{
    const type=editorOf(ui_type);
    if(!used.has(type)){used.add(type);return type;}
    const id=`area:${name}:${slot}`;extras.push([id,type]);return id;
  });
  const headerless=order.filter((_,slot)=>areas[slot].regions?.HEADER===false);
  return {tree,extras,headerless,defaults:()=>({order:[...order,...hiddenBut(items,order)],hidden:hiddenBut(items,order),sizes:structuredClone(sizes),horizontal:{...horizontal}})};
}

// A layout saved before the Export editor: its Package View area becomes the Export area in Package mode, its Game area
// an Export area of its own in Game mode, wherever each was in each screen.
const GAME_AREA = 'area:export-game';
function migrateExportAreas(key) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch { return; }
  const layouts = Object.values(saved ?? {}).filter((layout) => Array.isArray(layout?.order));
  if (!layouts.some((layout) => layout.order.includes('package') || layout.order.includes('game'))) return;
  const renamed = (id) => (id === 'package' ? 'export' : id === 'game' ? GAME_AREA : id);
  for (const layout of layouts) {
    layout.order = layout.order.map(renamed);
    if (Array.isArray(layout.hidden)) layout.hidden = layout.hidden.map(renamed);
    if (typeof layout.focus === 'string') layout.focus = renamed(layout.focus);
  }
  saved.extras = [...(Array.isArray(saved.extras) ? saved.extras : []).filter((extra) => extra?.id !== GAME_AREA), { id: GAME_AREA, type: 'export' }];
  saveArea('export', { mode: 'PACKAGE' });
  saveArea(GAME_AREA, { mode: 'GAME' });
  try { localStorage.setItem(key, JSON.stringify(saved)); } catch { /* private window */ }
}
