// Material Preview's reference spheres (the overlays' HDRI Preview): a mirror and a gray diffuse one in the view's bottom
// right corner, lit as the scene is. EEVEE draws each into a picture of its own through the middle of the view
// (eevee_lookdev.cc LookdevModule); here each is a flat disc close to the camera with a sphere's normals, so it is round
// wherever the view shows it.
import { Color3, Matrix, Mesh, PBRMaterial, Vector3, VertexData } from '@babylonjs/core';

// U.lookdev_sphere_size and lookdev_display_vert's margin, a part of the sphere's size.
const SIZE = 150, MARGIN = 0.125;
const RINGS = 24, SEGMENTS = 48;
// How far past the near plane the discs are, over all else.
const NEAR = 1.05;

// The sphere's side toward the view (which looks along z) by rings from its middle: [x, y] at a radius of 1, z its normal's.
const POINTS = Array.from({ length: RINGS + 1 }, (_, ring) => Array.from({ length: SEGMENTS }, (_, i) => {
  const radius = Math.sin((ring / RINGS) * (Math.PI / 2)), angle = (i / SEGMENTS) * 2 * Math.PI;
  return new Vector3(radius * Math.cos(angle), radius * Math.sin(angle), -Math.sqrt(1 - radius * radius));
})).flat();
const INDICES = Array.from({ length: RINGS }, (_, ring) => Array.from({ length: SEGMENTS }, (_, i) => {
  const a = ring * SEGMENTS + i, b = ring * SEGMENTS + ((i + 1) % SEGMENTS);
  return [a, b, a + SEGMENTS, b, b + SEGMENTS, a + SEGMENTS];
})).flat(2);

export function createLookdevSpheres(scene) {
  let spheres = null;
  const make = (name, settings) => {
    const mesh = new Mesh(name, scene), data = new VertexData();
    Object.assign(data, { positions: POINTS.flatMap(({ x, y }) => [x, y, 0]), normals: POINTS.flatMap((n) => n.asArray()), indices: INDICES });
    data.applyToMesh(mesh, true);
    const material = Object.assign(new PBRMaterial(name, scene), { backFaceCulling: false, ...settings });
    return Object.assign(mesh, { material, isPickable: false, applyFog: false, doNotSerialize: true, alwaysSelectAsActiveMesh: true, metadata: { editable: false } });
  };
  // The mirror's normals as the disc's place in the view makes the sphere's reflections: halfway between the camera's
  // direction there and what a sphere in the middle of the view reflects.
  const mirrorNormals = (mesh, place) => {
    const toCamera = place.scale(-1).normalize();
    mesh.updateVerticesData('normal', POINTS.flatMap((n) => {
      const reflected = new Vector3(-2 * n.z * n.x, -2 * n.z * n.y, 1 - 2 * n.z * n.z);
      return reflected.addInPlace(toCamera).normalize().asArray();
    }));
  };
  const camera = { matrix: new Matrix(), mirror: '' };
  return {
    // Before a view draws: its spheres placed for its camera, `size` its width and height in pixels, `right` and `bottom` how
    // much of it is covered there; or none (`null`).
    use(view) {
      spheres?.forEach((mesh) => mesh.setEnabled(!!view));
      if (!view) return;
      spheres ??= [make('__lookdevMirror', { metallic: 1, roughness: 0, albedoColor: Color3.White() }), make('__lookdevDiffuse', { metallic: 0, roughness: 1, albedoColor: new Color3(0.18, 0.18, 0.18), metallicF0Factor: 0 })];
      const { size: [width, height], right = 0, bottom = 0 } = view, diameter = SIZE * Math.min(1, Math.max(0.5, (width - right) / 2000)), margin = diameter * MARGIN;
      const m = view.camera.getProjectionMatrix().m, z = view.camera.minZ * NEAR, w = z * m[11] + m[15];
      view.camera.getViewMatrix().invertToRef(camera.matrix);
      spheres.forEach((mesh, i) => {
        // The disc's middle in pixels, then in the view's space through the projection.
        const px = width - right - margin - diameter / 2 - i * (diameter + 2 * margin), py = bottom + margin + diameter / 2;
        const place = new Vector3((((2 * px) / width - 1) * w - z * m[8] - m[12]) / m[0], (((2 * py) / height - 1) * w - z * m[9] - m[13]) / m[5], z);
        const radius = ((diameter / width) * w) / m[0];
        mesh.freezeWorldMatrix(Matrix.Scaling(radius, radius, radius).multiply(Matrix.Translation(place.x, place.y, place.z)).multiply(camera.matrix));
        const seen = view.camera.mode ? new Vector3(0, 0, 1) : place, key = [seen.x / seen.z, seen.y / seen.z].map((v) => v.toFixed(3)).join();
        if (i || key === camera.mirror) return;
        camera.mirror = key;
        mirrorNormals(mesh, seen);
      });
    },
    dispose() { spheres?.forEach((mesh) => mesh.dispose(false, true)); },
  };
}
