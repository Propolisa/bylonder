/**
 * The expression converting `e` of kind `from` to kind `to`, as Blender converts linked sockets.
 * @param {string} e @param {string} from @param {string} to @returns {string}
 */
export function convert(e: string, from: string, to: string): string;
/**
 * A GLSL literal of a socket value of a kind.
 * @param {any} value @param {string} kind
 */
export function glslValue(value: any, kind: string): string;
export const LUMINANCE: number[];
/** @typedef {{ glsl: string, kind: string, babylon?: number }} Socket */
/** @type {Record<string, Socket>} */
export const SOCKETS: Record<string, Socket>;
export function socketType(type: string): Socket | undefined;
export function kindOf(type: number): string;
export const BABYLON_TYPES: number[];
export function glslType(kind: string): string;
export function converts(from: string, to: string): boolean;
export type Socket = {
    glsl: string;
    kind: string;
    babylon?: number;
};
