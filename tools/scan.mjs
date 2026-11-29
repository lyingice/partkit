#!/usr/bin/env node
/*
 * 扫 YSM 包：包列表 + 候选部件组（按类别规则）+ 贴图信息。
 *   node tools/scan.mjs --root="<yes_steve_model 目录>" [--out=scan.json] [--sample=3]
 * 只读，不写库。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as PK from './partkit.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const cfg = PK.loadConfig(ROOT);
const argv = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
}));
const root = path.resolve(String(argv.root || cfg.readOnly.sources.dafeiyu_pack));
const sample = Number(argv.sample || 0);

/* 分类规则：按骨名匹配，先命中先归类；顺序有意义（越具体越靠前） */
export const RULES = [
  { cat: 'eyes', re: /^(eye|eyes|eyelid|pupil|eyebrow|lash|ysmglow)/i, groups: true },
  { cat: 'hair', re: /^(hair|backhair|basehair|liuhai|bangs|mawei|bianzi|zm|zhongmawei|righthair|lefthair|daimao)/i, groups: true },
  { cat: 'dress', re: /^(qunzi|dress|skirt|FrontSkirt|MiddleSkirt|BackSkirt)/i, groups: true },
  { cat: 'shoe', re: /^(rshoe|lshoe|rsock|lsock|rfoot|lfoot)$/i, groups: false },
  { cat: 'bow', re: /(hudiejie|bow|ribbon|ribbonbow)/i, groups: true },
];

function findPacks(dir) {
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    if (ents.some((e) => e.name === 'ysm.json')) out.push(d);
    for (const e of ents) if (e.isDirectory()) walk(path.join(d, e.name));
  };
  walk(dir);
  return out;
}

function packName(packDir) {
  const rel = path.relative(root, packDir).split(path.sep);
  return rel.join('/') || path.basename(packDir);
}

function packId(packDir) {
  return packName(packDir).replace(/^builtin\//, '').replace(/^(wine_fox|misc|default)\//, (m) => m.replace('/', '_'))
    .replace(/[\\/]/g, '_').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
}

const packs = findPacks(root).sort();
const rows = [];
for (const dir of packs) {
  const ysmPath = path.join(dir, 'ysm.json');
  let ysm = {};
  try { ysm = JSON.parse(fs.readFileSync(ysmPath, 'utf8')); } catch (e) { /* 坏包 */ }
  const modelFile = (ysm.files && ysm.files.player && ysm.files.player.model && ysm.files.player.model.main) || 'models/main.json';
  const texList = (ysm.files && ysm.files.player && ysm.files.player.texture) || [];
  const modelPath = path.join(dir, modelFile);
  if (!fs.existsSync(modelPath)) { rows.push({ pack: packName(dir), id: packId(dir), error: 'no-model' }); continue; }
  const geo = PK.bedrockGeometry(PK.readJson(modelPath));
  const byName = new Map(geo.bones.map((b) => [b.name, b]));
  const cubes = (b) => (byName.get(b)?.cubes || []).length;
  const cands = [];
  for (const b of geo.bones) {
    for (const r of RULES) {
      if (!r.re.test(b.name)) continue;
      if (r.groups && !(b.cubes || []).length && !geo.bones.some((x) => x.parent === b.name)) continue; // 空骨跳过
      const sub = PK.collectSubtree(geo, [b.name]);
      cands.push({ cat: r.cat, group: b.name, cubes: sub.cubeCount, bones: sub.bones.length, parent: b.parent || null });
      break;
    }
  }
  // 去重：同一类别里，如果某候选是另一候选的后代，只留上层
  const pruned = cands.filter((c) => !cands.some((o) => o !== c && o.cat === c.cat && PK.collectSubtree(geo, [o.group]).bones.some((x) => x.name === c.group)));
  rows.push({
    pack: packName(dir), id: packId(dir), bones: geo.bones.length,
    cubes: geo.bones.reduce((n, b) => n + (b.cubes || []).length, 0),
    texture: texList[0] || null,
    candidates: pruned.sort((a, b) => a.cat.localeCompare(b.cat) || b.cubes - a.cubes),
  });
}

const withCand = rows.filter((r) => (r.candidates || []).length);
const summary = {
  root, packs: rows.length, withCandidates: withCand.length,
  byCat: RULES.reduce((m, r) => { m[r.cat] = withCand.reduce((n, x) => n + x.candidates.filter((c) => c.cat === r.cat).length, 0); return m; }, {}),
  totalCandidates: withCand.reduce((n, x) => n + x.candidates.length, 0),
  errors: rows.filter((r) => r.error).length,
};
if (argv.out) {
  fs.mkdirSync(path.dirname(path.resolve(String(argv.out))), { recursive: true });
  fs.writeFileSync(path.resolve(String(argv.out)), JSON.stringify({ summary, packs: rows }, null, 2));
}
if (sample) {
  for (const r of withCand.slice(0, sample)) {
    console.log(`\n## ${r.pack}  (${r.bones} 骨 / ${r.cubes} cube, tex ${r.texture})`);
    console.log(r.candidates.map((c) => `  ${c.cat.padEnd(6)} ${c.group.padEnd(18)} ${c.cubes}c/${c.bones}b`).join('\n'));
  }
}
console.log('\n' + JSON.stringify(summary, null, 2));
