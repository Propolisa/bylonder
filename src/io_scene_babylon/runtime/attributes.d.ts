/** @param {string} name */
export function attributeKind(name: string): string;
/** @typedef {{ name: string, tangent?: boolean, kind?: string }} AttributeRequest */
/** @param {any} material @returns {AttributeRequest[]} */
export function requestedAttributes(material: any): AttributeRequest[];
/** @param {any} babylonMesh */
export function meshAttributes(babylonMesh: any): {
    names: string[];
    tangents: boolean;
};
export const TANGENT_KIND: "bl_tangent";
export type AttributeRequest = {
    name: string;
    tangent?: boolean;
    kind?: string;
};
