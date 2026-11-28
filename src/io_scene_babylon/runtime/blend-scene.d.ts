/**
 * Blender's rotation of a mode as Babylon's quaternion: Babylon's (x, y, z) is Blender's (x, z, y), its rotations
 * turning the other way.
 * @param {string} mode
 * @param {number[]} values
 */
export function babylonRotation(mode: string, values: number[]): Quaternion;
/**
 * Where an object's location, rotation and scale place its node, as Blender's matrix_world of an object without
 * constraints: the parent's, its parent inverse, then its own; for a light, its direction.
 * @param {Transform} transform
 * @param {(name: string, count: number) => number[]} vector the object's value of a property (`location`, 3)
 */
export function placement({ mode, parent_inverse, offset, direction }: Transform, vector: (name: string, count: number) => number[]): {
    position: Vector3;
    rotation: Quaternion;
    scaling: Vector3;
    direction: Vector3 | null;
};
/**
 * A bone's local matrix from its pose's location, rotation and scale, as Blender's pose of a bone without constraints:
 * its rest matrix relative to its parent's (Babylon's Bone.getRestMatrix), after the pose's own.
 * @param {Transform} transform
 * @param {(name: string, count: number) => number[]} vector the pose bone's value of a property (`location`, 3)
 * @param {Matrix} rest
 */
export function posedBone(transform: Transform, vector: (name: string, count: number) => number[], rest: Matrix): Matrix;
/**
 * A scene exported from Bylonder, loaded: `url` is its scene.js.
 * @param {import('@babylonjs/core').AbstractEngine} engine
 * @param {string | URL} url
 * @returns {Promise<BlendScene>}
 */
export function loadBlendScene(engine: import("@babylonjs/core").AbstractEngine, url: string | URL): Promise<BlendScene>;
export function readSceneIR(raw: any): import("./ir.js").IR;
/**
 * The exported scene and its controls.
 * @template {Record<string, Value>} [Controls=Record<string, Value>]
 */
