// Merge sibling meshes that share a material into one mesh (fewer draw calls on mobile).
import * as THREE from 'three';
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';

/**
 * @param {THREE.Object3D} root
 * @param {Set<THREE.Object3D>} [tagged] meshes that must stay grouped together (e.g. first person hide list)
 * @returns {Map<THREE.Mesh, boolean>} merged mesh -> whether it came from tagged meshes
 */
export function compactHierarchy(root, tagged = new Set()) {
  const nodes = [];
  root.traverse((n) => { if (!n.isMesh) nodes.push(n); });
  const created = new Map();
  for (const node of nodes) {
    const buckets = new Map();
    for (const c of node.children) {
      if (!c.isMesh || c.children.length || c.userData.keep) continue;
      const tag = tagged.has(c);
      const key = c.material.uuid + (tag ? '|t' : '|n') + (c.castShadow ? '|c' : '');
      let b = buckets.get(key);
      if (!b) { b = { mat: c.material, tag, cast: c.castShadow, list: [] }; buckets.set(key, b); }
      b.list.push(c);
    }
    for (const b of buckets.values()) {
      if (b.list.length < 2) continue;
      const geos = b.list.map((m) => {
        m.updateMatrix();
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        g.applyMatrix4(m.matrix);
        for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
        if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        return g;
      });
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      merged.userData.own = true;
      const mesh = new THREE.Mesh(merged, b.mat);
      mesh.castShadow = b.cast;
      mesh.receiveShadow = b.list[0].receiveShadow;
      for (const m of b.list) node.remove(m);
      node.add(mesh);
      created.set(mesh, b.tag);
    }
  }
  return created;
}
