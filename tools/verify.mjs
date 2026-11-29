#!/usr/bin/env node
/*
 * P0 闭环闸门：目标模型拆掉该部件 → transplant 装回 → 五项数值验收 + 同机位前后图。
 *   node tools/verify.mjs --part=bow_dfy_01 [--attach=UpperBody] [--keep]
 * 闸门: pixelMismatch=0 / 锚点漂移≤1e-6 / craftAudit 增量=0 /
 *       canonical 往返 0 / bedrock 往返逐字节一致 / bbmodel 往返"本部件"0 差异
 * 说明: bbmodel 往返的整树差异是源模型既有问题（与部件无关），单独记录并给基线对照。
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

const partId = String(argv.part || '');
if (!partId) throw new Error('用法: node tools/verify.mjs --part=<id>');
const part = PK.readPart(cfg, partId);
const tgt = { dir: cfg.readOnly.sources.dafeiyu_pack, model: '大肥鱼' };
const groups = part.skeleton.requiredBones;
const attachTo = String(argv.attach || part.skeleton.attachTo || '');
const targetJson = path.join(tgt.dir, 'models', 'main.json');
const targetPng = path.join(tgt.dir, 'textures', 'texture.png');
const stage = path.join(cfg.library.root, '_stage');
const outDir = path.join(stage, `verify-${partId}`);
fs.mkdirSync(outDir, { recursive: true });

/* 目标副本：拆掉部件（只写 stage） */
const libs = await PK.workbench(cfg);
const tgtDoc = PK.readJson(targetJson);
const removed = libs.removeSubtree(PK.bedrockGeometry(tgtDoc), groups);
fs.writeFileSync(path.join(stage, 'verify-target.json'), JSON.stringify(tgtDoc));
fs.copyFileSync(targetPng, path.join(stage, 'verify-target.png'));

/* 页面内往返测试：canonical / bedrock / bbmodel，并给出"本部件"范围内的差异 */
const RT_FN = `(async (partBones) => {
  const set = new Set(partBones);
  const inBone = (k) => set.has(String(k).split('/')[0]);
  const countAll = (d) => d.bones.added.length + d.bones.removed.length + d.bones.changed.length
    + d.cubes.added.length + d.cubes.removed.length + d.cubes.changed.length;
  const countPart = (d) => d.bones.added.filter((n) => set.has(n)).length + d.bones.removed.filter((n) => set.has(n)).length
    + d.bones.changed.filter((b) => set.has(b.name)).length
    + d.cubes.added.filter(inBone).length + d.cubes.removed.filter(inBone).length
    + d.cubes.changed.filter((c) => inBone(c.key)).length;

  const j1 = ModelLab.export('json');
  ModelLab.loadText(j1);
  const dCanon = ModelLab.diff(j1);

  const bed1 = ModelLab.export('bedrock');
  ModelLab.loadText(bed1);
  const bed2 = ModelLab.export('bedrock');
  ModelLab.loadText(j1);

  const bbm = ModelLab.export('bbmodel');
  ModelLab.loadText(bbm);
  const j3 = ModelLab.export('json');
  ModelLab.loadText(j1);
  const dBbm = ModelLab.diff(j3);

  return {
    canonical: countAll(dCanon),
    bedrockIdentical: bed1 === bed2,
    bbmodelWhole: countAll(dBbm),
    bbmodelPart: countPart(dBbm),
    bbmodelChanged: dBbm.cubes.changed.map((c) => c.key).slice(0, 6),
  };
})`;

const CAM = { target: [0, 30, 0], distance: 150, azimuth: 35, elevation: 14 };
const report = {
  part: partId, target: tgt.model, groups, attachTo,
  removedBones: removed.length,
  gate: {}, pass: false,
};

