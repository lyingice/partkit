# 项目书：YSM 部件库 + MCP（parts-lab）
> 目标：做一个 Tauri + HTML 桌面软件 + MCP 服务，存储**预制 YSM 部件**（蝴蝶结/发型/裙/鞋/饰边…），
> 供 AI 通过 MCP 检索、取件、装配、校验，而不是让 AI 从零建模。
> 人类负责收集素材与策展验收；AI 负责装配与校验；检查器负责质量闸门。
> 本文件是开工唯一输入。先读完 §0 证据与 §1 约束，再按 §6 路线图执行。

## 0. 立项依据（已实证，勿重复验证）
- AI **复用/移植强**：跨模型移植（头发/脸/刘海/裙/后发帽/整套女仆装）6 次全部像素级 0 差异成功。
- AI **从零造型弱**：程序化建的婚鞋/裙被视觉判退；工艺检查器拦下"轮廓连续但无饰件层"等失败模式。
- 结论：把造型审美前置到人类策展的素材库，AI 只做装配+校验。Blockbench MCP 有操作能力但**没有带语义的部件资产层**——本项目补这一层。
- 核心难点不是 Tauri 壳，而是：**部件兼容性元数据（锚点/比例/UV 补丁/镜像）**、**入库质检**、**许可管制**。

## 1. 硬约束（违反即返工）
1. 不修改任何源模型 originals（大肥鱼 / laffey_astra / 任何收集来的包）。所有操作在副本/库内。
2. 覆盖用户文件前写 `.before_*` 三件套备份（json/png/bbmodel）。
3. 许可：YSM 素材普遍 cc 署名+禁二次分发。库必须存许可元数据；`redistribute=false` 的部件只允许装配进**本地个人包**并自动附署名清单；禁止导出可再分发库包。
4. 像素操作必须确定性+可校验：同输入同字节；组外逐字节 0 改动；移植 mismatch=0。
   **不要用 Blockbench MCP 的 paint_with_brush 做精确改色**（它是 strokes 语义、坐标空间/模式门控不可靠，实测落错率 49–96%）；像素级改色走确定性绘制管线；Blockbench MCP 只用于交互预览/截图/动画。
5. 每个部件入库前过工艺检查器 R1–R13（§4），非零违规拒收或标黄待人工裁决。
6. 视觉验收权在人类：每阶段交付同机位前后对比图 + 四视图 + 特写，等判退再继续。
7. 截图/预览默认带右侧检查栏并选中相关骨骼（用户 standing 要求）。

## 2. 本机资产与工具链（直接复用，勿重建）
- 源工作台（引擎与管线所在，只读复用）：
  `C:\Users\12501\.zcode\workspace\draft-9912304d-66eb-4124-971b-4bc91a7bf98d`
  - `model-lab.html`（构建产物，含全部 ops）；`src/js/25-ops.js`（mirror/array/taper/slice/audit/**craftAudit**/diff/packUV/blit/verifyBlit/recolorPixels/palette）
  - `src/js/40-main.js` API：`ModelLab.import/export/addTexture/transplant/packUV/recolor/palette/audit/craftAudit/bounds/remove/setVisible/stats/help`
  - 复用脚本：`scripts/lib_build.mjs`（bedrock helper/FreePacker/faceRects/mirrored/removeSubtree）、`lib_png.mjs`（decode/encode）、`lib_paint.mjs`（确定性色阶绘制）、`lib_mcp.mjs`（MCP streamable-HTTP 客户端）、`preview_model.mjs`（四视图/界面截图，参数必须 `--key=value` 形式）、`craft_audit_run.mjs`、`test_ops.mjs`（77 项不变量测试）
  - 工艺规范：`CRAFT_STANDARD.md`（v1.3，R1–R13 + 分部件配方 + 校准表）——**作为每次建模/装配会话的开局约束输入**
