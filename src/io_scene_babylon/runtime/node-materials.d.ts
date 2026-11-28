/** @param {Any} material */
export function transparentShadowChanged(material: Any): void;
/**
 * A node's interface as the library describes it, no code: the parameters a unit's piece for it takes (Param), its
 * inputs and outputs by socket, then the geometry, per mesh values and textures its steps read. `connected(id)` and
 * `linked(id)` tell which inputs and outputs the node's graph links.
 * @param {string} idname @param {Record<string, Any>} properties
 * @param {{ connected(id: string): boolean, linked(id: string): boolean, image?(): Any }} links
 * @returns {Param[]}
 */
export function nodeInterface(idname: string, properties: Record<string, Any>, { connected, linked, image }: {
    connected(id: string): boolean;
    linked(id: string): boolean;
    image?(): Any;
}): Param[];
/** @param {Any} material @param {Any} mesh */
export function askForAttributes(material: Any, mesh: Any): void;
/** @param {Any} material @param {string} name @param {(name: string) => Any} make @returns {Any} */
export function helper(material: Any, name: string, make: (name: string) => Any): Any;
/** @param {Any} material @param {string} value @param {number} type @returns {Any} */
export function attributeBlock(material: Any, value: string, type: number): Any;
/** A geometry block for `name`, as the node `reader` reads it. @param {Any} material @param {string} name @param {Any} [reader] @returns {Any} */
export function geometryBlock(material: Any, name: string, reader?: Any): Any;
/** Position times World, displaced by the Material Output's Displacement (DisplacedBlock): the world position Babylon's blocks take. @param {Any} material */
export function worldPosition(material: Any): any;
/** @param {number[]} table @param {Any} scene @returns {Any} */
export function rampTexture(table: number[], scene: Any): Any;
/**
 * A node tree (plain: { nodes: [{ idname, name, properties, values }], links: [[from node, output, to node, input]] },
 * as a read .blend's Main holds it) as a node material of the blocks for its nodes, linked as in the tree. Returns the
 * material and the node types it has no block for, which it leaves out. The surface is drawn with the tree's output;
 * given `volumeOutput`, a block class in its place, the tree's Volume is drawn with it instead (draw/volumes.js), from
 * the same tree (`material.blenderTree`).
 * @param {string} name @param {Any} scene @param {Tree} tree @param {Any} [volumeOutput]
 */
export function nodeMaterialFromTree(name: string, scene: Any, tree: Tree, volumeOutput?: Any): {
    material: BlenderNodeMaterial;
    missing: any[];
};
/**
 * A graph of the IR (docs/ir.md Graphs) as the tree nodeMaterialFromTree builds: an input (or a vector's component) set
 * by a property takes the property's value.
 * @param {{ nodes: Any[], links: Any[] }} graph @param {Record<string, Any>} [properties] @returns {Tree}
 */
export function treeFromGraph({ nodes, links }: {
    nodes: Any[];
    links: Any[];
}, properties?: Record<string, Any>): Tree;
/**
 * The material Main's tree draws, after the tree changed: a value change sets its uniform (no new shader, so a dragged
 * slider stays smooth), a change of what its code is made of (codeOf) builds it again from the tree.
 * @param {Any} material @param {Tree} tree @param {Any} [volumeOutput]
 */
export function refreshNodeMaterial(material: Any, tree: Tree, volumeOutput?: Any): any[];
/**
 * The output node a tree draws: of its Material (or World) Outputs, one for EEVEE before one for all renderers, the
 * active one among equals, else the first.
 * @param {TreeNode[]} nodes @returns {TreeNode | null}
 */
export function outputNode(nodes: TreeNode[]): TreeNode | null;
/**
 * The closure values an output block gives, lit as Babylon's PBR block lights a surface (base color, metallic,
 * roughness and normal; its lighting weighed and its emission added), and the vertex stage.
 * @param {Any} material @param {Any} nodes
 */