export class BlendScene<Controls extends Record<string, Value> = Record<string, Value>> {
    /**
     * @param {import('@babylonjs/core').Scene} scene
     * @param {any} ir the scene's IR: a file's read with readSceneIR, or the exporter's own
     * @param {{ root?: string, world?: { set(color: number[]): void }, compositor?: import('@babylonjs/core').NodeRenderGraph,
     *   buffers?: import('./buffers.js').Buffers, entries?: import('./asset.js').Entries, dispose?: () => void,
     *   tables?: ReturnType<typeof import('./scene-tables.js').sceneTables>, reload?: (old: BlendScene<any>) => Promise<BlendScene<any>>,
     *   source?: BlendScene<any>, display?: { exposure: number, exponent: number } }} [options]
     * the package's URL, which relative image URLs resolve against, the world of one color its background controls set
     * (world.js), the compositor its pass controls set (bylonder-blocks.js), scene.bin's buffers, which its entities
     * read; loaded into a scene of the page's own, what was added there and what removes it (asset.js); the scene's tables,
     * which `patch` changes, what loads the package again in its place, the scene this one is a copy of, and its display
     * transform's settings
     */
    constructor(scene: import("@babylonjs/core").Scene, ir: any, { root, world, compositor, buffers, entries, dispose, tables, reload, source, display }?: {
        root?: string;
        world?: {
            set(color: number[]): void;
        };
        compositor?: import("@babylonjs/core").NodeRenderGraph;
        buffers?: import("./buffers.js").Buffers;
        entries?: import("./asset.js").Entries;
        dispose?: () => void;
        tables?: ReturnType<typeof import("./scene-tables.js").sceneTables>;
        reload?: (old: BlendScene<any>) => Promise<BlendScene<any>>;
        source?: BlendScene<any>;
        display?: {
            exposure: number;
            exponent: number;
        };
    });
    /** Told of each control's new value. @type {Observable<Change>} */
    onChanged: Observable<Change>;
    /** The copies made of what this scene loaded (load({ instance })), each with a controller of its own. @type {Set<BlendScene<any>>} */
    copies: Set<BlendScene<any>>;
    /** Babylon's scene: loaded into a scene of the page's own, a view of it that holds what was loaded alone. */
    scene: import("@babylonjs/core").Scene;
    /** Loaded into a scene of the page's own: what was added there, as ImportMeshAsync gives a .glb's (meshes[0] the root). */
    entries: import("./asset.js").Entries | undefined;
    /** The compositor, a NodeRenderGraph of the blocks library's passes, when the scene composites. */
    compositor: import("@babylonjs/core").NodeRenderGraph | undefined;
    /** scene.bin's arrays, which the IR's `{ buffer }` inputs name. */
    buffers: import("./buffers.js").Buffers;
    /** The scene's IR, as this runtime reads it. */
    ir: {
        schema: "bylonder-ir";
        version: 2;
        scene: {
            id: string | null;
            collection: string | null;
            view_layer: string | null;
            time: {
                frame_current: number;
                frame_start: number;
                frame_end: number;
                fps: number;
                fps_base: number;
                loop: boolean;
                sample_rates: Record<string, number>;
                clips: Record<string, {
                    action: string;
                    frame_start: number;
                    frame_end: number;
                    blend: "REPLACE" | "ADD" | "SUBTRACT" | "MULTIPLY" | "COMBINE";
                    influence: number;
                    speed: number;
                    repeat: number;
                    markers: {
                        name: string;
                        frame: number;
                    }[];
                    contacts: {
                        fps: number;
                        speed: number;
                        legs: {
                            foot: string;
                            down: [number, number][];
                        }[];
                    } | null;
                }>;
                markers: {
                    name: string;
                    frame: number;
                }[];
                sounds: {
                    name: string;
                    file: string;
                    delay: number;
                    channel: number;
                    frame_start: number;
                    frame_final_start: number;
                    frame_final_end: number;
                    frame_offset_start: number;
                    frame_offset_end: number;
                    volume: number;
                    mute: boolean;
                }[];
                played: Record<string, {
                    file: string;
                    delay: number;
                }>;
            };
            render: {
                use_eevee_parity: boolean;
                use_eevee_light_shapes: boolean;
            };
        };
        ids: Record<string, {
            type: string;
            name: string;
            path: string | null;
            data: Record<string, any> | null;
            node?: string | undefined;
            material?: string | undefined;
            evaluated?: {
                matrix_world: number[];
                geometry?: Record<string, any> | undefined;
            } | undefined;
        }>;
        collections: Record<string, {
            name: string;
            children: string[];
            objects: string[];
            color_tag: "NONE" | "COLOR_01" | "COLOR_02" | "COLOR_03" | "COLOR_04" | "COLOR_05" | "COLOR_06" | "COLOR_07" | "COLOR_08";
            custom: Record<string, any>;
            hide_viewport: boolean;
            hide_render: boolean;
            hide_select: boolean;
            view_layers: Record<string, {
                exclude: boolean;
                hide_viewport: boolean;
                holdout: boolean;
                indirect_only: boolean;
            }>;
        }>;
        references: {
            from: string;
            to: string;
            path?: string | undefined;
            relation?: string | undefined;
        }[];
        properties: Record<string, {
            id: string | null;
            type: "FLOAT" | "INT" | "BOOLEAN" | "STRING";
            default: string | number | boolean;
            soft_min?: number | undefined;
            soft_max?: number | undefined;
            subtype?: string | undefined;
            unit?: string | undefined;
            suggested?: boolean | undefined;
            name?: string | undefined;
            blender_default?: string | number | boolean | undefined;
            hard_min?: number | undefined;
            hard_max?: number | undefined;
            step?: number | undefined;
            precision?: number | undefined;
            bind?: Record<string, any> | undefined;
        }>;
        graphs: Record<string, {
            type: "SHADER" | "GEOMETRY" | "COMPOSITOR";
            nodes: {
                [x: string]: unknown;
                name: string;
                type: string;
                settings: Record<string, any>;
                inputs: Record<string, any>;
            }[];
            links: [string, string, string, string][];
            interface: Record<string, any>[];
        }>;
        meshes: Record<string, {
            key: string;
            description: {
                buffer: string;
            };
            arrays: {
                buffer: string;
            }[];
        }>;
        entities: Record<string, {
            type: string;
            id: string;
            inputs: Record<string, any>;
            outputs: Record<string, {
                property: string;
            } | {
                draw: string;
            } | null>;
            implementation?: string | undefined;
        }>;
        order: string[];
    };
    /** The scene's one clock: its frame, which the animation and what reads the frame follow. */
    playhead: {
        readonly frame: number;
        readonly playing: boolean;
        start: number;
        end: number;
        fps: number;
        offsetOf: (target: any) => number;
        claimed: (target: any) => boolean;
        frameAt: (offset: number) => number;
        refresh(): void;
        snap: boolean;
        onChanged: Observable<import("./playhead.js").PlayheadState>;
        play(): void;
        pause(): void;
        seek(frame: number): void;
        keepRealTime(effect: import("./playhead.js").Effect, on?: boolean): void;
        dispose(): void;
    };
    /**
     * The scene's sequencer sound strips by name, as a page plays them: the sound's URL, when the strip starts (seconds
     * after the scene's first frame), where in the decoded sound it starts (its start offset after the file's encoder
     * delay) and how long it plays, in seconds; its channel, volume and whether it is muted. @type {Record<string, Sound>}
     */
    sounds: Record<string, Sound>;
    /** The .blend's sounds game code plays (game.play), by name: each one's URL and its encoder delay. @type {Record<string, { url: string, offset: number }>} */
    played: Record<string, {
        url: string;
        offset: number;
    }>;
    /** Told of each marker passed: the scene's as the playhead plays past it, an action's as its clip does. */
    onMarker: Observable<import("./clips.js").MarkerEvent>;
    /**
     * The clips (docs/ir.md, Clips): an animation group per Blender action exported with Animations set to Clips or Both,
     * named by the action, each with Babylon's group.
     */
    clips(): {
        name: string;
        group: import("@babylonjs/core").AnimationGroup;
    }[];
    /**
     * Plays a clip from its start on Babylon's clock, as a .glb's animation group plays.
     * @param {string} name
     * @param {import('./clips.js').PlayOptions} [options]
     */
    play(name: string, options?: import("./clips.js").PlayOptions): import("@babylonjs/core").AnimationGroup;
    /** Stops a clip. @param {string} name */
    stop(name: string): void;
    /** Sets a clip's weight, its share where clips blend. @param {string} name @param {number} weight */
    setWeight(name: string, weight: number): void;
    /**
     * Fades from one clip to another over `seconds`; resolves when done.
     * @param {string} from
     * @param {string} to
     * @param {number} seconds
     * @param {import('./clips.js').PlayOptions} [options] how `to` plays
     */
    crossFade(from: string, to: string, seconds: number, options?: import("./clips.js").PlayOptions): Promise<void>;
    /**
     * The frames an object (by key or name) plays its animation later: its collections' time offsets added up from the
     * scene collection down. An object in several collections takes the first of them in the outliner's order, depth
     * first.
     * @param {string} object
     */
    timeOffsetOf(object: string): number;
    /** The scene's collections from its scene collection down, in the outliner's order, with their flags as set. @returns {CollectionInfo[]} */
    collections(): CollectionInfo[];
    /**
     * The objects a collection holds (by key or name), with those of its child collections unless `recursive` is false;
     * ID keys (`OB:Cube`).
     * @param {string} collection
     * @param {{ recursive?: boolean }} [options]
     */
    objectsIn(collection: string, { recursive }?: {
        recursive?: boolean;
    }): string[];
    /** The collections an object (by key or name) is linked to. @param {string} object */
    collectionsOf(object: string): string[];
    /** The Babylon node an object (by key) draws as, if any. @param {string} object */
    nodeOf(object: string): import("@babylonjs/core").Node | null;
    /**
     * Where an object's location, rotation and scale place its node now, whatever code did to the node since: the object
     * as authored, its edits included; null for one without them as controls.
     * @param {string} object its key
     */
    authored(object: string): {
        position: Vector3;
        rotation: Quaternion;
        scaling: Vector3;
        direction: Vector3 | null;
    } | null;
    /**
     * Shows or hides a collection (by key or name) in the view layer drawn, as the outliner's eye does: what it holds
     * shows only where it and the collections holding it show. With `children`, its child collections too, as Shift does.
     * @param {string} collection
     * @param {boolean} [visible]
     * @param {{ children?: boolean }} [options]
     */
    showCollection(collection: string, visible?: boolean, { children }?: {
        children?: boolean;
    }): void;
    /** Whether a collection (by key or name) shows. @param {string} collection */
    isCollectionVisible(collection: string): boolean;
    /**
     * A control's value.
     * @template {keyof Controls & string} P
     * @param {P} path
     * @returns {Controls[P]}
     */
    get<P extends keyof Controls & string>(path: P): Controls[P];
    /**
     * Sets a control and what it binds to, and runs the entities that read it (its drivers, modifiers).
     * @template {keyof Controls & string} P
     * @param {P} path
     * @param {Controls[P]} value
     */
    set<P extends keyof Controls & string>(path: P, value: Controls[P]): void;
    /**
     * Applies a patch of the package, made by exporting the same scene again after an edit, undo or redo
     * (docs/data-flow.md): the entries it changes are made and swapped in at once, and the controls keep the page's values,
     * those it has not set taking the patch's defaults. A patch from another version than the one shown, or of what a patch
     * does not reach yet (computed entities, graphs, the scene's settings), loads the package again, reported. One that
     * names what the scene would not hold is not applied, reported, and the scene stays as it was. Gives the scene that
     * shows the result: this one, or the one loaded again. A patch's IR entries are taken as they are: one that comes from
     * a file or a message is read first (ir.js readPatch).
     * @param {import('./scene-tables.js').Patch} patch
     * @returns {Promise<BlendScene<Controls>>}
     */
    patch(patch: import("./scene-tables.js").Patch): Promise<BlendScene<Controls>>;
    /** The version of the package's tables the scene shows (scene-patch.js), which a patch names as its base. */
    get version(): string | null;
    /** Resolves once what the last changes set going has run (an evaluator's first load). */
    settled(): Promise<void>;
    /** The controls, as Blender's RNA describes them. @returns {Control[]} */
    controls(): Control[];
    /** Disposes of the scene. */
    dispose(): void;
    #private;
}
export type Value = number | boolean | string;
/**
 * A sequencer sound strip as a page plays it (BlendScene.sounds).
 */
