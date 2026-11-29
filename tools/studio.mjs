#!/usr/bin/env node
/*
 * partkit Studio：本地页面，让人类实时看 AI 怎么入库。
 *   node tools/studio.mjs  → http://127.0.0.1:8791/
 * 页面：左骨骼树（点一下在引擎里隔离该子树）· 中 ModelLab 视口 · 右逐步入库日志 + 补丁/缩略图/质检
 * 事件流：POST /api/ingest 起任务 → GET /api/jobs/:id/stream (SSE)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as PK from './partkit.mjs';
import { ingestPart, SOURCE_SPECS } from './ingest-core.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const cfg = PK.loadConfig(ROOT);
const PORT = Number(process.env.STUDIO_PORT || 8791);
const appDir = path.join(ROOT, 'app');
const stage = path.join(cfg.library.root, '_stage');
fs.mkdirSync(stage, { recursive: true });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};

const db = PK.openIndex(cfg);
const sources = SOURCE_SPECS(cfg);
let sourceCache = null;

function loadSource(name = 'dafeiyu') {
  if (sourceCache && sourceCache.name === name) return sourceCache;
  const spec = sources[name];
  if (!spec) throw new Error(`未知源: ${name}`);
  const doc = PK.readJson(spec.json);
  const geo = PK.bedrockGeometry(doc);
  const byName = new Map(geo.bones.map((b) => [b.name, b]));
  const kids = new Map();
  for (const b of geo.bones) {
    if (!b.parent || !byName.has(b.parent)) continue;
    if (!kids.has(b.parent)) kids.set(b.parent, []);
    kids.get(b.parent).push(b.name);
  }
  const cubesOf = (n) => (byName.get(n).cubes || []).length;
  const rows = [];
  const walk = (name, depth) => {
    const b = byName.get(name);
    const row = { name, depth, cubes: (b.cubes || []).length, total: 0, parent: b.parent || null };
    rows.push(row);
    let total = row.cubes;
    for (const k of kids.get(name) || []) total += walk(k, depth + 1);
    row.total = total;
    return total;
  };
  const roots = geo.bones.filter((b) => !b.parent || !byName.has(b.parent)).map((b) => b.name);
  for (const r of roots) walk(r, 0);
  sourceCache = { name, spec, geo, rows, totalCubes: geo.bones.reduce((n, b) => n + (b.cubes || []).length, 0) };
  return sourceCache;
}

/* --------------------------------- jobs --------------------------------- */
const jobs = new Map();

function startIngest(body) {
  const jobId = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const job = { id: jobId, events: [], listeners: new Set(), done: false, error: null };
  jobs.set(jobId, job);
  const push = (e) => {
    const ev = { ...e, t: Date.now() };
    job.events.push(ev);
    for (const res of job.listeners) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  };
  push({ type: 'start', jobId, params: body });
  (async () => {
    try {
      const { part, report } = await ingestPart({
        cfg, source: body.source || 'dafeiyu', groups: body.groups || [], id: body.id,
        category: body.category || 'accessory', tags: body.tags || [], attachTo: body.attachTo || '',
        dry: !!body.dry, jobId, onEvent: push,
      });
      job.result = { part, report };
      job.done = true;
      push({ type: 'finished', ok: true });
    } catch (e) {
      job.error = e.message;
      job.done = true;
      push({ type: 'error', message: e.message });
    } finally {
      for (const res of job.listeners) { res.write('event: done\ndata: {}\n\n'); res.end(); }
      job.listeners.clear();
    }
  })();
  return jobId;
}

/* -------------------------------- routing -------------------------------- */
function sendFile(res, file) {
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end('not found');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(file));
}
function json(res, data, code = 200) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
function body(req) {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (d) => { s += d; });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { resolve({}); } });
  });
}

