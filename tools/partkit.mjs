// 部件资产层：从 Bedrock 模型切出子树 → 裁 UV 补丁 → 写部件包 → 建索引。
// UV / PNG 语义一律复用工作台的 lib_build / lib_png，避免两套实现漂移。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);

export function loadConfig(rootDir) {
  const dir = path.join(rootDir, 'config');
  const user = path.join(dir, 'paths.json');
  const example = path.join(dir, 'paths.example.json');
  const file = fs.existsSync(user) ? user : example;
  if (!fs.existsSync(file)) {
    throw new Error('缺少 config/paths.json：先复制 config/paths.example.json 再把本机路径填进去');
  }
  if (file === example) {
    console.warn('[partkit] 没找到 config/paths.json，暂用 paths.example.json 的占位路径（复制一份并改成你的路径即可）。');
  }
  const cfg = readJson(file);
  // 环境变量覆盖：便于多机 / CI 不改配置文件
  if (process.env.PARTKIT_LIBRARY) {
    const root = process.env.PARTKIT_LIBRARY;
    cfg.library = {
      root,
      parts: path.join(root, 'parts'),
      thumbs: path.join(root, 'thumbs'),
      index: path.join(root, 'index', 'parts.sqlite'),
      exports: path.join(root, 'exports'),
    };
  }
  if (process.env.PARTKIT_WORKBENCH) cfg.readOnly.workbench = process.env.PARTKIT_WORKBENCH;
  return cfg;
}

export const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const writeJson = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n');
};

let workbenchLibs = null;
export async function workbench(cfg) {
  if (workbenchLibs) return workbenchLibs;
  const base = path.join(cfg.readOnly.workbench, 'scripts');
  const at = (n) => pathToFileURL(path.join(base, n)).href;
  workbenchLibs = {
    ...(await import(at('lib_build.mjs'))),
    ...(await import(at('lib_png.mjs'))),
  };
  return workbenchLibs;
}

export function bedrockGeometry(doc) {
  const geo = (doc['minecraft:geometry'] || [])[0];
  if (!geo) throw new Error('不是 Bedrock 几何 JSON：缺 minecraft:geometry[0]');
  return geo;
}

/* 子树 = 根骨 + 全部后代；返回顺序按源 bones 数组，保证确定性 */
export function collectSubtree(geo, rootNames) {
  const byName = new Map(geo.bones.map((b) => [b.name, b]));
  const kids = new Map();
  for (const b of geo.bones) {
    if (!b.parent) continue;
    if (!kids.has(b.parent)) kids.set(b.parent, []);
    kids.get(b.parent).push(b);
  }
  const missing = rootNames.filter((n) => !byName.has(n));
  const found = rootNames.filter((n) => byName.has(n));
  const seen = new Set();
  const stack = found.slice().reverse();
  while (stack.length) {
    const bone = byName.get(stack.pop());
    if (!bone || seen.has(bone.name)) continue;
    seen.add(bone.name);
    for (const k of kids.get(bone.name) || []) stack.push(k.name);
  }
  const order = new Map(geo.bones.map((b, i) => [b.name, i]));
  const bones = geo.bones.filter((b) => seen.has(b.name)).sort((a, b) => order.get(a.name) - order.get(b.name));
  const first = found.length ? byName.get(found[0]) : null;
  const chain = [];
  let cur = first && first.parent ? byName.get(first.parent) : null;
  while (cur) {
    chain.push({ name: cur.name, pivot: cur.pivot, rotation: cur.rotation || null });
    cur = cur.parent ? byName.get(cur.parent) : null;
  }
  return {
    bones,
    missing,
    roots: found,
    chain,
    parents: found.map((n) => ({ bone: n, parent: byName.get(n).parent || null })),
    cubeCount: bones.reduce((n, b) => n + (b.cubes || []).length, 0),
  };
}

/* 子树 UV 并集矩形（整数；与引擎 blockRect 同语义） */
export async function uvPatchRect(cfg, bones) {
  const { blockRect } = await workbench(cfg);
  const mn = [Infinity, Infinity];
  const mx = [-Infinity, -Infinity];
  for (const b of bones) {
    for (const c of b.cubes || []) {
      const r = blockRect(c);
      mn[0] = Math.min(mn[0], r[0], r[2]);
      mn[1] = Math.min(mn[1], r[1], r[3]);
      mx[0] = Math.max(mx[0], r[0], r[2]);
      mx[1] = Math.max(mx[1], r[1], r[3]);
    }
  }
  if (!Number.isFinite(mn[0])) throw new Error('子树没有 cube，无法取 UV 补丁');
  return [Math.floor(mn[0]), Math.floor(mn[1]), Math.ceil(mx[0]), Math.ceil(mx[1])];
}

