#!/usr/bin/env node
/*
 * partkit MCP server（streamable HTTP, JSON-RPC 2.0）
 *   POST http://127.0.0.1:8790/parts
 * 工具：library.search/get/preview · part.ingest/audit · fit.solve/transplant/verify · pack.export · license.check
 * 几何一律走 headless ModelLab（tools/engine.mjs），本进程只做资产层与许可守卫。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as PK from './partkit.mjs';
import { Engine } from './engine.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const cfg = PK.loadConfig(ROOT);
const STDIO = process.argv.includes('--stdio');
const PORT = Number(process.env.PARTS_PORT || cfg.mcp.port);
const HOST = process.env.PARTS_HOST || cfg.mcp.host;
const MCP_PATH = cfg.mcp.path || '/parts';
const SUPPORTED_PROTOCOL = ['2025-06-18', '2025-03-26', '2024-11-05'];

const db = PK.openIndex(cfg);
const nowIso = () => new Date().toISOString();

/* ------------------------------- 工具实现 ------------------------------- */

function listParts(limit = 50) {
  return db.prepare('SELECT id, category, tags, model, attach_to, bones, cubes, issues, redistribute FROM parts ORDER BY id LIMIT ?').all(limit);
}

function partSummary(row) {
  const part = PK.readPart(cfg, row.id);
  return {
    id: part.id, category: part.category, tags: part.tags,
    source: part.source, attachTo: part.skeleton.attachTo,
    cubes: part.geometry.cubes, issues: part.quality.craftAuditIssues,
    anchors: part.skeleton.anchors,
    thumbs: (part.thumbs || []).map((t) => path.join(PK.partDir(cfg, part.id), t)),
    redistribute: part.source.redistribute,
  };
}

