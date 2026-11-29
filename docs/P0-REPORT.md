# P0 闭环报告

> 结论：**闭环打通并过闸门**。库里 4 件部件（蝴蝶结 / 女仆裙 / 左右鞋），
> `search → get → fit.transplant → fit.verify` 全链通过，像素 mismatch=0、锚点漂移=0、
> craftAudit 增量=0、canonical 与 bedrock 往返 0 差异、本部件 bbmodel 往返 0 差异。
> 视觉判退权在人类——本文件只交数值与图，等判退。

## 1. 复用了什么（零移植）

| 能力 | 来源 | 说明 |
| --- | --- | --- |
| 几何 / UV / 审计 / 移植 / 导出 | `model-lab.html` 里的 `window.ModelLab` | 起 headless Chrome + CDP 调它，引擎一行没改 |
| UV 块矩形、镜像、删子树 | `scripts/lib_build.mjs` | `blockRect / faceRects / removeSubtree` |
| PNG 解码编码 | `scripts/lib_png.mjs` | 补丁裁剪 + 字节级写出 |
| 工艺闸门 | `ModelLab.craftAudit()` | R1–R13，按部件现算 |

新写的是**资产层**与 MCP 壳：`tools/partkit.mjs`（拆件/补丁/索引）、`tools/engine.mjs`（headless 控制）、
`tools/ingest.mjs`、`tools/verify.mjs`、`tools/mcp.mjs`、`tools/acceptance.mjs`。

## 2. 库内容（`D:\AAAai\大肥鱼工作站\YSM部件库\parts\`）

| 部件 id | 类别 | 源组 | cube | 挂点 | UV 补丁 | 部件质检 |
| --- | --- | --- | --- | --- | --- | --- |
| `bow_dfy_01` | bow | `hudiejie` | 26 | UpperBody | 74×73（补丁 PNG 148×146） | 0 违规 |
| `skirt_dfy_01` | skirt | `qunzi` | 138 | DownBody | 129×127 | 0 违规 |
| `shoe_right_dfy_01` | shoe | `RShoe` | 35 | RightFoot | 130×131 | 0 违规 |
| `shoe_left_dfy_01` | shoe | `LShoe` | 35 | LeftFoot | 130×131 | 0 违规 |

每件含：`part.json`（schema 全字段 + 许可 + 锚点 + 质检）、`geometry.json`（最小 Bedrock 模型，UV 已平移到补丁空间）、
`atlas.png`（补丁，2× 像素）、`thumbs/{front,side,back,iso}.png`。索引 `index/parts.sqlite`。

**鞋子拆成两件而不是一对**：schema 的 `skeleton.attachTo` 只有一个挂点，一对鞋要挂 RightFoot 和 LeftFoot 两个骨；
合成一件会让左脚被挂到右脚骨上（实测漂移 0.32u）。一个部件一个挂点是库的硬约束。

## 3. 闸门数据（`fit.verify`）

| 部件 | pixelMismatch | 锚点漂移 | craftAudit 增量 | 往返 canonical | 往返 bedrock | 往返 bbmodel（本部件） | pass |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bow_dfy_01 | 0 | 0 | 0 | 0 | 逐字节一致 | 0 | ✅ |
| skirt_dfy_01 | 0 | 0 | 0 | 0 | 逐字节一致 | 0 | ✅ |
| shoe_right_dfy_01 | 0 | 0 | 0 | 0 | 逐字节一致 | 0 | ✅ |
| shoe_left_dfy_01 | 0 | 0 | 0 | 0 | 逐字节一致 | 0 | ✅ |

- 闸门口径：目标模型（大肥鱼 `models/main.json`，1832 cube）先 `removeSubtree` 拆掉该部件，
  再 `transplant` 装回，然后比对锚点与质检。
- 「往返 bedrock」= 导出 Bedrock → 重新导入 → 再导出，两次 JSON 逐字节相同（cube 名不进 Bedrock，所以不构成差异）。
- 「往返 bbmodel」= 导出 bbmodel → 重导入 → 与装回后的模型做 canonical diff。**整树固定有 2 个差异**
  （`token/cube1561`、`ojj/cube1584` 的 east/west/up/down UV），拆件状态下基线也是 2，与本部件无关，
  属源模型既有问题；部件范围内的差异为 0。

## 4. MCP（10 工具，全部可用）

`http://127.0.0.1:8790/parts`（streamable HTTP JSON-RPC 2.0）

```
PASS  initialize  2025-06-18
PASS  tools/list  10 tools
PASS  library.search   count=4
PASS  library.get      cubes=26
PASS  library.preview  image/png
PASS  fit.solve        attachTo=UpperBody
PASS  license.check    localOnly=4
PASS  part.audit       cubes=138 issues=0
PASS  pack.export(guard)   license-guard（拒绝导出可再分发包）
PASS  fit.transplant   mismatch=0
PASS  pack.export(local)   redistributable=false
PASS  fit.verify       gate 全绿
```

自检脚本：`node tools/mcp-test.mjs --heavy`。

## 5. 验收图

整页截图（含左侧大纲、右侧检查栏、**已选中相关骨**，`beijing` 背景板已隐藏）：

- `_stage/acceptance/bow_dfy_01/{front,side,back,iso,closeup}.png`
- `_stage/acceptance/skirt_dfy_01/{...}.png`
- `_stage/acceptance/shoe_right_dfy_01/{...}.png`、`shoe_left_dfy_01/{...}.png`
- 同机位前后对比（拆件 / 装回）：`_stage/verify-<id>/{before,after}.png`

## 6. 本轮踩的坑（已固化）

1. `.bbmodel` v5.0：组名/旋转在 `groups[]`、层级在 `outliner`，且 children 混着数组分片与**裸 uuid 字符串**。
2. `models/main.json`（Bedrock 1.12.0，1832 cube）与 `base_main.bbmodel`（1793 cube）不同步——**gate 以 main.json 为准**。
3. 源模型带 `beijing` 背景板（49×67×2 + 30×44×2）与堆在上方/两侧的备用模块，会吃掉相机构图 → 验收图必须隐藏背景板、用固定机位。
4. 引擎视角名只有 `front/back/side/left/top/iso`；`view()` 之后**不能再 `fit()`**（会重新起 300ms 补间，截到中间态）。
5. `transplant` 的前置：目标模型必须先把 PNG 作为 data URL 挂上（`addTexture`），否则 blit 报「不是嵌入图片」。

## 7. 已知不足 / 下一轮

- UV 补丁按**子树 UV 的 bbox** 裁，不是紧凑打包：补丁里含少量其他部件像素（不影响正确性，只是图集偏大且不整齐）。
  正解：入库时对每个 cube 的 rect 做紧凑 pack（引擎 `packUV` 已有该能力，需要先把部件做成独立模型）。
- 备用模块（堆在上方/两侧的替换件）目前无法自动识别隐藏，验收图里会看到浮空件；需要人脸/人工指定 `hideBones`。
- `fit.solve` 目前是纯元数据判定（骨骼存在性 + 锚点偏移），跨骨架的比例解算留到 P3。
- P1 Tauri 壳未开始；P0 的 headless 闭环可作为 P1 的回归基准。