export type Sound = {
    url: string;
    start: number;
    offset: number;
    duration: number;
    channel: number;
    volume: number;
    mute: boolean;
};
/**
 * A control as Blender's RNA describes its property: its type, default and UI range, subtype and unit, and whether the
 * export suggests it to authors and UIs.
 */
export type Control = {
    path: string;
    type: "FLOAT" | "INT" | "BOOLEAN" | "STRING";
    default: Value;
    soft_min?: number | undefined;
    soft_max?: number | undefined;
    subtype?: string | undefined;
    unit?: string | undefined;
    suggested?: boolean | undefined;
    /**
     * Blender's UI name (a socket's name, a custom property's key)
     */
    name?: string | undefined;
    /**
     * the value Blender gives it new, where known
     */
    blender_default?: Value | undefined;
    hard_min?: number | undefined;
    hard_max?: number | undefined;
    /**
     * RNA's step: a hundredth of the value for a float
     */
    step?: number | undefined;
    precision?: number | undefined;
};
/**
 * How an object's location, rotation and scale place its node: Blender's rotation mode; the parent inverse matrix
 * (Babylon's axes) when not the identity; a turn (x, y, z, w) before the object's own, a camera's to look along +Z or an
 * area light's rig's to hold its rectangle in its XY plane; for a light, the local direction the rotation turns into its
 * `direction` (null for a point light, which has none).
 */