- 渲染/验收 sidecar：`D:\AAAai\大肥鱼工作站\ysm-ai-engine`（CLI：`ysm-analyze / ysm-render(clay|turnaround|closeups|overlay|poses|skeleton) / ysm-validate / ysm-package`；overlay 做 50/50 对齐闸门）
- 素材源（只读）：`D:\AAAai\大肥鱼工作站\YSM模型\大肥鱼\`、`laffey_astra.bbmodel`、`laffey_bride_v2\`（含多级 before_* 回退点）
- 库目标目录：`D:\AAAai\大肥鱼工作站\YSM部件库\`（SQLite 索引 + 部件包 + 缩略图）
- Blockbench MCP（可选交互补充）：`http://localhost:3000/bb-mcp`（streamable HTTP；**会话级连接缓存**：开会话前 Blockbench 必须先启动，否则整会话探针失败不重试）
- 工具链已验证：cargo 1.99 / rustc 1.99 / Node 24 / WebView2 158 / @tauri-apps/cli 2.13
- 坐标约定：Bedrock `+Y` 上、`-Z`  front、`+X` 角色左；欧拉 ZYX；cube 旋转绕自身 pivot；
  **身体 cube 普遍自带旋转**→量外扩/锚点必须用旋转后世界 AABB（raw origin+size 会低估）； UV 全模型 per-face dict、整数坐标、镜像负 uv_size；512 UV / 1024 PNG = ×2 落像素；
  **浮点像素下标写 Buffer 会被静默丢弃**→绘制矩形必须整数。

## 3. 架构
```
Tauri v2 (Rust)
  ├─ window / fs / SQLite(rusqlite) 索引 / 缩略图存储 / 许可守卫
  ├─ rmcp streamable-HTTP MCP server: http://localhost:<PORT>/parts
  │     tool call → Tauri command → webview.eval("ModelLab.…") → report 回传
  ├─ webview 前端 = 复用 model-lab.html（不重写引擎）
  └─ ingest CLI (Node sidecar, 复用 scripts/lib_*) ：拆分→锚点→UV补丁→craftAudit→缩略图→入库
```
- 几何引擎零移植：MCP tool 经 `AppHandle` → 主窗口 `eval(JS)` → event+oneshot 回传（异步 tool）。
- 缩略图：webview 离屏四视图 → PNG；备选 ysm_engine 软件渲染。
- P0 允许先以 Node sidecar MCP + headless Chrome 跑通闭环，再包 Tauri（P1）；闭环测试是 P1 验收前提。

## 4. 部件包 schema 与入库质检
```json
{ "id":"bow_maid_01", "category":"bow|hair|skirt|shoe|trim|sleeve|sock|accessory",
  "tags":["maid","navy","gold-trim"],
  "source":{"model":"大肥鱼","author":"cc","license":"cc-by-nc-nd","redistribute":false},
  "skeleton":{"attachTo":"UpperBody","requiredBones":["UpperBody"],
              "anchors":{"chestTop":[0,32.5,-1.3]}},
  "geometry":{"bedrockSubtree":{}},
  "uv":{"rects":[],"atlasPatch":"bow_01.png","uvSpace":512},
  "fit":{"scale":1.0,"mirror":"x","retint":null},
  "quality":{"craftAuditIssues":0,"pixelVerifyMismatch":0},
  "thumbs":["front.png","side.png","back.png","iso.png"] }
```
入库 gate = `ModelLab.craftAudit()`（R1–R13，阈值摘要）：
- R1 裸露阶梯：≥3 零旋转叠板前缘递退≥0.3 且无 rotX/rz≥15° 帽片覆盖 = 违规
- R2 环片重叠≥30%、间隙>0.2 违规（rotX≥45° 折边带豁免）
- R3 裙/袖壳厚≥0.6（成片≥8 才判；包边条/折边豁免）
- R4 跟-底 z 间隙≤0.5（鞋底区=低层 cube 并集）；R5 结≥2 层单片≤0.4 / 花≥6 瓣≤0.4
- R6 trim≥2 薄板；R7 褶边≥2 排且≤0.2；R8 鞋小件≥3 类且旋转率≥50%
- R9 服装整树 trim 板≥2 + 褶边≥2 排（饰件必须是几何层）；R10 薄壳占比≤75%
- R12 长发束旋转率≥60%（分段链）；R13 主发团(≥30cube)头带 Z 跨度≥1.5
校准基线：大肥鱼 1832cube=0 违规；astra 1020cube=99；任何新素材入库先跑，报告存 `quality`。