const TOOLS = {
  'library.search': {
    title: '检索部件',
    description: '按类别/标签检索预制 YSM 部件，返回摘要与缩略图路径。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'bow|hair|skirt|shoe|trim|sleeve|sock|accessory' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签（全部命中）' },
        limit: { type: 'number', default: 20 },
      },
    },
    handler: async (args) => {
      const rows = PK.searchParts(db, { category: args.category, tags: args.tags, limit: args.limit || 20 });
      return { count: rows.length, parts: rows.map(partSummary), total: listParts(200).length };
    },
  },

  'library.get': {
    title: '取部件包',
    description: '按 id 取完整部件包：几何、UV 补丁、锚点、fit 建议、许可。',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    handler: async ({ id }) => {
      const part = PK.readPart(cfg, id);
      const dir = PK.partDir(cfg, id);
      return {
        ...part,
        files: {
          dir, part: path.join(dir, 'part.json'),
          geometry: path.join(dir, part.geometry.file),
          atlas: path.join(dir, part.uv.atlasPatch),
          thumbs: (part.thumbs || []).map((t) => path.join(dir, t)),
        },
      };
    },
  },

  'library.preview': {
    title: '看缩略图',
    description: '返回部件缩略图（front|side|back|iso）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, view: { type: 'string', default: 'iso' } },
      required: ['id'],
    },
    handler: async ({ id, view = 'iso' }) => {
      const part = PK.readPart(cfg, id);
      const file = path.join(PK.partDir(cfg, id), `thumbs/${view}.png`);
      if (!fs.existsSync(file)) throw new Error(`没有 ${view} 缩略图（可选 ${(part.thumbs || []).join(', ')}）`);
      return { __image: file, id, view };
    },
  },

  'part.ingest': {
    title: '入库拆件',
    description: '从源包拆出子树入库（拆分→UV 补丁→craftAudit→锚点→缩略图→索引）。',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', default: 'dafeiyu' },
        group: { type: 'string', description: '组名，多个用逗号' },
        id: { type: 'string' },
        category: { type: 'string', default: 'accessory' },
        tags: { type: 'array', items: { type: 'string' } },
        attachTo: { type: 'string' },
        dry: { type: 'boolean', default: false },
      },
      required: ['group', 'id'],
    },
    handler: async (a) => {
      const args = ['tools/ingest.mjs', `--source=${a.source || 'dafeiyu'}`, `--group=${a.group}`, `--id=${a.id}`,
        `--category=${a.category || 'accessory'}`, `--attach=${a.attachTo || ''}`];
      if (a.tags && a.tags.length) args.push(`--tags=${a.tags.join(',')}`);
      if (a.dry) args.push('--dry');
      const out = await runNode(args, 600000);
      return JSON.parse(out).report.partJson || JSON.parse(out).report;
    },
  },

  'part.audit': {
    title: '工艺审计',
    description: '对库中部件的几何跑 craftAudit R1–R13，返回违规清单（含 bone/cube 定位）。',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    handler: async ({ id }) => {
      const part = PK.readPart(cfg, id);
      return withEngine(async (eng) => {
        const stage = path.join(cfg.library.root, '_stage');
        fs.mkdirSync(stage, { recursive: true });
        fs.copyFileSync(PK.partGeometryPath(cfg, id), path.join(stage, `${id}-audit.json`));
        return eng.evaluate(`(async () => {
          await ModelLab.import('/stage/${id}-audit.json');
          if (ModelLab.model.textures.length === 0) {
            const blob = await (await fetch('/lib/parts/${id}/atlas.png')).blob();
            const dataUrl = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
            ModelLab.useTexture(ModelLab.addTexture('atlas.png', dataUrl, ${part.uv.uvSpace[0]}, ${part.uv.uvSpace[1]}));
          }
          const r = ModelLab.craftAudit();
          return { cubes: r.cubes, total: r.issues.length, counts: r.counts,
            issues: r.issues.map((i) => ({ code: i.code, bone: i.bone, cube: i.cube || null, message: i.message })) };
        })()`);
      });
    },
  },

  'fit.solve': {
    title: '算装配参数',
    description: '按锚点给出 attachTo / 比例 / 镜像建议，并检查目标骨架是否具备所需骨骼。',
    inputSchema: {
      type: 'object',
      properties: { partId: { type: 'string' }, target: { type: 'string', default: 'dafeiyu' } },
      required: ['partId'],
    },
    handler: async ({ partId, target = 'dafeiyu' }) => {
      const part = PK.readPart(cfg, partId);
      const tgt = targetModel(target);
      const bones = new Map(PK.bedrockGeometry(tgt.doc).bones.map((b) => [b.name, b]));
      const required = part.skeleton.requiredBones;
      const attachBone = part.skeleton.attachTo;
      const missing = required.filter((n) => !bones.has(n));
      const attachExists = !attachBone || bones.has(attachBone);
      const bbox = part.skeleton.anchors.bbox;
      const center = part.skeleton.anchors.center || [0, 1, 2].map((i) => +((bbox.min[i] + bbox.max[i]) / 2).toFixed(4));
      const attachPivot = attachBone && bones.has(attachBone) ? bones.get(attachBone).pivot : null;
      const offsetFromAttach = attachPivot ? center.map((v, i) => +(v - attachPivot[i]).toFixed(4)) : null;
      const warnings = [];
      if (missing.length) warnings.push(`目标缺少所需骨: ${missing.join(', ')}`);
      if (!attachExists) warnings.push(`目标没有挂点骨 ${attachBone}`);
      if (part.quality.chainRotated) warnings.push('源祖先链带旋转：脱离原骨架后几何会整体偏移，必须挂回同一挂点骨');
      return {
        partId, target: tgt.name,
        suggestion: { attachTo: attachBone, scale: part.fit.scale ?? 1, mirror: part.fit.mirror ?? null },
        anchors: { part: part.skeleton.anchors, attachPivot, centerOffsetFromAttach: offsetFromAttach },
        targetHas: { required: missing.length === 0, attachTo: attachExists },
        license: part.source,
        warnings,
        safeToTransplant: missing.length === 0 && attachExists,
      };
    },
  },

  'fit.transplant': {
    title: '装配部件',
    description: '把部件装进目标模型副本（packUV + 像素搬运），返回 transplant 报告；不修改源模型。',
    inputSchema: {
      type: 'object',
      properties: {
        partId: { type: 'string' }, target: { type: 'string', default: 'dafeiyu' },
        attachTo: { type: 'string' }, maxWidth: { type: 'number', default: 56 },
      },
      required: ['partId'],
    },
    handler: async ({ partId, target = 'dafeiyu', attachTo, maxWidth = 56 }) => {
      const part = PK.readPart(cfg, partId);
      const tgt = targetModel(target);
      const stamp = nowIso().replace(/[:.]/g, '-');
      const work = path.join(cfg.library.root, 'work', `${stamp}-${partId}`);
      fs.mkdirSync(work, { recursive: true });
      // 引擎只挂载 /stage 与 /lib，暂存件必须落在 _stage
      const stage = path.join(cfg.library.root, '_stage');
      fs.mkdirSync(stage, { recursive: true });
      const stageName = `tr-${stamp}-${partId}`;
      fs.writeFileSync(path.join(stage, `${stageName}.json`), JSON.stringify(tgt.doc));
      fs.copyFileSync(tgt.png, path.join(stage, `${stageName}.png`));
      return withEngine(async (eng) => {
        const r = await eng.evaluate(`(async () => {
          await ModelLab.import('/stage/${stageName}.json');
          const blob = await (await fetch('/stage/${stageName}.png')).blob();
          const dataUrl = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
          ModelLab.useTexture(ModelLab.addTexture('texture.png', dataUrl, 512, 512));
          const t = await ModelLab.transplant({
            srcJson: '/lib/parts/${partId}/geometry.json',
            srcTexture: '/lib/parts/${partId}/atlas.png',
            groups: ${JSON.stringify(part.skeleton.requiredBones)},
            attachTo: ${JSON.stringify(attachTo || part.skeleton.attachTo || '')},
            maxWidth: ${Number(maxWidth) || 56},
          });
          const json = ModelLab.export('bedrock');
          const canon = ModelLab.export('json');
          const png = ModelLab.screenshot();
          return { t, json, canon, png };
        })()`);
        fs.writeFileSync(path.join(work, 'model.json'), r.json);
        fs.writeFileSync(path.join(work, 'model.partkit.json'), r.canon);
        const b64 = String(r.png).split(',')[1];
        fs.writeFileSync(path.join(work, 'preview.png'), Buffer.from(b64, 'base64'));
        const tex = await eng.evaluate(`(async () => {
          const tex = ModelLab.model.textures[ModelLab.state.activeTexture];
          return tex && tex.source ? tex.source : null;
        })()`);
        if (tex) fs.writeFileSync(path.join(work, 'texture.png'), Buffer.from(String(tex).split(',')[1], 'base64'));
        return {
          partId, target: tgt.name, workDir: work,
          attachTo: r.t.attachTo, bones: r.t.bones, cubes: r.t.cubes,
          pixelsCopied: r.t.pixelsCopied, pixelMismatch: r.t.pixelMismatches, pack: r.t.pack,
          files: { model: path.join(work, 'model.json'), texture: path.join(work, 'texture.png'), canon: path.join(work, 'model.partkit.json'), preview: path.join(work, 'preview.png') },
          license: { redistribute: part.source.redistribute, license: part.source.license, note: part.source.redistribute ? 'ok' : '仅本地个人包，禁止再分发' },
        };
      });
    },
  },

  'fit.verify': {
    title: '装配校验',
    description: '跑完整闭环闸门：拆件→装回→像素/锚点/质检/往返，返回四项数值与前后图路径。',
    inputSchema: { type: 'object', properties: { partId: { type: 'string' } }, required: ['partId'] },
    handler: async ({ partId }) => {
      const out = await runNodeFailOk(['tools/verify.mjs', `--part=${partId}`], 600000);
      const file = path.join(cfg.library.root, '_stage', `verify-${partId}`, 'verify.json');
      const report = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { raw: out };
      return {
        pass: !!report.pass, gate: report.gate, part: report.part,
        transplant: report.transplant, target_after: report.target_after && { bones: report.target_after.bones, cubes: report.target_after.cubes, audit: report.target_after.audit },
        images: { before: path.join(path.dirname(file), 'before.png'), after: path.join(path.dirname(file), 'after.png') },
      };
    },
  },

  'pack.export': {
    title: '导出包（许可守卫）',
    description: '把装配结果导出成本地包 + 署名清单；redistribute=false 的部件拒绝生成可再分发包。',
    inputSchema: {
      type: 'object',
      properties: {
        partIds: { type: 'array', items: { type: 'string' } },
        workDir: { type: 'string', description: 'fit.transplant 返回的 workDir' },
        outDir: { type: 'string' },
        public: { type: 'boolean', default: false, description: 'true = 试图导出可再分发包（会被许可守卫拒绝）' },
      },
      required: ['partIds', 'workDir'],
    },
    handler: async ({ partIds, workDir, outDir, public: isPublic = false }) => {
      const parts = partIds.map((id) => PK.readPart(cfg, id));
      const blocked = parts.filter((p) => !p.source.redistribute);
      if (isPublic && blocked.length) {
        return {
          exported: false, reason: 'license-guard',
          blocked: blocked.map((p) => ({ id: p.id, license: p.source.license, model: p.source.model })),
          note: '这些部件 redistribute=false，只能装配进本地个人包；可再分发包被拒绝生成。',
        };
      }
      const out = outDir ? path.resolve(outDir) : path.join(cfg.library.exports, path.basename(workDir));
      fs.mkdirSync(out, { recursive: true });
      for (const f of ['model.json', 'texture.png', 'model.partkit.json']) {
        const src = path.join(workDir, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, f));
      }
      const attribution = [
        '# 署名清单 / Attribution',
        '',
        '本包由 partkit 装配生成。以下部件按原许可使用，**仅限本地个人包**：',
        '',
        ...parts.map((p) => `- \`${p.id}\` — 来源模型 **${p.source.model}** · 许可 **${p.source.license}** · 可再分发: **${p.source.redistribute ? 'yes' : 'no'}**`),
        '',
        `生成时间: ${nowIso()}`,
      ].join('\n');
      fs.writeFileSync(path.join(out, 'ATTRIBUTION.md'), attribution);
      const manifest = {
        pack: 'partkit', createdAt: nowIso(), redistributable: parts.every((p) => p.source.redistribute),
        parts: parts.map((p) => ({ id: p.id, source: p.source.model, license: p.source.license, redistribute: p.source.redistribute })),
      };
      fs.writeFileSync(path.join(out, 'partkit-pack.json'), JSON.stringify(manifest, null, 2));
      return { exported: true, outDir: out, redistributable: manifest.redistributable, files: fs.readdirSync(out), attribution: path.join(out, 'ATTRIBUTION.md') };
    },
  },

  'license.check': {
    title: '许可判定',
    description: '判定部件是否可再分发，以及可装配到哪些包。',
    inputSchema: { type: 'object', properties: { partIds: { type: 'array', items: { type: 'string' } } }, required: ['partIds'] },
    handler: async ({ partIds }) => {
      const rows = [];
      const missing = [];
      for (const id of partIds || []) {
        let p = null;
        try { p = PK.readPart(cfg, id); } catch (e) { p = null; }
        if (!p) { missing.push(id); continue; }
        rows.push({
          id: p.id, model: p.source.model, author: p.source.author, license: p.source.license,
          redistribute: p.source.redistribute,
          verdict: p.source.redistribute ? 're-export-allowed' : 'local-personal-only',
          requiresAttribution: true,
        });
      }
      return {
        parts: rows,
        missing,
        aggregate: {
          redistributable: rows.length > 0 && rows.every((r) => r.redistribute),
          localOnly: rows.filter((r) => !r.redistribute).map((r) => r.id),
          attributionRequired: true,
        },
      };
    },
  },
};