function runNode(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => { child.kill(); reject(new Error(`timeout ${timeoutMs}ms: ${args.join(' ')}`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) return resolve(out);
      const e = new Error(`exit ${code}: ${args[0]}\n${err.slice(-500)}`);
      e.stdout = out; e.stderr = err;
      reject(e);
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);
  try {
    if (p === '/' || p === '/studio.html') return sendFile(res, path.join(appDir, 'studio.html'));
    if (p === '/library.html') return sendFile(res, path.join(appDir, 'library.html'));
    if (p === '/skin-ore.css') return sendFile(res, path.join(appDir, 'skin-ore.css'));
    if (p === '/engine-skin.css') return sendFile(res, path.join(appDir, 'engine-skin.css'));
    if (p.startsWith('/lab/')) {
      // 引擎产物优先用工作区内的 vendor 副本；没有才回落到 C: 工作台（只读）
      const rel = p.slice(5);
      const local = path.join(ROOT, 'vendor', rel);
      return sendFile(res, fs.existsSync(local) ? local : path.join(cfg.readOnly.workbench, rel));
    }
    if (p.startsWith('/lib/')) return sendFile(res, path.join(cfg.library.root, p.slice(5)));
    if (p.startsWith('/stage/')) return sendFile(res, path.join(stage, p.slice(7)));
    if (p === '/source/model.json') return sendFile(res, sources.dafeiyu.json);
    if (p === '/source/texture.png') return sendFile(res, sources.dafeiyu.png);

    if (p === '/api/state') {
      return json(res, {
        sources: Object.keys(sources).map((k) => ({ key: k, model: sources[k].model, license: sources[k].license })),
        parts: db.prepare('SELECT id, category, cubes, issues, attach_to FROM parts ORDER BY id').all(),
        sourceCubes: loadSource().totalCubes,
      });
    }
    if (p === '/api/bones') {
      const s = loadSource(url.searchParams.get('source') || 'dafeiyu');
      return json(res, { bones: s.rows, totalCubes: s.totalCubes });
    }
    if (p === '/api/subtree') {
      const s = loadSource(url.searchParams.get('source') || 'dafeiyu');
      const groups = String(url.searchParams.get('group') || '').split(',').filter(Boolean);
      const sub = PK.collectSubtree(s.geo, groups);
      return json(res, {
        bones: sub.bones.map((b) => b.name), roots: sub.roots, missing: sub.missing,
        cubes: sub.cubeCount, chain: sub.chain.map((c) => c.name),
      });
    }
    if (p === '/api/parts') {
      return json(res, db.prepare('SELECT id, category, cubes, issues, attach_to FROM parts ORDER BY id').all());
    }
    if (p === '/api/library') {
      const rows = db.prepare('SELECT id, category, tags, model, attach_to, bones, cubes, issues, redistribute, created FROM parts ORDER BY id').all();
      const parts = rows.map((r) => {
        let meta = {};
        try { meta = PK.readPart(cfg, r.id); } catch (e) { /* 包损坏时降级 */ }
        return {
          ...r,
          attachTo: r.attach_to,
          thumbs: { iso: `/lib/parts/${r.id}/thumbs/iso.png`, front: `/lib/parts/${r.id}/thumbs/front.png`, side: `/lib/parts/${r.id}/thumbs/side.png`, back: `/lib/parts/${r.id}/thumbs/back.png` },
          license: (meta.source || {}).license || null,
          author: (meta.source || {}).author || null,
          uvSpace: (meta.uv || {}).uvSpace || null,
          anchors: (meta.skeleton || {}).anchors || null,
          quality: meta.quality || null,
        };
      });
      const catCount = {};
      const tagCount = {};
      for (const r of rows) {
        catCount[r.category] = (catCount[r.category] || 0) + 1;
        for (const t of String(r.tags || '').split(',').filter(Boolean)) tagCount[t] = (tagCount[t] || 0) + 1;
      }
      return json(res, {
        parts, categories: Object.entries(catCount).map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n),
        tags: Object.entries(tagCount).map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n),
        totals: {
          parts: rows.length, cubes: rows.reduce((n, r) => n + r.cubes, 0),
          issues: rows.reduce((n, r) => n + r.issues, 0),
          localOnly: rows.filter((r) => !r.redistribute).length,
        },
      });
    }
    if (p.startsWith('/api/part/') && req.method === 'DELETE') {
      const id = p.slice('/api/part/'.length);
      const dir = PK.partDir(cfg, id);
      if (!fs.existsSync(dir)) return json(res, { removed: false, reason: 'not-found' }, 404);
      fs.rmSync(dir, { recursive: true, force: true });   // 只删库内副本，源模型不动
      db.prepare('DELETE FROM parts WHERE id = ?').run(id);
      return json(res, { removed: true, id });
    }
    if (p === '/api/verify' && req.method === 'POST') {
      const b = await body(req);
      if (!b.id) return json(res, { error: 'need id' }, 400);
      try {
        const out = await runNode(['tools/verify.mjs', `--part=${b.id}`], 600000);
        return json(res, JSON.parse(out));
      } catch (e) {
        if (e.stdout) { try { return json(res, JSON.parse(e.stdout)); } catch (e2) { /* 落到下面 */ } }
        return json(res, { pass: false, error: e.message, stderr: (e.stderr || '').slice(-600) }, 500);
      }
    }
    if (p === '/api/export' && req.method === 'POST') {
      const b = await body(req);
      const ids = b.ids || [];
      if (!ids.length) return json(res, { exported: false, reason: 'no-selection' }, 400);
      const parts = ids.map((id) => PK.readPart(cfg, id));
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const out = path.join(cfg.library.exports, `batch-${stamp}`);
      fs.mkdirSync(out, { recursive: true });
      for (const part of parts) {
        const from = PK.partDir(cfg, part.id);
        const to = path.join(out, part.id);
        fs.mkdirSync(to, { recursive: true });
        for (const f of ['part.json', 'geometry.json', part.uv.atlasPatch, ...(part.thumbs || [])]) {
          const src = path.join(from, f);
          if (!fs.existsSync(src)) continue;
          fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
          fs.copyFileSync(src, path.join(to, f));
        }
      }
      const localOnly = parts.filter((x) => !x.source.redistribute);
      const attribution = [
        '# 部件库批量导出 / Attribution', '',
        `导出时间: ${new Date().toISOString()}`, '',
        ...parts.map((x) => `- \`${x.id}\` — **${x.source.model}** · ${x.source.license} · 可再分发: ${x.source.redistribute ? 'yes' : 'no'}`), '',
        localOnly.length ? '> 含 redistribute=false 的部件：**仅限本地个人包**，禁止再分发。' : '> 全部部件允许按原许可再分发（仍需署名）。',
      ].join('\n');
      fs.writeFileSync(path.join(out, 'ATTRIBUTION.md'), attribution);
      fs.writeFileSync(path.join(out, 'partkit-pack.json'), JSON.stringify({
        createdAt: new Date().toISOString(), parts: ids,
        redistributable: localOnly.length === 0,
        licenses: [...new Set(parts.map((x) => x.source.license))],
      }, null, 2));
      return json(res, { exported: true, outDir: out, parts: ids.length, redistributable: localOnly.length === 0, localOnly: localOnly.map((x) => x.id) });
    }
    if (p.startsWith('/api/part/')) {
      const id = p.slice('/api/part/'.length);
      return json(res, PK.readPart(cfg, id));
    }
    if (p === '/api/ingest' && req.method === 'POST') {
      const b = await body(req);
      return json(res, { jobId: startIngest(b) });
    }
    if (p.startsWith('/api/jobs/') && p.endsWith('/stream')) {
      const id = p.slice('/api/jobs/'.length, -'/stream'.length);
      const job = jobs.get(id);
      if (!job) return res.writeHead(404).end('no job');
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
      for (const ev of job.events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      if (job.done) { res.write('event: done\ndata: {}\n\n'); return res.end(); }
      job.listeners.add(res);
      req.on('close', () => job.listeners.delete(res));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  } catch (e) {
    json(res, { error: e.message }, 500);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[partkit studio] http://127.0.0.1:${PORT}/  sourceCubes=${loadSource().totalCubes} parts=${db.prepare('SELECT count(*) c FROM parts').get().c}`);
});
