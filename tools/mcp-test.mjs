#!/usr/bin/env node
// MCP 客户端自检：真走 streamable-HTTP JSON-RPC，把 10 个工具全跑一遍（重活可跳过）。
//   node tools/mcp-test.mjs [--url=http://127.0.0.1:8790/parts] [--heavy]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'paths.json'), 'utf8'));
const url = (process.argv.find((a) => a.startsWith('--url=')) || '').split('=')[1]
  || `http://${cfg.mcp.host}:${cfg.mcp.port}${cfg.mcp.path}`;
const heavy = process.argv.includes('--heavy');

let id = 0;
async function rpc(method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`);
  const msg = JSON.parse(txt);
  if (msg.error) throw new Error(`${method} → ${msg.error.message}`);
  return msg.result;
}

const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  const text = (r.content || []).find((c) => c.type === 'text');
  const image = (r.content || []).find((c) => c.type === 'image');
  let data = null;
  try { data = text ? JSON.parse(text.text) : null; } catch (e) { data = text ? text.text : null; }
  return { isError: !!r.isError, data, image: image ? { mimeType: image.mimeType, bytes: image.data.length } : null };
};

const log = (name, ok, extra = '') => console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
let failures = 0;
const check = (name, cond, extra) => { if (!cond) failures++; log(name, cond, extra); };

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'partkit-selftest', version: '0.1.0' } });
check('initialize', !!init.serverInfo && init.serverInfo.name === 'partkit', init.protocolVersion);

const tools = await rpc('tools/list', {});
check('tools/list', tools.tools.length === 10, `${tools.tools.length} tools: ${tools.tools.map((t) => t.name).join(', ')}`);

const search = await call('library.search', {});
check('library.search', !search.isError && search.data.count >= 4, `count=${search.data && search.data.count}`);

const got = await call('library.get', { id: 'bow_dfy_01' });
check('library.get', !got.isError && got.data.geometry.cubes === 26, `cubes=${got.data && got.data.geometry.cubes}`);

const prev = await call('library.preview', { id: 'bow_dfy_01', view: 'iso' });
check('library.preview', !prev.isError && !!prev.image, prev.image ? `${prev.image.mimeType} ${prev.image.bytes}b64` : '');

const solve = await call('fit.solve', { partId: 'bow_dfy_01', target: 'dafeiyu' });
check('fit.solve', !solve.isError && solve.data.safeToTransplant === true, `attachTo=${solve.data && solve.data.suggestion && solve.data.suggestion.attachTo}`);

const lic = await call('license.check', { partIds: ['bow_dfy_01', 'dress_dfy_01', 'shoe_left_dfy_01', 'shoe_right_dfy_01', 'no_such_part'] });
check('license.check', !lic.isError && lic.data.aggregate.redistributable === false, `localOnly=${lic.data && lic.data.aggregate.localOnly.length} missing=${lic.data && lic.data.missing.length}`);

const audit = await call('part.audit', { id: 'dress_dfy_01' });
check('part.audit', !audit.isError && audit.data.cubes === 138, `cubes=${audit.data && audit.data.cubes} issues=${audit.data && audit.data.total}`);

const guard = await call('pack.export', { partIds: ['bow_dfy_01'], workDir: path.join(cfg.library.root, 'work', 'none'), outDir: path.join(cfg.library.root, '_stage', 'guard-test'), public: true });
check('pack.export(guard)', guard.data && guard.data.exported === false, guard.data && guard.data.reason);

if (heavy) {
  const tr = await call('fit.transplant', { partId: 'bow_dfy_01' });
  check('fit.transplant', !tr.isError && tr.data.pixelMismatch === 0, `mismatch=${tr.data && tr.data.pixelMismatch} workDir=${tr.data && tr.data.workDir}`);

  if (tr.data && tr.data.workDir) {
    const ex = await call('pack.export', { partIds: ['bow_dfy_01'], workDir: tr.data.workDir, outDir: path.join(cfg.library.root, '_stage', 'export-test') });
    check('pack.export(local)', ex.data && ex.data.exported === true, `redistributable=${ex.data && ex.data.redistributable}`);
  }

  const ver = await call('fit.verify', { partId: 'bow_dfy_01' });
  check('fit.verify', !ver.isError && ver.data.pass === true, JSON.stringify(ver.data && ver.data.gate));
}

console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILED'}`);
process.exitCode = failures === 0 ? 0 : 1;