export type Transform = {
    mode: string;
    parent_inverse?: number[] | undefined;
    offset?: number[] | undefined;
    direction?: number[] | null | undefined;
};
/**
 * Where a control's value lands: a property of a node (by id) or of the scene, scaled by `factor`; the node's place
 * (`transform`); visibility (`hide`); a focal length as a field of view (`lens`: half the sensor's fitted size); or a
 * node material's InputBlock (`material` and `block`, and the `component` of a vector), a node's socket (`input`), or
 * ImageSourceBlock (`image`: the
 * value is the image's URL, relative to the package) or a material's own `property`; the scene's animation at a frame
 * (`frame`); or a compositor pass (`compositor`, the block's name): one of its
 * uniforms (`uniform`, `component`) or a float its plan uploads (`upload`, its offset in the plan's data).
 */
export type Binding = {
    node?: string | undefined;
    material?: string | undefined;
    block?: string | undefined;
    /**
     * a socket of a block of the app's shader nodes, whose value the control sets
     */
    input?: string | undefined;
    component?: number | undefined;
    image?: boolean | undefined;
    /**
     * the world's Background color or strength (world.js)
     */
    world?: boolean | undefined;
    frame?: boolean | undefined;
    compositor?: string | undefined;
    uniform?: number | undefined;
    upload?: number | undefined;
    property?: string | undefined;
    factor?: number | undefined;
    transform?: Transform | undefined;
    hide?: "viewport" | "render" | undefined;
    lens?: number | undefined;
    /**
     * a camera's fitted sensor: the path of its lens, whose value the field of view divides by
     */
    sensor?: string | undefined;
    /**
     * an orthographic camera's scale, over the view's longer side (ortho-scale.js)
     */
    orthoScale?: boolean | undefined;
    /**
     * a morph target's name in its node's MorphTargetManager, whose influence it sets
     */
    morph?: string | undefined;
    /**
     * the key in its node's `metadata.bylonderChannels` the scene's animation sets it through
     */
    channel?: string | undefined;
    /**
     * a collection's visibility flag or time offset: the key of the collection it sets
     */
    collection?: string | undefined;
    /**
     * a collection's time offset (Bylonder's own): frames its objects' animation plays later
     */
    offset?: boolean | undefined;
    /**
     * the node's properties a value sets, each by its factor
     */
    properties?: [string, number][] | undefined;
    /**
     * a spot light's cone: the paths of its size and blend
     */
    spot?: {
        size: string;
        blend: string;
    } | undefined;
    /**
     * a light's intensity: its energy times 2 to its exposure, by the factor
     */
    power?: {
        energy: string;
        exposure: string;
        factor: number;
    } | undefined;
    /**
     * the display transform's exposure or gamma, as Blender's view settings give them
     */
    display?: "exposure" | "gamma" | undefined;
    /**
     * whether its node's meshes cast the lights' shadows (Object > Visibility > Shadow)
     */
    shadow?: boolean | undefined;
};
/**
 * A collection of the scene (docs/ir.md, Collections): its key and Blender data, its place in the tree, and whether it
 * shows (neither it nor a collection holding it excluded or hidden).
 */
export type CollectionInfo = import("./ir.js").Collection & {
    key: string;
    parent: string | null;
    depth: number;
    all_objects: string[];
    visible: boolean;
};
export type Knob = Control & {
    bind?: Binding;
};
export type Change = {
    path: string;
    value: Value;
};
import { Quaternion } from '@babylonjs/core';
import { Vector3 } from '@babylonjs/core';
import { Matrix } from '@babylonjs/core';
import { Observable } from '@babylonjs/core';