## 5. MCP 工具面（10 个）
| tool | 入参 | 出参 |
| --- | --- | --- |
| library.search | category/tags/style/limit | 部件摘要+缩略图路径 |
| library.get | id | 完整部件包（geometry+uv patch+fit+license） |
| library.preview | id, view | PNG |
| part.ingest | 源包路径, 组名列表 | 拆分结果+锚点+质检报告（gate 非零拒收） |
| part.audit | id 或 geometry | R1–R13 违规清单(bone/cube 定位) |
| fit.solve | partId, 目标模型 | 建议 scale/attachTo/镜像（锚点对齐） |
| fit.transplant | partId, 目标, attachTo, scale | transplant report（pack+blit） |
| fit.verify | 目标 | pixelMismatch + bedrock↔bbmodel 往返差异 + craftAudit |
| pack.export | 目标, outDir | 许可守卫后的包+署名清单 |
| license.check | partId[] | 可再分发/仅本地 判定 |

## 6. 路线图与验收
- **P0（闭环验证，Node sidecar）**：起 MCP；从大肥鱼拆 3 示例部件（hudiejie 蝴蝶结 / 女仆裙 qunzi 子树 / RShoe 鞋）；
  验收：`search→get→fit.transplant→fit.verify` 全链 mismatch=0、往返 0 差异、craftAudit 目标新增 0 违规。
- **P1（Tauri 壳）**：`npm create tauri-app@latest parts-lab -- --template vanilla-ts`；
  `tauri.conf.json` `build.frontendDist` 指向 ModelLab 产物；窗口 1400×1000；fs scope 限库目录；
  Rust：`tauri::Builder`+invoke_handler+setup spawn rmcp；State=SQLite+库路径；webview eval 桥。
  验收：P0 闭环在 Tauri 内复跑通过 + 桌面 UI 能浏览/预览部件。
- **P2（ingest UI + gate + 许可元数据）**：拖入 YSM 包→选组→自动锚点/UV 补丁/质检/缩略图→入库；验收：astra 源被 gate 拦（99 违规）而大肥鱼源 0 违规入库。
- **P3（fit solver）**：锚点自动比例/挂点/镜像/换色（head-top 对齐等已有先例）；验收：跨骨架部件装配后 overlay 误差≤0.3u。
- **P4（导出守卫+策展工具）**：许可管制+署名清单+标签/批量验收 UI。
- 分工：人类=收集/拆件确认/标签/许可确认/视觉判退；AI=壳/桥/MCP/ingest/fit/gate/装配。

## 7. 风险与对策
- 兼容性失败 → fit 元数据强制必填 + fit.solve 先算后装 + verify 闸门
- 版权事故 → license 元数据必填、export 守卫、默认 redistribute=false
- 质量方差 → ingest gate + 人工标黄裁决 + 校准基线回归（每次改检查器跑三模型对照）
- 执行者不守工艺 → 本文件 §1 + CRAFT_STANDARD.md 作为开局输入；验收第 5 步跑 craftAudit 清零才打包
- MCP 状态门控/会话缓存 → 服务先于会话启动；精确像素不走笔刷走确定性管线

## 8. 开工指令
1. 读本文件 + 源工作台 CRAFT_STANDARD.md。
2. 建库目录与 parts-lab 工程（新工作区），复用 §2 资产路径（只读）。
3. 先 P0 闭环并交付对比图给人类验收；通过后再 P1。
4. 任何覆盖/导出前备份+许可检查；任何交付附四视图+特写+界面图（右栏选中相关骨）。
