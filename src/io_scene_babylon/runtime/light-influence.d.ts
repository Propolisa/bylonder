/**
 * Where a point, spot or area light's power falls to the light threshold under inverse-square falloff,
 * r = sqrt(factor * power / threshold), as EEVEE fades lights (or its Custom Distance): for its surface lighting (its
 * diffuse and specular factors), for volumes (its volume factor) and at most.
 * @param {LightRecord} record
 */
export function influenceRadius(record: LightRecord): {
    surface: number;
    volume: number;
    max: number;
};
/**
 * A Blender Light's settings in RNA's terms, as far as its Babylon light reads them.
 */
export type LightRecord = {
    type: string;
    color: number[];
    energy: number;
    exposure?: number;
    diffuse_factor?: number;
    specular_factor?: number;
    volume_factor?: number;
    use_custom_distance?: boolean;
    cutoff_distance?: number;
    use_shadow?: boolean;
    angle?: number;
    shadow_soft_size?: number;
    spot_size?: number;
    spot_blend?: number;
    shape?: string;
    size?: number;
    size_y?: number;
    use_temperature?: boolean;
    temperature?: number;
};
