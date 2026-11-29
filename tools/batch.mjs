#!/usr/bin/env node
/*
 * 量产：扫一整棵 YSM 模型根目录，按类别每包取一件，批量入库（共用一个 headless 引擎）。
 *   node tools/batch.mjs --root="<yes_steve_model>" [--cats=eyes,hair,dress,bow,shoe]
 *                        [--only=<包名子串>] [--limit=10] [--minCubes=4] [--dry] [--force]
 * 产出：库内部件 + exports 之外的清单 <library>/_batch/batch-<时间>.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as PK from './partkit.mjs';
import { Engine } from './engine.mjs';
import { ingestPart } from './ingest-core.mjs';
import { findPacks, packName, packId, readPack, bestPerCategory } from './categories.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const cfg = PK.loadConfig(ROOT);
const argv = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
}));

const root = path.resolve(String(argv.root || 'D:\\001\\mc_ce\\.minecraft\\versions\\1.20.1-Ysm与机械动力\\config\\yes_steve_model'));
const cats = String(argv.cats || 'dress,hair,eyes,bow,shoe').split(',').map((s) => s.trim()).filter(Boolean);
const minCubes = Number(argv.minCubes || 4);
const limit = Number(argv.limit || 0);
const dry = !!argv.dry;
const force = !!argv.force;
const only = argv.only ? String(argv.only).toLowerCase() : null;

const db = PK.openIndex(cfg);
const existing = new Set(db.prepare('SELECT id FROM parts').all().map((r) => r.id));

let packs = findPacks(root);
if (only) packs = packs.filter((p) => packName(root, p).toLowerCase().includes(only));
if (limit) packs = packs.slice(0, limit);

const plan = [];
const geoHashes = new Map();   // 几何指纹 → 首个包，用于挡掉副本包（custom/* 里常有 builtin 的拷贝）
const geoHashOf = (geo) => crypto.createHash('sha256').update(JSON.stringify(geo.bones.map((b) => ({
  n: b.name, p: b.parent || null, pv: b.pivot, r: b.rotation || null,
  c: (b.cubes || []).map((c) => ({ o: c.origin, s: c.size, u: c.uv, r: c.rotation || null })),
})))).digest('hex').slice(0, 12);

for (const dir of packs) {
  let pack;
  try { pack = readPack(dir); } catch (e) { plan.push({ pack: packName(root, dir), error: e.message }); continue; }
  if (!pack) { plan.push({ pack: packName(root, dir), error: 'no-model' }); continue; }
  if (!pack.texturePath) { plan.push({ pack: packName(root, dir), error: 'no-texture' }); continue; }
  const gh = geoHashOf(pack.geo);
  const firstPack = geoHashes.get(gh);
  if (firstPack && !force) { plan.push({ pack: packName(root, dir), dupOf: firstPack, skip: 'duplicate-geometry' }); continue; }
  geoHashes.set(gh, packName(root, dir));
  const pid = packId(root, dir);
  const cands = bestPerCategory(pack.geo, minCubes).filter((c) => cats.includes(c.cat));
  for (const c of cands) {
    const id = `${pid}_${c.cat}`;
    plan.push({ pack: packName(root, dir), pid, id, cat: c.cat, group: c.group, cubes: c.cubes, bones: c.bones, parent: c.parent, geoHash: gh,
      skip: !force && existing.has(id) ? 'exists' : null });
  }
}

const todo = plan.filter((p) => p.id && !p.skip);
console.log(JSON.stringify({ packs: packs.length, planned: plan.filter((p) => p.id).length, todo: todo.length, dry, byCat: todo.reduce((m, p) => { m[p.cat] = (m[p.cat] || 0) + 1; return m; }, {}) }, null, 2));

if (dry || !todo.length) {
  console.log(JSON.stringify({ plan }, null, 2));
  process.exit(0);
}

const stageRoot = path.join(cfg.library.root, '_stage');
fs.mkdirSync(stageRoot, { recursive: true });
const eng = new Engine({ workbench: cfg.readOnly.workbench, stage: stageRoot, library: cfg.library.root });
const results = [];
const t0 = Date.now();
try {
  await eng.start();
  for (const item of todo) {
    const packDir = packs.find((d) => packId(root, d) === item.pid);
    const pack = readPack(packDir);
    const spec = {
      dir: packDir, model: pack.title || item.pid, author: 'builtin', license: 'cc-by-nc-nd',
      json: pack.modelPath, png: pack.texturePath,
    };
    const started = Date.now();
    try {
      const { part } = await ingestPart({
        cfg, engine: eng, sourceSpec: spec, groups: [item.group], id: item.id,
        category: item.cat, tags: [item.pid, item.cat], attachTo: item.parent || '', jobId: `batch-${item.id}`,
      });
      results.push({ id: item.id, pack: item.pack, cat: item.cat, group: item.group, cubes: part.geometry.cubes,
        issues: part.quality.craftAuditIssues, ok: true, ms: Date.now() - started });
      console.log(`OK   ${item.id.padEnd(34)} ${item.cat.padEnd(6)} ${String(part.geometry.cubes).padStart(4)}c  ${part.quality.craftAuditIssues}违规  ${Date.now() - started}ms`);
    } catch (e) {
      results.push({ id: item.id, pack: item.pack, cat: item.cat, group: item.group, ok: false, error: e.message, ms: Date.now() - started });
      console.log(`FAIL ${item.id.padEnd(34)} ${e.message.slice(0, 90)}`);
    }
  }
} finally {
  await eng.close();
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(cfg.library.root, '_batch', `batch-${stamp}.json`);
fs.mkdirSync(path.dirname(out), { recursive: true });
const summary = {
  root, at: new Date().toISOString(), elapsedMs: Date.now() - t0,
  planned: plan.filter((p) => p.id).length, ingest: results.length,
  ok: results.filter((r) => r.ok).length, fail: results.filter((r) => !r.ok).length,
  issuesNonZero: results.filter((r) => r.ok && r.issues > 0).length,
  byCat: results.reduce((m, r) => { m[r.cat] = (m[r.cat] || 0) + (r.ok ? 1 : 0); return m; }, {}),
};
fs.writeFileSync(out, JSON.stringify({ summary, results, plan }, null, 2));
console.log(JSON.stringify({ ...summary, manifest: out }, null, 2));
