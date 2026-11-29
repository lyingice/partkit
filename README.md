# partkit

**YSM 部件库** —— 把整模型拆成可搜索、可装配、可验证的部件，让 AI 在装配而不是在建模。

[![Node](https://img.shields.io/badge/node-%E2%89%A522.5-4c9a2a)](package.json)
[![License](https://img.shields.io/badge/license-MIT-4c9a2a)](LICENSE)
[![MCP](https://img.shields.io/badge/MCP-10%20tools-4c9a2a)](docs/MCP.md)

![部件库](docs/img/library.png)

---

## 它解决什么问题

用 AI 直接生成 YSM 模型，木桶的短板从来不是"能不能生成方块"，而是**一致性**：

- 头发每次重做都会变样，眼睛的结构每次都不一样，蝴蝶结的系法前后对不上；
- 生成出来的东西没有可信的质量基线，错在哪要靠人一眼一眼看；
- 同一件衣服想换到另一个角色身上，等于全部重来。

真正的浪费不是"不会建"，而是**同一个部件被反复建**。partkit 的做法是把这件事倒过来：

> 先有一批**经过校验的部件**，AI 的工作变成**检索 → 取用 → 装配 → 验证**。

模型不再从零生成，而是像搭积木一样拼；拼错了有闸门拦住，拼对了可以逐字节验证。

---

## 三个东西，各管一层

| | 是什么 | 解决什么 |
| --- | --- | --- |
| **Studio** `studio.html` | 入库过程观察台，内嵌真实几何引擎视口 | 人看着 AI 怎么拆件，随时叫停、改参数 |
| **Library** `library.html` | 部件库工作台（分类 / 标签 / 搜索 / 卡片 / 检查器） | 找到、比较、验证、导出部件 |
| **MCP** `tools/mcp.mjs` | 10 个工具的 MCP 服务 | 让**任意对话**里的 AI 直接检索与装配 |

三个东西共享同一个库：`parts/<id>/`（几何 + 贴图 + 元数据）+ `index/parts.sqlite`（索引）。

---

## 快速开始

**前提**：Node ≥ 22.5（用内置 `node:sqlite`，无原生依赖）；一个可用的 Chromium/Edge（引擎跑在无头浏览器里）。

```powershell
# 1. 配置本机路径（paths.json 不进版本库，含绝对路径）
Copy-Item config/paths.example.json config/paths.json
#    然后改里面的 workbench / library.root / scanRoots

# 2. 起库工作台（含 Studio）
npm run studio        # → http://127.0.0.1:8791/library.html

# 3. 起 MCP（二选一）
npm run mcp           # streamable-http → http://127.0.0.1:8790/parts
npm run mcp:stdio     # stdio，交给 MCP 客户端按需拉起
```

| 命令 | 作用 |
| --- | --- |
| `npm run studio` | 库工作台 + 观察台（8791） |
| `npm run mcp` / `mcp:stdio` | MCP 服务（HTTP / stdio） |
| `npm run mcp:test` | MCP 端到端自检（`--heavy` 跑移植与导出） |
| `npm run batch -- --root=<目录>` | 批量入库（几何指纹去重，单引擎复用） |
| `npm run scan -- --root=<目录>` | 只扫描候选，不入库 |
| `npm run verify -- --id=<部件>` | 闭环验证单个部件 |
| `npm run ingest -- --group=<骨> --id=<部件> --category=<类别>` | 单个部件入库 |
| `npm run patch-engine` | 给引擎产物重打配色补丁（引擎升级后运行） |

> 路径也可以用环境变量覆盖：`PARTKIT_LIBRARY`、`PARTKIT_WORKBENCH`。

---

## 部件库现状

47 件部件，来自 37 个模型包（官方 builtin 27 + 自定义 10），全部仅本地：

| 类别 | 件数 | cube | 违规 |
| --- | --- | --- | --- |
| `eyes` | 15 | 358 | 0 |
| `hair` | 12 | 1,342 | 38 |
| `bow` | 10 | 160 | 18 |
| `dress` | 7 | 298 | 2 |
| `shoe` | 2 | 70 | 0 |
| `body`（素体） | 1 | 665 | 1 |
| **合计** | **47** | **2,893** | **59** |

量产实测：**46 件 / 98 秒**（单引擎复用 + 几何指纹去重，自动剔掉 alex/steve/default_boy 这类同几何包）。

---

## 管线

```
源模型 (ysm.json + models/main.json + textures/*.png)
   │
   ├─ 1. 找子树        按骨骼名取子树，记录祖先链（父骨旋转会带走子树）
   ├─ 2. 收 UV         把用到的 UV 矩形收成一张补丁（512 UV 空间 → 1024 PNG）
   ├─ 3. 裁贴图        只保留补丁覆盖到的像素，四周留安全边
   ├─ 4. 质检          craftAudit R1–R13，非零违规 → 标黄 + 记录
   ├─ 5. 拍缩略图      引擎四视图，关网格、按 alpha 收紧
   └─ 6. 写部件        parts/<id>/{geometry,texture,part.json} + SQLite 索引
                          │
                          ├─ 装配：fit.solve → fit.transplant → 逐字节比对
                          └─ 闭环：拆件 → 装回副本 → pixel mismatch 必须为 0
```

**素体不是一根骨**：`body` 类别 = 整树 − 服装/头发/鞋袜/道具 − 按高度切掉堆在头顶的备用模块。
两个坑写进 README：`--exclude` 不能剔 `xz`（袖装里那是手臂本体）、`--maxY` 必须切（模型把替换嘴/手堆在 y 43–67）。

---

## 质量闸门

每个部件入库前必须全部通过，任何一条非零都会被标黄等人工裁定：

| 闸门 | 判据 |
| --- | --- |
| 像素一致 | 移植后目标组之外 **0 字节变化**，目标组内 mismatch **= 0** |
| 锚点 | 世界坐标漂移 ≤ 1e-6 |
| 质检增量 | 移植后目标模型的 craftAudit 违规数不增加 |
| 往返一致 | canonical 往返 0 差异，Bedrock 往返字节相同，bbmodel 本部件 0 差异 |
| 确定性 | 同输入必须同字节（禁止任何"看起来差不多"的随机路径） |

标定基线：大肥鱼 1832 cube = 0 违规；laffey_astra 1020 cube = 99 违规（说明闸门真的会拦东西）。

---

## MCP

10 个工具，工具名符合 MCP 规范（`[a-zA-Z0-9_-]`）：

| 工具 | 作用 |
| --- | --- |
| `library_search` | 按类别 / 标签 / 关键词检索部件 |
| `library_get` | 取单个部件的完整元数据与几何摘要 |
| `library_preview` | 取四视图缩略图路径 |
| `part_ingest` | 从一个模型里拆出部件并入库 |
| `part_audit` | 对任意模型/子树跑 craftAudit |
| `fit_solve` | 求挂点、轴向、是否需要重新绑定 |
| `fit_transplant` | 把部件移植进目标模型（返回像素差异数） |
| `fit_verify` | 跑闭环验证并返回闸门明细 |
| `pack_export` | 导出资源包（受许可守卫） |
| `license_check` | 校验部件许可与可再分发性 |

接进 DSH / 任意 MCP 客户端：

```yaml
- insert:
    - id: mcp-partkit
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: partkit
        transport: stdio
        command: "node"
        args: ["<path>/partkit/tools/mcp.mjs", "--stdio"]
        toolCallTimeoutMs: 120000
        failOnStartupError: false
```

工具会显示为 `mcp__partkit__library_search` 这种。HTTP 方式把 `transport` 换成 `streamable-http` + `url: http://127.0.0.1:8790/parts`。

---

## 目录

```
partkit/
├─ app/            前端：studio.html / library.html / skin-ore.css / engine-skin.css
├─ config/         paths.example.json（paths.json 本机自用，不进库）
├─ docs/           PREMISES / P0-REPORT / STUDIO / LIBRARY / MCP
├─ tools/          管线、服务、CLI
├─ vendor/         引擎产物副本（见 vendor/README.md）
├─ PROJECT.md      项目书（需求与红线的原始来源）
└─ CHANGELOG.md
```

---

## 设计取舍

- **零移植复用引擎**：UV / 合并 / 审计一律走既有实现，不写第二套，避免两套语义漂移。
- **不动源模型**：所有操作在副本上做，覆盖用户文件前先写 `.before_*`（json + png + bbmodel）备份。
- **像素操作确定性**：禁止任何会引入随机性的画法（Blockbench 的 `paint_with_brush` 实测 49–96% 像素错误，本项目不用）。
- **许可守卫**：`redistribute: false` 的部件只能进本地个人包，导出必附 `ATTRIBUTION.md`。
- **人做终判**：每一阶段交付同机位前后对比 + 四视图 + 特写，视觉接受由人给。

## 已知限制

- 跨骨架装配未实现：`fit.solve` 只做同名骨/同链推导，目标缺同名骨时不做重绑定。
- 酒狐（wine_fox）没有人形素体：裸模不存在，衣服是长在身体网格上的。
- 17 件部件带违规标记（hair 38 / bow 18 / dress 2），待人工裁定。

---

## 许可

代码 MIT（见 [LICENSE](LICENSE)）。**模型与贴图不在本仓库内分发**——部件库里的每一件都带自己的许可元数据，
`redistribute: false` 的部件只允许进本地个人包。
`vendor/model-lab.html` 内含 three.js（MIT）。

## 致谢

- [three.js](https://threejs.org/) —— 引擎渲染
- [moonlight0XD/ysm-model-manager](https://github.com/moonlight0XD/ysm-model-manager) —— 模型级管理（仓库 / 多实例安装 / 缩略图），与本项目是互补关系，见 `config/paths.example.json` 的 `scanRoots.ysm_repo`
