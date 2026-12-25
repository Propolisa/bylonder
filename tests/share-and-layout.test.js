import assert from 'node:assert/strict';
import { gzipSync } from 'fflate';
import { encodeProject, decodeProject } from '../src/workspace/share-codec.js';
import { validateLayout, swapSections, focusedSection } from '../src/editors/screen/model.js';
import { mapArea, removeArea, validAreaTree } from '../src/editors/screen/area-tree.js';
import { areaTree, dockScreen, fileScreenName } from '../src/editors/screen/file-screen.js';
import screens from '../src/editors/screen/screens.json' with { type: 'json' };
const project={name:'Unicode é 水',files:{'index.js':{kind:'text',content:'export const createScene = () => {};'},'asset.bin':{kind:'binary',content:'AAEC/w=='}},folders:[],settings:{remember:false},overrides:{transforms:[{id:'a',p:[1,2,3]}],stores:{light:{intensity:0.4}}}};
const before=JSON.stringify(project),included=decodeProject(encodeProject(project)),excluded=decodeProject(encodeProject(project,{includeOverrides:false}));
assert.deepEqual(included.files,project.files);assert.deepEqual(included.overrides,project.overrides);assert.deepEqual(excluded.overrides,{});assert(!excluded.settings.remember);assert.equal(JSON.stringify(project),before);
assert.throws(()=>decodeProject('#project=v1.!'));
const bomb=gzipSync(new Uint8Array(9*1024*1024));assert.throws(()=>decodeProject('#project=v1.'+Buffer.from(bomb).toString('base64url')),/size limit/);
const defaults={order:['code','scene'],hidden:[],sizes:{root:[40,60]},horizontal:{root:false}};
assert.deepEqual(validateLayout({order:['scene','scene']},defaults,defaults.order),defaults);
const state=validateLayout(defaults,defaults,defaults.order);swapSections(state,0,'scene');assert.deepEqual(state.order,['scene','code']);
assert.equal(focusedSection({order:['files','code','scene','output'],hidden:['files','code','output']},null),'scene');
for(const id of ['files','code','scene','output']) assert.equal(focusedSection({order:['files','code','scene','output'],hidden:['files','code','output']},id),id);
assert.equal(focusedSection(defaults,null),null);
// A dock area split and closed again.
const split=mapArea({id:'root',children:[0,1]},1,()=>({id:'extra',children:[1,2]}));assert(validAreaTree(split,3));assert.deepEqual(removeArea(split,2),{id:'root',children:[0,1]});
console.log('Share snapshot round-trip and limits, layout validation passed');
// A .blend's screen as the dock's area tree: startup.blend's Layout by its area vertices.
const share=(a,b)=>[100*a/(a+b),100*b/(a+b)];
const layout=[[0,77,1577,1033],[1577,842,1919,1033],[1577,0,1919,842],[0,0,1577,77]].map(rect=>({rect}));
assert.deepEqual(areaTree(layout),{tree:{id:'file:0',children:[{id:'file:1',children:[0,3]},{id:'file:2',children:[1,2]}]},sizes:{'file:0':share(1577,342),'file:1':share(956,77),'file:2':share(191,842)},horizontal:{'file:0':false,'file:1':true,'file:2':true}});
assert.notEqual(fileScreenName('Layout',layout),fileScreenName('Layout',layout.slice(1)));
// The Animation workspace's screen: the larger 3D Viewport is the one every screen shares, the other an area of its own.
const {Animation}=Object.fromEntries(screens.General.map(({name,areas})=>[name,areas]));
const screen=dockScreen('animation',Animation,['VIEW_3D','INFO','OUTLINER','PROPERTIES','DOPESHEET'],(type)=>type),{order,hidden}=screen.defaults();
assert.deepEqual([order,hidden],[['PROPERTIES','OUTLINER','area:animation:2','DOPESHEET','VIEW_3D','INFO'],['INFO']]);
const camera=screen.places['area:animation:2'].space;
assert.deepEqual([screen.extras,camera['region_3d.view_perspective'],camera['overlay.show_overlays']],[[['area:animation:2','VIEW_3D']],'CAMERA',false]);
// One saved before a project kept all of a space's settings.
const older={rect:[0,0,10,10],ui_type:'VIEW_3D',regions:{HEADER:false,WINDOW:true},shading:{type:'MATERIAL'},space:{lens:35}},{places,headerless}=dockScreen('older',[older],['VIEW_3D'],(type)=>type);
assert.deepEqual([places.VIEW_3D.space,headerless],[{'regions.HEADER.shown':false,'regions.WINDOW.shown':true,'shading.type':'MATERIAL',lens:35},['VIEW_3D']]);
console.log('File screen area tree passed');