/* ------------------------------- 运行时辅助 ------------------------------- */

function targetModel(name) {
  const map = { dafeiyu: cfg.readOnly.sources.dafeiyu_pack };
  const dir = map[name];
  if (!dir) throw new Error(`未知目标模型: ${name}`);
  return { name, doc: PK.readJson(path.join(dir, 'models', 'main.json')), png: path.join(dir, 'textures', 'texture.png'), dir };
}

let enginePromise = null;
async function withEngine(fn) {
  if (!enginePromise) {
    const stage = path.join(cfg.library.root, '_stage');
    enginePromise = (async () => {
      const eng = new Engine({ workbench: cfg.readOnly.workbench, stage, library: cfg.library.root });
      await eng.start();
      return eng;
    })();
  }
  const eng = await enginePromise;
  try {
    return await fn(eng);
  } catch (e) {
    // 页面状态可能已脏，下次重建
    try { await eng.close(); } catch (err) { /* ignore */ }
    enginePromise = null;
    throw e;
  }
}

function runNode(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => { child.kill(); reject(new Error(`超时 ${timeoutMs}ms: ${args.join(' ')}`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) resolve(out);
      else {
        const e = new Error(`子进程退出码 ${code}: ${args[0]}\n${err.slice(-800)}`);
        e.stdout = out; e.stderr = err; e.code = code;
        reject(e);
      }
    });
  });
}

