import * as THREE from "three";

interface CartMaterials {
  timber: THREE.Material;
  iron: THREE.Material;
  bronze: THREE.Material;
}

export function makeSiegeCart(
  materials: CartMaterials,
  box = new THREE.BoxGeometry(),
  wheel = new THREE.CylinderGeometry(1, 1, 1, 10),
): { cart: THREE.Group; lever: THREE.Group } {
  const cart = new THREE.Group();
  const lever = new THREE.Group();
  const { timber, iron, bronze } = materials;
  function part(parent: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material,
    x: number, y: number, z: number, w: number, h: number, d: number): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    return mesh;
  }
  part(cart, box, timber, 0, 0.33, 0, 0.85, 0.22, 1.32);
  for (const side of [-1, 1]) {
    for (const z of [-0.43, 0.43]) {
      part(cart, wheel, iron, side * 0.45, 0.27, z, 0.26, 0.14, 0.26).rotation.z = Math.PI / 2;
      part(cart, wheel, bronze, side * 0.54, 0.27, z, 0.11, 0.08, 0.11).rotation.z = Math.PI / 2;
    }
    part(cart, box, timber, side * 0.31, 0.67, 0, 0.14, 0.64, 0.2);
  }
  lever.position.set(0, 0.94, 0);
  lever.rotation.x = -0.65;
  cart.add(lever);
  part(lever, box, timber, 0, 0, 0.15, 0.16, 0.14, 1.35);
  part(lever, wheel, bronze, 0, 0.06, 0.75, 0.22, 0.14, 0.23);
  return { cart, lever };
}