/* 把子树的 UV 平移到补丁空间（整数平移，逐面保留 uv_size 符号=镜像） */
export function rebaseBones(bones, [u0, v0]) {
  return bones.map((b) => {
    const out = { ...b };
    if (b.cubes) {
      out.cubes = b.cubes.map((c) => {
        const cc = { ...c };
        if (Array.isArray(c.uv)) cc.uv = [c.uv[0] - u0, c.uv[1] - v0];
        else if (c.uv && typeof c.uv === 'object') {
          cc.uv = {};
          for (const [face, d] of Object.entries(c.uv)) cc.uv[face] = { ...d, uv: [d.uv[0] - u0, d.uv[1] - v0] };
        }
        return cc;
      });
    }
    return out;
  });
}

/* 裁出补丁 PNG：源 PNG 与 UV 空间的比 = pixelScale */
export async function cropAtlas(cfg, srcPng, rect, pixelScale) {
  const { decodePNG, encodePNG } = await workbench(cfg);
  const src = decodePNG(srcPng);
  const [u0, v0, u1, v1] = rect;
  const x0 = u0 * pixelScale, y0 = v0 * pixelScale;
  const w = (u1 - u0) * pixelScale, h = (v1 - v0) * pixelScale;
  if (x0 < 0 || y0 < 0 || x0 + w > src.width || y0 + h > src.height) {
    throw new Error(`补丁超出源贴图: rect=${rect} scale=${pixelScale} png=${src.width}x${src.height}`);
  }
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * src.width + x0) * 4;
    src.data.copy(out, y * w * 4, from, from + w * 4);
  }
  return { png: encodePNG(w, h, out), width: w, height: h };
}

/* 按 alpha 包围盒收紧 PNG（缩略图卡片用）：无透明像素则原样返回 */
export async function tightenPngFile(cfg, file, pad = 10) {
  const { decodePNG, encodePNG } = await workbench(cfg);
  const img = decodePNG(file);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3] < 8) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (!Number.isFinite(x0)) return { cropped: false, width: img.width, height: img.height };
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(img.width - 1, x1 + pad); y1 = Math.min(img.height - 1, y1 + pad);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (w === img.width && h === img.height) return { cropped: false, width: w, height: h };
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * img.width + x0) * 4;
    img.data.copy(out, y * w * 4, from, from + w * 4);
  }
  fs.writeFileSync(file, encodePNG(w, h, out));
  return { cropped: true, width: w, height: h };
}

export function makeGeometryDoc({ id, patch, bones }) {
  return {
    format_version: '1.12.0',
    'minecraft:geometry': [
      {
        description: {
          identifier: `geometry.partkit.${id}`,
          texture_width: patch[2] - patch[0],
          texture_height: patch[3] - patch[1],
        },
        bones,
      },
    ],
  };
}

/* ------------------------------- 部件包 I/O ------------------------------- */

export function partDir(cfg, id) { return path.join(cfg.library.parts, id); }
export function readPart(cfg, id) { return readJson(path.join(partDir(cfg, id), 'part.json')); }
export function partGeometryPath(cfg, id) { return path.join(partDir(cfg, id), 'geometry.json'); }
export function partAtlasPath(cfg, id) { return path.join(partDir(cfg, id), 'atlas.png'); }

export function openIndex(cfg) {
  const { DatabaseSync } = nodeRequire('node:sqlite');
  fs.mkdirSync(path.dirname(cfg.library.index), { recursive: true });
  const db = new DatabaseSync(cfg.library.index);
  db.exec(`CREATE TABLE IF NOT EXISTS parts (
    id TEXT PRIMARY KEY, category TEXT, tags TEXT, model TEXT, attach_to TEXT,
    bones INTEGER, cubes INTEGER, issues INTEGER, redistribute INTEGER, path TEXT, created TEXT)`);
  return db;
}

export function indexPart(db, cfg, part) {
  db.prepare(`INSERT OR REPLACE INTO parts (id, category, tags, model, attach_to, bones, cubes, issues, redistribute, path, created)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    part.id, part.category, (part.tags || []).join(','), part.source.model, part.skeleton.attachTo || '',
    part.geometry.bones, part.geometry.cubes, part.quality.craftAuditIssues,
    part.source.redistribute ? 1 : 0, partDir(cfg, part.id), part.createdAt,
  );
}

export function searchParts(db, { category, tags, limit = 20 } = {}) {
  const where = [];
  const args = [];
  if (category) { where.push('category = ?'); args.push(category); }
  for (const t of [].concat(tags || [])) { where.push("(',' || tags || ',') LIKE ?"); args.push(`%,${t},%`); }
  const sql = `SELECT id, category, tags, model, attach_to, bones, cubes, issues, redistribute, path
    FROM parts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id LIMIT ${Number(limit) || 20}`;
  return db.prepare(sql).all(...args);
}
