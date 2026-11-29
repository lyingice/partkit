#!/usr/bin/env node
/*
 * 入库 CLI（薄壳，逻辑在 ingest-core.mjs，与 Studio 共用一份）
 *   node tools/ingest.mjs --source=dafeiyu --group=hudiejie --id=bow_dfy_01 --category=bow
 *   --events 逐行打印 JSONL 事件（Studio 用同一套事件）
 */
import path from 'node:path';
import * as PK from './partkit.mjs';
import { ingestPart } from './ingest-core.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const argv = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
}));

const cfg = PK.loadConfig(ROOT);
const groups = String(argv.group || '').split(',').map((s) => s.trim()).filter(Boolean);
if (!groups.length || !argv.id) {
  console.error('用法: node tools/ingest.mjs --group=<骨名[,骨名]> --id=<部件id> [--source=dafeiyu] [--category=bow] [--tags=a,b] [--attach=Bone] [--views=front,side,back,iso] [--dry] [--events]');
  process.exit(2);
}

const events = !!argv.events;
try {
  const { part, report } = await ingestPart({
    cfg, source: argv.source || 'dafeiyu', groups,
    id: String(argv.id), category: argv.category ? String(argv.category) : 'accessory',
    tags: argv.tags ? String(argv.tags).split(',').filter(Boolean) : [],
    attachTo: argv.attach ? String(argv.attach) : '',
    views: argv.views ? String(argv.views).split(',') : undefined,
    exclude: argv.exclude ? String(argv.exclude).split(',').map((s) => s.trim()).filter(Boolean) : [],
    maxY: argv.maxY ? Number(argv.maxY) : 0,
    dry: !!argv.dry,
    onEvent: (e) => { if (events) console.log(JSON.stringify(e)); },
  });
  if (!events) {
    console.log(JSON.stringify({ ok: true, dry: !!argv.dry, id: part.id, cubes: part.geometry.cubes, bones: part.geometry.bones,
      issues: part.quality.craftAuditIssues, patch: part.uv.rects[0], uvSpace: part.uv.uvSpace,
      attachTo: part.skeleton.attachTo, thumbs: part.thumbs, report }, null, 2));
  }
} catch (e) {
  console.error(events ? JSON.stringify({ type: 'error', message: e.message }) : e.stack || e.message);
  process.exit(1);
}