export function surface(material: Any, nodes: Any): void;
/**
 * A tree's links with its reroutes passed through (a reroute links what links into it).
 * @param {{ nodes: { name: string, idname: string }[], links: [string, string, string, string][] }} tree
 * @returns {[string, string, string, string][]}
 */
export function rerouted({ nodes, links }: {
    nodes: {
        name: string;
        idname: string;
    }[];
    links: [string, string, string, string][];
}): [string, string, string, string][];
/** @param {Any} material */
export function buildMaterial(material: Any): any;
export function setNodeLibrary(nodes: Partial<NodeLibrary>): void;
export class BlenderNodeMaterial extends NodeMaterial {
    /** @param {string} name @param {Any} [scene] @param {Any} [options] */
    constructor(name: string, scene?: Any, options?: Any);
    /** @type {Tree | undefined} */
    blenderTree: Tree | undefined;
    /** @type {Any} */
    blenderCopyOf: Any;
    /** @type {boolean | undefined} */
    blenderDithered: boolean | undefined;
    /** @type {boolean | undefined} */
    blenderWorld: boolean | undefined;
    /** @type {boolean | undefined} */
    blenderVolume: boolean | undefined;
    /** @param {string} name @returns {Any} */
    clone(name: string): Any;
    #private;
}
export namespace BlenderNodeMaterial {
    /** @param {Any} source @param {Any} scene @param {string} rootUrl */
    function Parse(source: Any, scene: Any, rootUrl: string): any;
}
export const NODE_MATERIAL_SETTINGS: string[];
/** @type {Record<string, string[]>} */
export const OUTPUT_VALUES: Record<string, string[]>;
export const ATTRIBUTE: "__attribute ";
/** @type {Record<string, string[]>} */
export const POINT: Record<string, string[]>;
export const attributesWanted: Observable<any>;
export function setObjectInfo(provide: typeof objectInfo): void;
export namespace RAY_TYPE {
    let CAMERA: number;
    let DIFFUSE: number;
    let GLOSSY: number;
}
export function setRayType(scene: Any, type: number): WeakMap<object, any>;
export function meshValue(id: string): [number, (mesh: Any, scene?: Any) => Any] | false | undefined;
export function setShadingNormal(material: Any, normalFor: ((reader: Any) => Any) | null): boolean | WeakMap<object, any>;
export function wire(from: Any, to: Any): void;
export function transformed(material: Any, name: string, w: number): Any;
export function isBlenderShader(block: Any): boolean;
export function blenderShader(Base: Any): {
    new (name: string, idname: string, ...args: Any[]): {
        [x: string]: any;
        idname: string;
        declaration: any;
        getClassName(): string;
        readonly _stage: Targets.Vertex | Targets.Fragment;
        /** @param {Any} state @param {Any} activeBlocks */
        build(state: Any, activeBlocks: Any): any;
        readonly availability: any;
        /** Whether a socket is the node's own, not one Bylonder links its geometry or Babylon's code through. @param {string} name */
        declared(name: string): any;
        /** @param {Any} state */
        initialize(state: Any): void;
        _world: boolean | undefined;
        /** @param {string} name */
        _geometryInput(name: string): any;
        /** @returns {Any[]} */
        _steps(): Any[];
        /** @param {Any} state */
        _links(state: Any): {
            get: (id: string) => string;
            set: (id: string, v: string) => Map<any, any>;
        };
        /** @param {Any} state */
        _compile(state: Any): {
            get: (id: string) => string;
            set: (id: string, v: string) => Map<any, any>;
        };
        /** @param {Any} state @param {Any} links */
        _writeOutputs(state: Any, links: Any): void;
        /** @param {Any} state */
        _buildBlock(state: Any): /*elided*/ any;
        isReady(): any;
        /** @param {Any} effect @param {Any} nodeMaterial @param {Any} [mesh] */
        bind(effect: Any, nodeMaterial: Any, mesh?: Any): void;
        serialize(): any;
        /** @param {Any} serialized @param {Any} scene @param {string} rootUrl */
        _deserialize(serialized: Any, scene: Any, rootUrl: string): void;
        mute: boolean | undefined;
        [BLENDER]: boolean;
    };
    [x: string]: any;
};
export function displacesMesh(material: Any): boolean;
export class DisplacedBlock extends NodeMaterialBlock {
    /** @param {string} name */
    constructor(name: string);
    get world(): import("@babylonjs/core").NodeMaterialConnectionPoint;
    get displacement(): import("@babylonjs/core").NodeMaterialConnectionPoint;
    get output(): import("@babylonjs/core").NodeMaterialConnectionPoint;
    /** @param {Any} state */
    initialize(state: Any): void;
    /** @param {Any} state */
    _buildBlock(state: Any): this;
}
declare const BlenderShaderBlock_base: {
    new (name: string, idname: string, ...args: Any[]): {
        [x: string]: any;
        idname: string;
        declaration: any;
        getClassName(): string;
        readonly _stage: Targets.Vertex | Targets.Fragment;
        /** @param {Any} state @param {Any} activeBlocks */
        build(state: Any, activeBlocks: Any): any;
        readonly availability: any;
        /** Whether a socket is the node's own, not one Bylonder links its geometry or Babylon's code through. @param {string} name */
        declared(name: string): any;
        /** @param {Any} state */
        initialize(state: Any): void;
        _world: boolean | undefined;
        /** @param {string} name */
        _geometryInput(name: string): any;
        /** @returns {Any[]} */
        _steps(): Any[];
        /** @param {Any} state */
        _links(state: Any): {
            get: (id: string) => string;
            set: (id: string, v: string) => Map<any, any>;
        };
        /** @param {Any} state */
        _compile(state: Any): {
            get: (id: string) => string;
            set: (id: string, v: string) => Map<any, any>;
        };
        /** @param {Any} state @param {Any} links */
        _writeOutputs(state: Any, links: Any): void;
        /** @param {Any} state */
        _buildBlock(state: Any): /*elided*/ any;
        isReady(): any;
        /** @param {Any} effect @param {Any} nodeMaterial @param {Any} [mesh] */
        bind(effect: Any, nodeMaterial: Any, mesh?: Any): void;
        serialize(): any;
        /** @param {Any} serialized @param {Any} scene @param {string} rootUrl */
        _deserialize(serialized: Any, scene: Any, rootUrl: string): void;
        mute: boolean | undefined;
        [BLENDER]: boolean;
    };
    [x: string]: any;
};
export class BlenderShaderBlock extends BlenderShaderBlock_base {
    /** @param {string} name @param {string} idname */
    constructor(name: string, idname: string);
}
export class BlenderUnitBlock extends NodeMaterialBlock {
    /** @param {string} name @param {Piece} piece */
    constructor(name: string, piece: Piece);
    piece: Piece;
    /** @type {Record<string, Any>} */
    values: Record<string, Any>;
    /** @type {Any[]} */
    _uniforms: Any[];
    /** @type {Any[]} */
    _meshUniforms: Any[];
    /** @type {Any[]} */
    _textures: Any[];
    /** @param {Any} state @param {Any} activeBlocks */
    build(state: Any, activeBlocks: Any): boolean;
    /** @param {Any} state */
    initialize(state: Any): void;
    /** As a tree's output: its values lit as a surface `material` draws. @param {Any} material */
    attach(material: Any): void;
    /** @param {Any} state */
    _buildBlock(state: Any): this;
    /** @param {Any} effect @param {Any} nodeMaterial @param {Any} [mesh] */
    bind(effect: Any, nodeMaterial: Any, mesh?: Any): void;
    #private;
}
export type Any = any;
export type TreeNode = {
    name: string;
    idname: string;
    properties?: Record<string, any>;
    values?: Record<string, any>;
    mute?: boolean;
};
export type Tree = {
    nodes: TreeNode[];
    links: [string, string, string, string][];
};
/**
 * What a point value ('$name') a library resolves is given: whether the material is a world's, a geometry input's
 * variable, a declared value, another link, a function emitted once, and the block's name.
 */
