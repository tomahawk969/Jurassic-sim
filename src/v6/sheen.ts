// Light already includes shadows and occlusion. Avoid a glowing outline at night.
export function wrapLight(fragment: string) {
  return fragment.replace(
    '#include <opaque_fragment>',
    `
    float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
    float grazing = pow(1.0 - facing, 2.4);
    outgoingLight += grazing * (0.23 * reflectedLight.directDiffuse +
      0.12 * reflectedLight.indirectDiffuse) * vec3(1.0, 0.94, 0.81);
    #include <opaque_fragment>
  `,
  );
}
