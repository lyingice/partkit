#!/usr/bin/env node
// 源模型盘点：骨骼树 + cube 计数 + 旋转后世界 AABB（锚点取值的依据）
// 用法: node tools/inventory.mjs <model.bbmodel> [--json] [--depth=N] [--subtree=组名]
import fs from 'node:fs';

const D2R = Math.PI / 180;

const I = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a, b) => {
  const c = new Array(16);
  for (let r = 0; r < 4; r++) {
    for (let k = 0; k < 4; k++) {
      let s = 0;
      for (let j = 0; j < 4; j++) s += a[r * 4 + j] * b[j * 4 + k];
      c[r * 4 + k] = s;
    }
  }
  return c;
};
const T = (x = 0, y = 0, z = 0) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const Rx = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1]; };
const Ry = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]; };
const Rz = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };
// Bedrock/Blockbench 欧拉序 ZYX：先 X 再 Y 再 Z
const euler = ([rx = 0, ry = 0, rz = 0]) => mul(mul(Rz(rz * D2R), Ry(ry * D2R)), Rx(rx * D2R));
const around = (m, pivot, rot) =>
  mul(mul(mul(m, T(...pivot)), euler(rot || [])), T(-pivot[0], -pivot[1], -pivot[2]));
const xform = (m, [x, y, z]) => [
  m[0] * x + m[1] * y + m[2] * z + m[3],
  m[4] * x + m[5] * y + m[6] * z + m[7],
  m[8] * x + m[9] * y + m[10] * z + m[11],
];

const emptyBox = () => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
const grow = (box, v) => { for (let i = 0; i < 3; i++) { if (v[i] < box.min[i]) box.min[i] = v[i]; if (v[i] > box.max[i]) box.max[i] = v[i]; } };
const mergeBox = (a, b) => { if (!b) return a; grow(a, b.min); grow(a, b.max); return a; };
const size3 = (b) => [0, 1, 2].map((i) => b.max[i] - b.min[i]);
const fmt = (v) => v.map((n) => (Number.isFinite(n) ? n.toFixed(2) : '-')).join(', ');

const file = process.argv[2];
if (!file) {
  console.error('用法: node tools/inventory.mjs <model.bbmodel> [--json] [--depth=N] [--subtree=组名]');
  process.exit(2);
}
const args = process.argv.slice(3);
const asJson = args.includes('--json');
const maxDepth = Number((args.find((a) => a.startsWith('--depth=')) || '').split('=')[1] ?? 99);
const subtree = (args.find((a) => a.startsWith('--subtree=')) || '').split('=')[1] || null;

const src = JSON.parse(fs.readFileSync(file, 'utf8'));
const elements = src.elements || [];
const groups = src.groups || [];
const elByUuid = new Map(elements.map((e) => [e.uuid, e]));
const grpByUuid = new Map(groups.map((g) => [g.uuid, g]));

const globalBox = emptyBox();

// cube: from/to 为局部对角点，origin 为旋转 pivot，rotation 绕 pivot
function cubeBox(boneM, el) {
  const lo = [0, 1, 2].map((i) => Math.min(el.from[i], el.to[i]) - (el.inflate || 0));
  const hi = [0, 1, 2].map((i) => Math.max(el.from[i], el.to[i]) + (el.inflate || 0));
  const m = around(boneM, el.origin || [0, 0, 0], el.rotation);
  const box = emptyBox();
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) {
    const p = xform(m, [x, y, z]);
    grow(box, p);
    grow(globalBox, p);
  }
  return box;
}

const rows = [];
let cubeCount = 0;

// outliner.children 里会混入数组分片，展开但不改变层级
const flatten = (list) => (list || []).flatMap((x) => (Array.isArray(x) ? flatten(x) : [x]));

function visit(rawNodes, depth, parentM, parentPath) {
  const agg = { cubes: 0, box: null };
  for (const node of flatten(rawNodes)) {
    const id = typeof node === 'string' ? node : node.uuid;
    const g = grpByUuid.get(id);
    if (g) {
      const m = around(parentM, g.origin || [0, 0, 0], g.rotation);
      const path = parentPath.concat(g.name);
      const at = rows.length;
      const sub = visit(node.children, depth + 1, m, path);
      rows.splice(at, 0, {
        kind: 'bone', depth, name: g.name, cubes: sub.cubes, box: sub.box,
        origin: g.origin || [0, 0, 0], rotation: g.rotation || [0, 0, 0], path,
      });
      agg.cubes += sub.cubes;
      agg.box = mergeBox(agg.box || emptyBox(), sub.box);
      continue;
    }
    const el = elByUuid.get(id);
    if (!el) continue;
    if (el.type === 'mesh') { cubeCount++; continue; }
    const box = cubeBox(parentM, el);
    cubeCount++;
    rows.push({ kind: 'cube', depth, name: el.name, cubes: 1, box });
    agg.cubes += 1;
    agg.box = mergeBox(agg.box || emptyBox(), box);
  }
  return agg;
}

visit(src.outliner || [], 0, I(), []);

if (asJson) {
  console.log(JSON.stringify({
    file, total_cubes: cubeCount, bbox: globalBox,
    bones: rows.filter((r) => r.kind === 'bone').map(({ path, cubes, box, origin, rotation }) => ({ path, cubes, box, origin, rotation })),
  }, null, 2));
  process.exit(0);
}

console.log(`file   : ${file}`);
console.log(`cubes  : ${cubeCount}   textures: ${(src.textures || []).map((t) => `${t.name} ${t.uv_width}x${t.uv_height}`).join(', ') || '-'}`);
console.log(`bbox X : ${fmt([globalBox.min[0], globalBox.max[0]])}   Y: ${fmt([globalBox.min[1], globalBox.max[1]])}   Z: ${fmt([globalBox.min[2], globalBox.max[2]])}`);
console.log(`size   : ${fmt(size3(globalBox))}`);
console.log('');
for (const r of rows) {
  if (r.kind !== 'bone') continue;
  if (r.depth > maxDepth) continue;
  if (subtree && !r.path.join('/').includes(subtree)) continue;
  const finiteBox = r.box && Number.isFinite(r.box.min[1]);
  const size = finiteBox ? fmt(size3(r.box)) : '-';
  const yr = finiteBox ? `${r.box.min[1].toFixed(2)}..${r.box.max[1].toFixed(2)}` : '-';
  console.log(`${'  '.repeat(r.depth)}${r.name}  [${r.cubes}c, size ${size}, y ${yr}]`);
}