async function runNodeFailOk(args, timeoutMs) {
  try { return await runNode(args, timeoutMs); } catch (e) { if (e.stdout) return e.stdout; throw e; }
}

/* ------------------------------- JSON-RPC ------------------------------- */

function toolList() {
  // MCP 工具名只允许 [a-zA-Z0-9_-]，所以对外一律用下划线（library_search），
  // 内部仍保留点号命名（library.search）方便对照文档；调用时两种都认。
  return Object.entries(TOOLS).map(([name, t]) => ({
    name: name.replace(/\./g, '_'), title: t.title, description: t.description, inputSchema: t.inputSchema,
  }));
}

async function callTool(name, args) {
  const key = Object.keys(TOOLS).find((k) => k === name || k.replace(/\./g, '_') === name);
  const tool = key && TOOLS[key];
  if (!tool) throw Object.assign(new Error(`未知工具: ${name}`), { code: -32602 });
  const data = await tool.handler(args || {});
  if (data && data.__image) {
    const b64 = fs.readFileSync(data.__image).toString('base64');
    return {
      content: [
        { type: 'text', text: JSON.stringify({ id: data.id, view: data.view, file: data.__image }) },
        { type: 'image', data: b64, mimeType: 'image/png' },
      ],
    };
  }
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize': {
        const want = params && params.protocolVersion;
        return reply({
          protocolVersion: SUPPORTED_PROTOCOL.includes(want) ? want : SUPPORTED_PROTOCOL[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'partkit', title: 'partkit 部件库', version: '0.1.0' },
          instructions: 'partkit 提供预制 YSM 部件的检索、取件、装配与校验。装配前先 fit.solve，装完必须 fit.verify（闸门 pass 才算过）。',
        });
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: toolList() });
      case 'tools/call': {
        const name = params && params.name;
        const args = (params && params.arguments) || {};
        try {
          const result = await callTool(name, args);
          return reply(result);
        } catch (e) {
          return reply({ content: [{ type: 'text', text: `ERROR ${name}: ${e.message}` }], isError: true });
        }
      }
      default:
        return fail(-32601, `不支持的方法: ${method}`);
    }
  } catch (e) {
    return fail(-32603, e.message);
  }
}