const eng = new Engine({ workbench: cfg.readOnly.workbench, stage, library: cfg.library.root });
try {
  await eng.start();

  /* 1. 拆件后基线：质检 + 往返基线 + 前图 */
  const before = await eng.evaluate(`(async () => {
    await ModelLab.import('/stage/verify-target.json');
    if (!ModelLab.model.textures.length) {
      const blob = await (await fetch('/stage/verify-target.png')).blob();
      const dataUrl = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
      ModelLab.useTexture(ModelLab.addTexture('texture.png', dataUrl, 512, 512));
    }
    const a = ModelLab.craftAudit();
    const rt = await (${RT_FN})(${JSON.stringify(groups)});
    ModelLab.camera(${JSON.stringify(CAM)});
    const s = ModelLab.stats();
    return { bones: s.bones, cubes: s.cubes, audit: { total: a.issues.length, counts: a.counts }, rt, shot: ModelLab.screenshot() };
  })()`);
  fs.writeFileSync(path.join(outDir, 'before.png'), Buffer.from(before.shot.split(',')[1], 'base64'));

  /* 2. 装回 */
  const tr = await eng.evaluate(`(async () => ModelLab.transplant({
    srcJson: '/lib/parts/${partId}/geometry.json',
    srcTexture: '/lib/parts/${partId}/atlas.png',
    groups: ${JSON.stringify(groups)},
    attachTo: ${JSON.stringify(attachTo)},
    maxWidth: 56,
  }))()`);

  /* 3. 装回后：锚点 / 质检 / 往返 / 后图 */
  const after = await eng.evaluate(`(async () => {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const n of ${JSON.stringify(groups)}) {
      const b = ModelLab.bounds(n);
      for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], b.min[i]); mx[i] = Math.max(mx[i], b.max[i]); }
    }
    const a = ModelLab.craftAudit();
    const rt = await (${RT_FN})(${JSON.stringify(groups)});
    ModelLab.camera(${JSON.stringify(CAM)});
    const s = ModelLab.stats();
    return { bones: s.bones, cubes: s.cubes, bounds: { min: mn, max: mx }, audit: { total: a.issues.length, counts: a.counts,
      issues: a.issues.slice(0, 10).map((i) => i.code + ' ' + i.bone + ': ' + i.message) }, rt, shot: ModelLab.screenshot() };
  })()`);
  fs.writeFileSync(path.join(outDir, 'after.png'), Buffer.from(after.shot.split(',')[1], 'base64'));

  const src = part.skeleton.sourceAnchors.bbox;
  const drift = Math.max(...['min', 'max'].map((k) => Math.max(...[0, 1, 2].map((i) => Math.abs(after.bounds[k][i] - src[k][i])))));

  report.target_before = { bones: before.bones, cubes: before.cubes, audit: before.audit, roundtripBaseline: before.rt };
  report.transplant = { bones: tr.bones, cubes: tr.cubes, pixelsCopied: tr.pixelsCopied, pixelMismatches: tr.pixelMismatches, pack: tr.pack, attachTo: tr.attachTo };
  report.target_after = { bones: after.bones, cubes: after.cubes, audit: after.audit, bounds: after.bounds, roundtrip: after.rt };
  report.gate = {
    pixelMismatch: tr.pixelMismatches,
    anchorDrift: drift,
    craftAuditDelta: after.audit.total - before.audit.total,
    roundtripCanonical: after.rt.canonical,
    roundtripBedrockIdentical: after.rt.bedrockIdentical,
    roundtripBbmodelPart: after.rt.bbmodelPart,
    roundtripBbmodelWhole: after.rt.bbmodelWhole,
    roundtripBbmodelWholeBaseline: before.rt.bbmodelWhole,
  };
  report.pass = report.gate.pixelMismatch === 0
    && drift <= 1e-6
    && report.gate.craftAuditDelta === 0
    && report.gate.roundtripCanonical === 0
    && report.gate.roundtripBedrockIdentical === true
    && report.gate.roundtripBbmodelPart === 0;

  fs.writeFileSync(path.join(outDir, 'verify.json'), JSON.stringify(report, null, 2));
  if (!argv.keep) {
    for (const f of ['verify-target.json', 'verify-target.png']) {
      try { fs.unlinkSync(path.join(stage, f)); } catch (e) { /* 已清 */ }
    }
  }
} finally {
  await eng.close();
}

console.log(JSON.stringify(report, null, 2));
if (!report.pass) process.exitCode = 1;
