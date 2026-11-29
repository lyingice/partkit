// 分类规则与包扫描：scan.mjs / batch.mjs / studio 共用
import fs from 'node:fs';
import path from 'node:path';
import * as PK from './partkit.mjs';

/* 类别规则：按骨名匹配；越具体越靠前 */
export const RULES = [
  { cat: 'eyes', re: /^(eyes|eyeball|eyelid|pupil)/i },
  { cat: 'hair', re: /^(hair|backhair|basehair|liuhai|bangs|mawei|bianzi|zhongmawei|sidehair|longhair)/i },
  { cat: 'dress', re: /^(qunzi|dress|skirt|FrontSkirt|MiddleSkirt|BackSkirt)/i },
  { cat: 'shoe', re: /^(rshoe|lshoe)$/i },
  { cat: 'bow', re: /^(hudiejie|bow|ribbon)/i },
];

export function findPacks(root) {
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    if (ents.some((e) => e.name === 'ysm.json')) out.push(d);
    for (const e of ents) if (e.isDirectory()) walk(path.join(d, e.name));
  };
  walk(root);
  return out.sort();
}

export function packName(root, dir) {
  return path.relative(root, dir).split(path.sep).join('/');
}

/* builtin/wine_fox/01_taisho_maid → wf01_taisho_maid；builtin/default → default */
export function packId(root, dir) {
  const rel = packName(root, dir).replace(/^builtin\//, '').replace(/^custom\//, 'custom_');
  const parts = rel.split('/');
  let base;
  if (parts[0] === 'wine_fox' && parts[1]) base = 'wf' + parts[1];
  else if (parts[0] === 'misc' && parts[1]) base = 'misc_' + parts[1];
  else base = parts.join('_');
  return base.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
}

export function readPack(packDir) {
  const ysm = JSON.parse(fs.readFileSync(path.join(packDir, 'ysm.json'), 'utf8'));
  const player = (ysm.files && ysm.files.player) || {};
  const modelRel = (player.model && player.model.main) || 'models/main.json';
  const modelPath = path.join(packDir, modelRel);
  if (!fs.existsSync(modelPath)) return null;
  const geo = PK.bedrockGeometry(PK.readJson(modelPath));
  let texRel = null;
  const t = player.texture;
  if (Array.isArray(t)) texRel = t[0];
  else if (typeof t === 'string') texRel = t;
  else if (t && t.uv) texRel = t.uv;
  if (!texRel || !fs.existsSync(path.join(packDir, texRel))) {
    const dir = path.join(packDir, 'textures');
    const png = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort()[0] : null;
    texRel = png ? `textures/${png}` : null;
  }
  return {
    ysm, geo, modelPath, texturePath: texRel ? path.join(packDir, texRel) : null,
    title: (ysm.metadata && (ysm.metadata.name || ysm.metadata.tips)) || path.basename(packDir),
  };
}

/* 每类只留 subtree 最大的一件；返回 [{cat, group, cubes, bones, parent}] */
export function bestPerCategory(geo, minCubes = 4) {
  const byName = new Map(geo.bones.map((b) => [b.name, b]));
  const depthOf = (b) => { let d = 0, cur = b; while (cur && cur.parent && byName.has(cur.parent)) { cur = byName.get(cur.parent); d++; } return d; };
  const best = new Map();
  for (const b of geo.bones) {
    const rule = RULES.find((r) => r.re.test(b.name));
    if (!rule) continue;
    const sub = PK.collectSubtree(geo, [b.name]);
    if (sub.missing.length || sub.cubeCount < minCubes) continue;
    const cand = { cat: rule.cat, group: b.name, cubes: sub.cubeCount, bones: sub.bones.length, parent: b.parent || null, depth: depthOf(b) };
    const cur = best.get(rule.cat);
    if (!cur || cand.cubes > cur.cubes || (cand.cubes === cur.cubes && cand.depth < cur.depth)) best.set(rule.cat, cand);
  }
  return [...best.values()].sort((a, b) => a.cat.localeCompare(b.cat));
}
