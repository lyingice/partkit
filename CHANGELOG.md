# Changelog

本项目的所有重要变更都记在这里。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-11-29

首个可用版本：部件层的「拆件 → 入库 → 装配 → 校验」闭环，以及配套的观察台、库工作台与 MCP 服务。

### 新增

- **部件入库管线**：从 YSM 模型（`ysm.json` + `models/main.json`）按骨骼子树切出部件，裁出只属于该部件的 UV 补丁，写几何 + 贴图 + 元数据。
  - `--exclude` 按子树剔除（素体需要减掉服装/头发/饰品）
  - `--maxY` 按高度切掉堆在头顶的备用模块
- **质检闸门**：每个部件入库前跑 craftAudit R1–R13，非零违规标黄并记录，不允许静默通过。
- **闭环验证**：拆件 → 装回目标副本 → 逐字节比对（pixel mismatch / 锚点漂移 / 质检增量 / 往返一致性）。
- **装配**：`fit.solve` 求挂点与轴向，`fit.transplant` 执行移植并返回像素差异数。
- **量产**：一次扫描多个包，几何指纹去重，单引擎复用；实测 46 件 / 98 秒。
- **观察台 Studio**：内嵌真实 ModelLab 视口的入库过程观察界面，事件流逐步可见（拆件 / UV / 质检 / 缩略图 / 写入）。
- **库工作台 Library**：分类 + 标签 + 搜索 + 卡片 + 检查器，支持导出、闭环验证、删除。
- **MCP 服务**：10 个工具（`library_search` / `library_get` / `library_preview` / `part_ingest` / `part_audit` / `fit_solve` / `fit_transplant` / `fit_verify` / `pack_export` / `license_check`），支持 streamable-http 与 stdio 两种传输。
- **许可守卫**：`redistribute: false` 的部件只能进本地个人包，导出时会自动附 `ATTRIBUTION.md` 并在清单里标注。

### 设计取舍

- **零移植复用几何引擎**：UV / 合并 / 审计一律走工作台既有实现，不写第二套，避免两套语义漂移。
- **不自动改写源模型**：所有操作在副本上进行，覆盖用户文件前先写 `.before_*` 备份三件套。
- **像素操作确定性**：同输入必须同字节，目标组之外 0 字节变化，移植 mismatch 必须为 0。
- **素体不是一根骨**：`body` 类别 = 整树减服装/头发/道具后再按高度切，详见 README。

### 已知限制

- 跨骨架装配（目标模型没有同名骨）尚未实现，`fit.solve` 只做同名/同链推导。
- 酒狐（wine_fox）系列没有人形素体：裸模不存在，衣服长在身体网格上。
- 17 件已入库部件带违规标记（hair 38 条 / bow 18 条 / dress 2 条），待人工裁定。
