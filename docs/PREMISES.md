# §2 前提核验记录

2026-11-29 实测，全部只读检查；未修改任何源文件。

## 工具链

| 项 | 实测 |
| --- | --- |
| Node | v24.18.0 |
| cargo | 1.99.0 |
| CRAFT_STANDARD.md | 18 013 B / 206 行 / **v1.3**，与项目书 §2 一致 |

未在本轮复验（P1 开工前补测）：rustc、WebView2、`@tauri-apps/cli`、Blockbench MCP 端口 3000。

## 路径

| 路径 | 结果 |
| --- | --- |
| `…\draft-9912304d-…\model-lab.html` | ✅ 存在 |
| `…\src\js\25-ops.js`、`src\js\40-main.js` | ✅ |
| `…\scripts\lib_build.mjs / lib_png.mjs / lib_paint.mjs / lib_mcp.mjs` | ✅ |
| `…\scripts\preview_model.mjs / craft_audit_run.mjs / test_ops.mjs` | ✅ |
| `…\CRAFT_STANDARD.md` | ✅ |
| `D:\AAAai\大肥鱼工作站\ysm-ai-engine` | ✅ |
| `D:\AAAai\大肥鱼工作站\YSM模型\大肥鱼` | ✅ |
| `…\YSM模型\laffey_astra.bbmodel` | ✅ |
| `…\YSM模型\laffey_bride_v2` | ✅（含 6 个 `before_*` 回退点） |
| `D:\AAAai\大肥鱼工作站\YSM部件库` | ✗ 原不存在 → 已建空骨架 `parts/ thumbs/ index/ exports/` |

父目录 `D:\0CreaterMods\Github` **不是 git 仓库**（只是一堆工程的集合），故本工程暂未 `git init`。

## 源模型结构（大肥鱼）

- 包目录含 `base_main.bbmodel`（Blockbench **format_version 5.0 / bedrock / box_uv=false**）、`ysm.json`、
  `models\main.json`、`models\arm.json`、`textures\texture.png`（512² UV）、7 个动画文件、`avatar\cc.png`、sounds。
- `base_main.bbmodel`：263 组 + **1793 cube**，纹理 512×512。
- `ysm.json`：`height_scale=0.7`、`width_scale=0.7`、`free=true`、`spec=2`。

## P0 三件套（实测，供 ingest 直接引用）

| 组名 | cube | 世界尺寸（旋转后 AABB） | y 范围 | 备注 |
| --- | --- | --- | --- | --- |
| `hudiejie` | 26 | 3.59 × 4.71 × 2.94 | 28.07 – 32.78 | 胸位蝴蝶结 |
| `qunzi` | 138 | 13.75 × 9.98 × 11.52 | 16.13 – 26.10 | 拆 FrontSkirt 87 / MiddleSkirt 22（左右各 11）/ BackSkirt 29 |
| `RShoe` | 35 | 2.91 × 2.26 × 4.97 | 0.03 – 2.29 | `LShoe` 同尺寸，左右对称 |
| 全身 | 1793 | X −18.71…18.71 / Y −3.16…67.31 / Z −10.00…12.52 | — | 身体读到 y≈40（×0.7 → 1.75 格）；y>50 另有 219 cube = 备用/叠加件 |

## `.bbmodel` 读取的三个坑（已踩，写进工具）

1. **组名和旋转在 `groups[]`，层级在 `outliner`**；`groups[].children` 全为空数组，只走它必得 0 cube。
2. `outliner.children` 会混入**数组分片**和**裸 uuid 字符串**两种形态，遍历前要 `flatMap` 展开、按
   `typeof node === 'string' ? node : node.uuid` 取 id，否则叶子全部解析不到（表现为 cube 数 0）。
3. cube 用 `from/to` + `origin`（pivot）+ `rotation`；必须按 ZYX 欧拉**绕 pivot**旋转后再求世界 AABB。
   本工具两路独立计算一致（37.43 × 70.47 × 22.52），证明变换链正确；只读 `from/to` 会低估外扩。

## 待解（不阻塞 P0）

- CRAFT_STANDARD §8 校准表记大肥鱼 **1832 cube**，本机 `base_main.bbmodel` 实测 **1793**（差 39）。
  可能是标定跑在 `models\main.json`（Bedrock 导出，镜像展开后的 cube 更多），或模型在标定后有改动。
  P0 的 gate 按每个部件现算，不依赖这个总数，但 `quality` 报告要写清用的是哪个源文件。