export type PointContext = {
    world: boolean;
    geometry(name: string): string;
    declare(prefix: string, type: string, value: string): string;
    link(id: string): string;
    emit(key: string, code: string): void;
    name: string;
};
/**
 * A library of nodes (Blender's, nodes/blender/shader-blocks.js).
 */
export type NodeLibrary = {
    /**
     * a node type's sockets and properties
     */
    declaration: (idname: string) => Any;
    /**
     * a declaration's default properties and values
     */
    defaults: (decl: Any) => Any;
    /**
     * the sockets its properties make available
     */
    availability: (decl: Any, properties: Any, values: Any) => Any;
    /**
     * a node's steps
     */
    steps: (idname: string, properties: Any, decl: Any, context: Any) => Any[] | undefined;
    /**
     * GLSL of the library's own, by name
     */
    functions: Record<string, string>;
    /**
     * GLSL functions the steps call
     */
    glsl: import("./node-code.js").Library;
    /**
     * a built fragment shader for the engine
     */
    engineGLSL: (engine: Any, code: string) => string;
    /**
     * what a function's code needs declared beside it
     */
    emitted: (state: Any, key: string) => void;
    /**
     * a value of the shaded point
     */
    point: (id: string, context: PointContext) => string;
    /**
     * per drawn mesh values of its own
     */
    meshValues: Record<string, [number, (mesh: Any, scene: Any) => Any]>;
    /**
     * the scene's depth is drawn for a material
     */
    readsSceneDepth: (scene: Any) => void;
    /**
     * the scene's depth texture
     */
    sceneDepth: (scene: Any) => Any;
    /**
     * the block class of each node type
     */
    classes: Record<string, Any>;
    /**
     * a repeat zone's blocks
     */
    zone: (input: TreeNode, output: TreeNode) => {
        zone: Any;
        write: Any;
    };
    /**
     * the blocks a curves geometry draws through
     */
    curves: {
        Geometry: Any;
        Normal: Any;
    };
    /**
     * the output block class a tree's volume is drawn with
     */
    volumeOutput: Any;
    /**
     * a function's code as the vertex stage takes it (a displacement's)
     */
    vertexCode: (code: string) => string;
};
/**
 * A parameter of a piece's function, in order: a node input by socket identifier (linked, else its value as a uniform),
 * an output by socket identifier, a value of the drawn point (`geometry`: `__position`, `__normal`, `__uv`, `__world`,
 * `__view`, `__viewProjection`, `__cameraPosition`, `__tangent`), a per-mesh value (`mesh`: `$model`, `$texspace_size`)
 * or the piece's `texture` by index. `type` is GLSL's: float, vec2, vec3, vec4, mat4, sampler2D or BlClosure.
 */
