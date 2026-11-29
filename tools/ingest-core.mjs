// 入库管线核心：可被 CLI 与 Studio 共同调用，逐步发事件（onEvent）。
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from './engine.mjs';
import * as PK from './partkit.mjs';

export const SOURCE_SPECS = (cfg) => ({
  dafeiyu: {
    dir: cfg.readOnly.sources.dafeiyu_pack, model: '大肥鱼', author: 'cc', license: 'cc-by-nc-nd',
    json: path.join(cfg.readOnly.sources.dafeiyu_pack, 'models', 'main.json'),
    png: path.join(cfg.readOnly.sources.dafeiyu_pack, 'textures', 'texture.png'),
  },
});

/**
 * @param {object} opts {cfg, source, groups, id, category, tags, attachTo, views, dry, jobId, onEvent}
 */
export async function ingestPart(opts) {
  const { cfg, groups, id, dry = false } = opts;
  const onEvent = opts.onEvent || (() => {});
  const emit = (type, data = {}) => onEvent({ type, ...data });
  const src = opts.sourceSpec || SOURCE_SPECS(cfg)[opts.source || 'dafeiyu'];
  if (!src) throw new Error(`未知源: ${opts.source}`);
  if (!groups || !groups.length) throw new Error('必须指定要拆的骨（groups）');
  if (!id) throw new Error('必须给部件 id');

  const views = opts.views || ['front', 'side', 'back', 'iso'];
  const jobId = opts.jobId || id;
  const stageRoot = path.join(cfg.library.root, '_stage');
  const stage = path.join(stageRoot, jobId);
  fs.mkdirSync(stage, { recursive: true });
  const dir = PK.partDir(cfg, id);

  emit('step', { step: 'read', title: '读源模型', detail: path.basename(src.json) });
  const doc = PK.readJson(src.json);
  const geo = PK.bedrockGeometry(doc);

  emit('step', { step: 'subtree', title: '找子树', detail: groups.join(', ') });
  let sub = PK.collectSubtree(geo, groups);
  if (sub.missing.length) throw new Error(`源里没有这些骨: ${sub.missing.join(', ')}`);
  const exclude = (opts.exclude || []).filter(Boolean);
  let excludedBones = 0;
  if (exclude.length) {
    const drop = new Set();
    for (const name of exclude) {
      if (!geo.bones.some((b) => b.name === name)) continue;
      for (const b of PK.collectSubtree(geo, [name]).bones) drop.add(b.name);
    }
    const kept = sub.bones.filter((b) => !drop.has(b.name));
    excludedBones = sub.bones.length - kept.length;
    sub = { ...sub, bones: kept, cubeCount: kept.reduce((n, b) => n + (b.cubes || []).length, 0) };
    emit('step', { step: 'exclude', title: '排除子树', detail: `${exclude.join(', ')} → 去掉 ${excludedBones} 骨` });
  }
  /* 模型常把备用模块（替换嘴/手/道具）堆在头顶上方：按高度切掉，只留本体 */
  if (opts.maxY) {
    let dropped = 0;
    const kept = sub.bones.map((b) => {
      const cubes = (b.cubes || []).filter((c) => c.origin[1] < opts.maxY);
      dropped += (b.cubes || []).length - cubes.length;
      return cubes.length === (b.cubes || []).length ? b : { ...b, cubes };
    }).filter((b) => (b.cubes || []).length || sub.bones.some((x) => x.parent === b.name));
    sub = { ...sub, bones: kept, cubeCount: kept.reduce((n, b) => n + (b.cubes || []).length, 0) };
    emit('step', { step: 'clip', title: '按高度切备用模块', detail: `y<${opts.maxY}，去掉 ${dropped} cube` });
  }
  emit('subtree', { bones: sub.bones.map((b) => ({ name: b.name, cubes: (b.cubes || []).length })), cubeCount: sub.cubeCount, chain: sub.chain.map((c) => c.name), excluded: excludedBones });

  emit('step', { step: 'uv', title: '算 UV 补丁' });
  const srcUv = geo.description.texture_width || 512;
  const decoded = (await PK.workbench(cfg)).decodePNG(src.png);
  const pixelScale = decoded.width / srcUv;
  if (!Number.isInteger(pixelScale)) throw new Error(`贴图比不是整数: ${decoded.width}/${srcUv}`);
  const patch = await PK.uvPatchRect(cfg, sub.bones);
  const atlas = await PK.cropAtlas(cfg, src.png, patch, pixelScale);
  const bones = PK.rebaseBones(sub.bones, [patch[0], patch[1]]);
  const partDoc = PK.makeGeometryDoc({ id, patch, bones });
  fs.writeFileSync(path.join(stage, `${id}.json`), JSON.stringify(partDoc));
  fs.writeFileSync(path.join(stage, `${id}.png`), atlas.png);
  fs.copyFileSync(src.json, path.join(stage, 'source.json'));
  emit('patch', {
    rect: patch, uvSpace: [patch[2] - patch[0], patch[3] - patch[1]],
    atlas: [atlas.width, atlas.height], pixelScale,
    atlasUrl: `/stage/${jobId}/${id}.png`, geometryUrl: `/stage/${jobId}/${id}.json`, sourceUrl: `/stage/${jobId}/source.json`,
  });

  const ownEngine = !opts.engine;
  const eng = opts.engine || new Engine({ workbench: cfg.readOnly.workbench, stage: stageRoot, library: cfg.library.root });
  try {
    if (ownEngine) {
      emit('step', { step: 'engine', title: '起引擎（headless ModelLab）' });
      await eng.start();
    }

    emit('step', { step: 'anchor', title: '量锚点（源模型世界 AABB）' });
    const srcInfo = await eng.evaluate(`(async () => {
      await ModelLab.import('/stage/${jobId}/source.json');
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (const n of ${JSON.stringify(groups)}) {
        const b = ModelLab.bounds(n);
        for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], b.min[i]); mx[i] = Math.max(mx[i], b.max[i]); }
      }
      const a = ModelLab.craftAudit();
      return { bounds: { min: mn, max: mx }, audit: { total: a.issues.length, cubes: a.cubes, counts: a.counts } };
    })()`);
    emit('anchor', { bounds: srcInfo.bounds, sourceAudit: srcInfo.audit });

    emit('step', { step: 'audit', title: '部件单独质检（craftAudit R1–R13）' });
    const partInfo = await eng.evaluate(`(async () => {
      const r = await ModelLab.import('/stage/${jobId}/${id}.json');
      if (!ModelLab.model.textures.length) {
        const blob = await (await fetch('/stage/${jobId}/${id}.png')).blob();
        const dataUrl = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
        ModelLab.useTexture(ModelLab.addTexture('atlas.png', dataUrl, ${patch[2] - patch[0]}, ${patch[3] - patch[1]}));
      }
      const a = ModelLab.craftAudit();
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (const n of ${JSON.stringify(sub.roots)}) {
        const b = ModelLab.bounds(n);
        for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], b.min[i]); mx[i] = Math.max(mx[i], b.max[i]); }
      }
      ModelLab.selectBoneByName(${JSON.stringify(sub.roots[0])});
      return { bones: r.bones, cubes: r.cubes, bounds: { min: mn, max: mx },
        audit: { total: a.issues.length, counts: a.counts, issues: a.issues.slice(0, 20).map((i) => i.code + ' ' + i.bone + ': ' + i.message) } };
    })()`);
    emit('audit', { ...partInfo.audit, cubes: partInfo.cubes });

    const drift = Math.max(...['min', 'max'].map((k) => Math.max(...[0, 1, 2].map((i) => Math.abs(partInfo.bounds[k][i] - srcInfo.bounds[k][i])))));
    const chainRotated = (sub.chain || []).some((b) => Array.isArray(b.rotation) && b.rotation.some((r) => Math.abs(r) > 1e-6));

    emit('step', { step: 'thumbs', title: '出四视图缩略图' });
    // 卡片要干净的部件图：关掉地面网格与描边（引擎只把这些暴露成 UI 开关）
    await eng.evaluate(`(() => {
      for (const id of ['btnGrid', 'btnEdges', 'btnPivots']) {
        const b = document.querySelector('#' + id);
        if (b && b.classList.contains('on')) b.click();
      }
      return true;
    })()`);
    const thumbs = [];
    for (const v of views) {
      await eng.evaluate(`(async () => { ModelLab.view(${JSON.stringify(v)}); return true; })()`);
      await new Promise((r) => setTimeout(r, 380));
      const shot = await eng.evaluate('ModelLab.screenshot()');
      const rel = `thumbs/${v}.png`;
      // 演练模式也落盘，只是落到 job 暂存区而不是部件包，这样人类能当场看到效果
      const abs = dry ? path.join(stage, rel) : path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(String(shot).split(',')[1], 'base64'));
      await PK.tightenPngFile(cfg, abs, 10);
      thumbs.push(rel);
      emit('thumb', { view: v, url: dry ? `/stage/${jobId}/${rel}` : `/lib/parts/${id}/${rel}` });
    }

    const parentOfRoot = (sub.parents.find((p) => p.bone === sub.roots[0]) || {}).parent || null;
    const part = {
      id, category: opts.category || 'accessory', tags: opts.tags || [],
      source: { model: src.model, author: src.author, license: src.license, redistribute: false,
        file: src.json.replace(/\\/g, '/') },
      skeleton: {
        attachTo: String(opts.attachTo || parentOfRoot || ''),
        requiredBones: sub.roots, sourceParent: parentOfRoot, chain: sub.chain.map((c) => c.name),
        excluded: exclude,
        anchors: { bbox: partInfo.bounds, center: [0, 1, 2].map((i) => +((partInfo.bounds.min[i] + partInfo.bounds.max[i]) / 2).toFixed(4)) },
        sourceAnchors: { bbox: srcInfo.bounds },
      },
      geometry: { file: 'geometry.json', rootBones: sub.roots, bones: partInfo.bones, cubes: partInfo.cubes, localBounds: partInfo.bounds },
      uv: { rects: [patch], atlasPatch: 'atlas.png', uvSpace: [patch[2] - patch[0], patch[3] - patch[1]], sourceUvSpace: srcUv, pixelScale },
      fit: { scale: 1.0, mirror: groups[0].startsWith('L') ? 'x' : null, retint: null },
      quality: {
        craftAuditIssues: partInfo.audit.total, counts: partInfo.audit.counts, issues: partInfo.audit.issues,
        pixelVerifyMismatch: null, detachedDrift: +drift.toFixed(6), chainRotated,
        sourceAuditBaseline: { total: srcInfo.audit.total, cubes: srcInfo.audit.cubes },
      },
      thumbs,
      createdAt: new Date().toISOString(),
    };

    emit('step', { step: 'write', title: dry ? '（dry）不落盘' : '写部件包 + 建索引' });
    if (!dry) {
      fs.mkdirSync(dir, { recursive: true });
      PK.writeJson(path.join(dir, 'geometry.json'), partDoc);
      fs.writeFileSync(path.join(dir, 'atlas.png'), atlas.png);
      PK.writeJson(path.join(dir, 'part.json'), part);
      const db = PK.openIndex(cfg);
      PK.indexPart(db, cfg, part);
      db.close();
    }
    emit('done', { part, dir, dry, thumbs: thumbs.map((t) => `/lib/parts/${id}/${t}`) });
    return { part, dir, report: { patch, drift, chainRotated, sourceAudit: srcInfo.audit, partAudit: partInfo.audit } };
  } finally {
    if (ownEngine) await eng.close();
  }
}
