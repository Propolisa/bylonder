/**
 * @param {Declaration} decl @param {(Step | false | null | undefined)[]} steps @param {Links} links
 * @param {{ emit(key: string, code: string): void, free(prefix: string): string, sampler(arg: any): string, functions?: Record<string, string>,
 *   pointKind?: (id: string) => string | undefined, library?: Library }} options
 */
export function compileSteps(decl: Declaration, steps: (Step | false | null | undefined)[], links: Links, { emit, free, sampler, functions, pointKind, library }: {
    emit(key: string, code: string): void;
    free(prefix: string): string;
    sampler(arg: any): string;
    functions?: Record<string, string>;
    pointKind?: (id: string) => string | undefined;
    library?: Library;
}): string;
/** @param {Declaration} decl @param {Set<string>} available @param {Links} links */
export function muteLinks(decl: Declaration, available: Set<string>, links: Links): void;
/** @param {import('@babylonjs/core').Effect} effect @param {[string, string, string][]} uniforms @param {Record<string, any>} values */
export function setUniforms(effect: import("@babylonjs/core").Effect, uniforms: [string, string, string][], values: Record<string, any>): void;
export function stack(name: string, decl: Declaration, extra?: any[]): Step;
export function glslIdentifier(name: string): string;
export function socketOf(decl: Declaration, id: string): SocketDeclaration | undefined;
export function kindOfSocket(decl: Declaration, id: string): string | undefined;
export function menuValue(socket: SocketDeclaration, value: string): string;
export type SocketDeclaration = {
    identifier: string;
    type: string;
    name?: string;
    items?: string[];
    default?: any;
};
export type Declaration = {
    inputs: SocketDeclaration[];
    outputs: SocketDeclaration[];
    properties?: Record<string, any>;
};
export type Step = [string, any[], any[]];
export type Links = {
    get(id: string): string;
    set(id: string, value: string): any;
};
/**
 * A library of GLSL functions: a function's code with what it needs, as [key, GLSL], and its GLSL name.
 */
export type Library = {
    functions(name: string): [string, string][];
    name(name: string): string;
};