export type Param = {
    type: string;
    input?: string;
    output?: string;
    geometry?: string;
    mesh?: string;
    texture?: number;
    fallback?: string;
};
/**
 * A node's GLSL: the helper functions it calls by key, its own function's name and code, its parameters, and the
 * textures its `texture` parameters sample (an image by name, or a table of RGBA floats).
 */
export type Piece = {
    functions: Record<string, string>;
    call: string;
    code: string;
    params: Param[];
    textures?: Any[];
};
/**
 * A unit for a shader node: its piece for a node of a graph (docs/ir.md Graphs: its settings and inputs).
 */
export type ShaderUnit = {
    shader(node: {
        name: string;
        type: string;
        settings: Record<string, any>;
        inputs: Record<string, any>;
    }): Piece;
};
import { NodeMaterial } from '@babylonjs/core';
import { Observable } from '@babylonjs/core';
/** @type {(mesh: Any) => { color: number[], index: number, random: number, attribute(type: string, name: string): number[] }} */
declare let objectInfo: (mesh: Any) => {
    color: number[];
    index: number;
    random: number;
    attribute(type: string, name: string): number[];
};
import { NodeMaterialBlockTargets as Targets } from '@babylonjs/core';
declare const BLENDER: unique symbol;
import { NodeMaterialBlock } from '@babylonjs/core';
export {};
