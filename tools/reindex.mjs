#!/usr/bin/env node
// 从磁盘上的 part.json 重建索引（删部件、手改元数据后用它对齐）
import fs from 'node:fs';
import path from 'node:path';
import * as PK from './partkit.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const cfg = PK.loadConfig(ROOT);
const db = PK.openIndex(cfg);
db.exec('DELETE FROM parts');
let n = 0;
for (const entry of fs.readdirSync(cfg.library.parts, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const f = path.join(cfg.library.parts, entry.name, 'part.json');
  if (!fs.existsSync(f)) continue;
  PK.indexPart(db, cfg, PK.readJson(f));
  n++;
}
const rows = db.prepare('SELECT id, category, cubes, issues, attach_to FROM parts ORDER BY id').all();
db.close();
console.log(JSON.stringify({ reindexed: n, rows }, null, 2));
