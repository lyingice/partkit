#!/usr/bin/env node
/*
 * 验收图：整页截图（含右栏）+ 选中相关骨 + 四视图 + 特写。
 *   node tools/acceptance.mjs [--ids=bow_dfy_01,skirt_dfy_01] [--views=front,side,back,iso]
 * 产物: <library>/_stage/acceptance/<id>/<view>.png（整页 UI）与 closeup.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from './engine.mjs';
import * as PK from './partkit.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const cfg = PK.loadConfig(ROOT);
const argv = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
}));

const allIds = fs.readdirSync(cfg.library.parts).filter((d) => fs.existsSync(path.join(cfg.library.parts, d, 'part.json')));
const ids = argv.ids ? String(argv.ids).split(',') : allIds;
const views = String(argv.views || 'front,side,back,iso').split(',');
const stage = path.join(cfg.library.root, '_stage');
const outRoot = path.join(stage, 'acceptance');
fs.mkdirSync(stage, { recursive: true });

const src = cfg.readOnly.sources.dafeiyu_pack;
fs.copyFileSync(path.join(src, 'models', 'main.json'), path.join(stage, 'acc-source.json'));
fs.copyFileSync(path.join(src, 'textures', 'texture.png'), path.join(stage, 'acc-source.png'));

const eng = new Engine({ workbench: cfg.readOnly.workbench, stage, library: cfg.library.root });
const done = [];
let loaded = null;
try {
  await eng.start();
  loaded = await eng.evaluate(`(async () => {    await ModelLab.import('/stage/acc-source.json');
    if (!ModelLab.model.textures.length) {
      const blob = await (await fetch('/stage/acc-source.png')).blob();
      const dataUrl = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
      ModelLab.useTexture(ModelLab.addTexture('texture.png', dataUrl, 512, 512));
    }
    // beijing = YSM 的背景板道具，验收时隐藏，否则构图被它吃掉
    ModelLab.setVisible(['beijing'], false);
    const pa = ModelLab.bounds('AllBody'), ph = ModelLab.bounds('AllHead');
    const mn = [0, 1, 2].map((i) => Math.min(pa.min[i], ph.min[i]));
    const mx = [0, 1, 2].map((i) => Math.max(pa.max[i], ph.max[i]));
    return { cubes: ModelLab.stats().cubes, body: { min: mn, max: mx } };
  })()`);

  const body = loaded.body;
  // 角色本体约 y 0..40；模型里还有堆在上方/两侧的备用模块，用固定机位只框角色
  const bodyCenter = [0, 19, 0];
  const bodyDistance = 54;
  const VIEW_AZ = { front: 180, back: 0, side: 90, left: 270, top: 0, iso: 35 };
  for (const id of ids) {
    const part = PK.readPart(cfg, id);
    const dir = path.join(outRoot, id);
    fs.mkdirSync(dir, { recursive: true });
    const bone = part.skeleton.requiredBones[0];
    const bbox = part.skeleton.anchors.bbox;
    const center = [0, 1, 2].map((i) => (bbox.min[i] + bbox.max[i]) / 2);
    const size = Math.max(...[0, 1, 2].map((i) => bbox.max[i] - bbox.min[i]));

    await eng.evaluate(`(async () => { ModelLab.selectBoneByName(${JSON.stringify(bone)}); return true; })()`);

    for (const v of views) {
      const az = VIEW_AZ[v] ?? 35;
      await eng.evaluate(`(async () => { ModelLab.camera({ target: ${JSON.stringify(bodyCenter)}, distance: ${bodyDistance}, azimuth: ${az}, elevation: ${v === 'top' ? 80 : 6} }); return true; })()`);
      await new Promise((r) => setTimeout(r, 420));
      const b64 = await eng.capturePage();
      fs.writeFileSync(path.join(dir, `${v}.png`), Buffer.from(b64, 'base64'));
    }

    // 特写：相机对准部件中心，距离按部件尺寸给（留出周围身体做上下文）
    await eng.evaluate(`(async () => { ModelLab.camera({ target: ${JSON.stringify(center)}, distance: ${Math.max(20, size * 5.5).toFixed(2)}, azimuth: 30, elevation: 12 }); return true; })()`);
    await new Promise((r) => setTimeout(r, 420));
    const b64 = await eng.capturePage();
    fs.writeFileSync(path.join(dir, 'closeup.png'), Buffer.from(b64, 'base64'));

    done.push({ id, bone, cubes: part.geometry.cubes, dir, files: fs.readdirSync(dir) });
  }
} finally {
  await eng.close();
}

console.log(JSON.stringify({ sourceCubes: loaded, parts: done }, null, 2));
