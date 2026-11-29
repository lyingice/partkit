#!/usr/bin/env node
/*
 * 引擎配色补丁：把 ModelLab 场景的蓝灰基调换成 Ore UI 的中性灰。
 *   node tools/patch-engine.mjs [--check]
 * 只替换常量字面量，不动任何逻辑；重复执行安全（已打过会跳过）。
 * 引擎升级后重跑一次即可。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const file = path.join(ROOT, 'vendor', 'model-lab.html');
const checkOnly = process.argv.includes('--check');

const REPL = [
  ['new THREE.HemisphereLight(0xdcecff, 0x1a2430, 0.98)', 'new THREE.HemisphereLight(0xeeeeee, 0x3c3c3c, 0.95)'],
  ['new THREE.DirectionalLight(0x93b8ff, 0.38)', 'new THREE.DirectionalLight(0xdcdcdc, 0.34)'],
  ['new THREE.GridHelper(64, 64, 0x3d5872, 0x1b2836)', 'new THREE.GridHelper(64, 64, 0x5a5a5a, 0x3a3a3a)'],
];

if (!fs.existsSync(file)) {
  console.error('找不到 vendor/model-lab.html，先把引擎产物复制进来');
  process.exit(2);
}
let html = fs.readFileSync(file, 'utf8');
const report = [];
let changed = 0;
for (const [from, to] of REPL) {
  const n = html.split(from).length - 1;
  report.push({ from: from.slice(0, 46) + '…', hits: n, applied: n > 0 });
  if (n > 0) { html = html.split(from).join(to); changed += n; }
}
if (!checkOnly && changed) fs.writeFileSync(file, html);
console.log(JSON.stringify({ file, checkOnly, changed, report }, null, 2));
