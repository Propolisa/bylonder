/** Whether a scene's receivers offset their shadow lookups (EEVEE Parity's Shadow Offset). */
export function shadowReceiverOffset(scene: import('@babylonjs/core').Scene): boolean;
export function setShadowReceiverOffset(scene: import('@babylonjs/core').Scene, value: boolean): WeakMap<import('@babylonjs/core').Scene, boolean>;
export const RECEIVER_FUNCTIONS: string;
export const RECEIVER_NORMAL: string;
/** Node material code whose shadow includes take the offset point; the vertex stage's world normal is `normal`. */
export function receiverOffsetIncludes(code: string, stage: 'vertex' | 'fragment', normal: string, eye: string, name?: string): string;
