import { DataTexture, MeshToonMaterial, NearestFilter, RedFormat, type MeshToonMaterialParameters } from "three";

/** Four diffuse tones shared by all lit surfaces in one scene. */
export function createToonGradient(): DataTexture {
  const tones = new Uint8Array([24, 24, 24, 24, 90, 90, 175, 255]);
  const texture = new DataTexture(tones, tones.length, 1, RedFormat);
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Darken grazing angles in the diffuse pass so small silhouettes read without extra draws. */
export function toonMaterial(parameters: MeshToonMaterialParameters): MeshToonMaterial {
  const material = new MeshToonMaterial(parameters);
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      float facing = abs(dot(normal, geometryViewDir));
      float feather = clamp(fwidth(facing), 0.015, 0.08);
      float ink = 1.0 - smoothstep(0.19 - feather, 0.19 + feather, facing);
      outgoingLight *= mix(vec3(1.0), vec3(0.38, 0.32, 0.36), ink);
      #include <opaque_fragment>
    `);
  };
  return material;
}