const server = http.createServer((req, res) => {  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, parts: listParts(500).length, uptime: process.uptime() }));
    return;
  }
  if (url.pathname !== MCP_PATH) return res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  if (req.method === 'GET') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'text/plain' }).end('SSE 未启用；请用 POST JSON-RPC');
    return;
  }
  if (req.method !== 'POST') return res.writeHead(405, { allow: 'POST' }).end();
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 8e6) req.destroy(); });
  req.on('end', async () => {
    let payload;
    try { payload = JSON.parse(body); } catch (e) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }));
      return;
    }
    const out = Array.isArray(payload) ? (await Promise.all(payload.map(handleRpc))).filter(Boolean) : await handleRpc(payload);
    if (out === null) return res.writeHead(202).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
});

if (!STDIO) {
  server.listen(PORT, HOST, () => {
    console.log(`[partkit] MCP http://${HOST}:${PORT}${MCP_PATH}  parts=${listParts(500).length}  tools=${toolList().length}`);
  });
}

/* --------------------------- stdio 模式（给 MCP 客户端按需拉起） ---------------------------
 *   node tools/mcp.mjs --stdio
 * 换行分隔的 JSON-RPC，一次一条；串行处理，保证响应顺序。
 */
if (STDIO) {
  let queue = Promise.resolve();
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      queue = queue.then(async () => {
        let msg;
        try { msg = JSON.parse(line); } catch (e) { return; }
        const out = Array.isArray(msg)
          ? (await Promise.all(msg.map(handleRpc))).filter(Boolean)
          : await handleRpc(msg);
        if (out) process.stdout.write(JSON.stringify(out) + '\n');
      });
    }
  });
  process.stdin.on('end', () => { queue.then(() => process.exit(0)); });
}
