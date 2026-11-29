#!/usr/bin/env node
// 引擎就绪自检：headless 起 ModelLab → 导入 Bedrock 模型 → 贴图 → 审计 → 锚点 → 截图。
// 用法: node tools/smoke.mjs [源 main.json] [源 texture.png]
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from './engine.mjs';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const cfg = JSON.parse(fs.readFileSync(path.join(here, '..', 'config', 'paths.json'), 'utf8'));
const srcJson = process.argv[2] || path.join(cfg.readOnly.sources.dafeiyu_pack, 'models', 'main.json');
const srcPng = process.argv[3] || path.join(cfg.readOnly.sources.dafeiyu_pack, 'textures', 'texture.png');

const stage = path.join(cfg.library.root, '_stage');
fs.mkdirSync(stage, { recursive: true });
fs.copyFileSync(srcJson, path.join(stage, 'target.json'));
fs.copyFileSync(srcPng, path.join(stage, 'target-texture.png'));

const eng = new Engine({ workbench: cfg.readOnly.workbench, stage, library: cfg.library.root });
const out = { steps: [] };
try {
  await eng.start();
  out.steps.push('engine:ready');

  const imported = await eng.evaluate(`(async () => {
    const r = await ModelLab.import('/stage/target.json');
    const s = ModelLab.stats();
    return { ...r, bones: s.bones, cubes: s.cubes, textures: s.textures,
      tex: ModelLab.model.textures.map((t) => ({ name: t.name, uvw: t.uvWidth, uvh: t.uvHeight, embedded: !!t.source })) };
  })()`);
  out.imported = imported;

  const withTex = await eng.evaluate(`(async () => {
    if (!ModelLab.model.textures.length) {
      const blob = await (await fetch('/stage/target-texture.png')).blob();
      const dataUrl = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
      const idx = ModelLab.addTexture('texture.png', dataUrl, ${cfg.defaults.uvSpace}, ${cfg.defaults.uvSpace});
      ModelLab.useTexture(idx);
    }
    const tex = ModelLab.model.textures[ModelLab.state.activeTexture];
    return { count: ModelLab.model.textures.length, active: ModelLab.state.activeTexture, embedded: !!tex.source, uvw: tex.uvWidth, uvh: tex.uvHeight };
  })()`);
  out.texture = withTex;

  out.audit = await eng.evaluate(`(() => { const r = ModelLab.craftAudit(); return { cubes: r.cubes, total: r.issues.length, counts: r.counts }; })()`);
  out.anchors = await eng.evaluate(`(() => {
    const pick = ['hudiejie', 'qunzi', 'RShoe', 'LShoe', 'UpperBody', 'Head'];
    const o = {};
    for (const n of pick) {
      try { const b = ModelLab.bounds(n); o[n] = { min: b.min, max: b.max }; } catch (e) { o[n] = 'ERR ' + e.message; }
    }
    return o;
  })()`);

  await eng.evaluate(`(async () => { ModelLab.selectBoneByName('hudiejie'); ModelLab.view('iso'); ModelLab.fit(); return true; })()`);
  const shot = await eng.evaluate(`ModelLab.screenshot()`);
  const shotPath = path.join(cfg.library.root, '_stage', 'smoke-iso.png');
  fs.writeFileSync(shotPath, Buffer.from(String(shot).split(',')[1], 'base64'));
  out.screenshot = { path: shotPath, bytes: fs.statSync(shotPath).size };
} catch (e) {
  out.error = String(e && e.stack ? e.stack : e);
} finally {
  await eng.close();
}
console.log(JSON.stringify(out, null, 2));
