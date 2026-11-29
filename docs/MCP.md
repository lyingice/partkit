# MCP 服务

`tools/mcp.mjs` 把部件库暴露成标准 MCP 服务，让**任意对话里的 AI** 能检索、装配、验证部件，而不是从头建模。

- 协议：JSON-RPC 2.0（MCP），`initialize` 返回协议版本 `2025-06-18`
- 传输：`streamable-http`（默认，`http://127.0.0.1:8790/parts`）或 `stdio`（`--stdio`）
- 工具名符合 MCP 规范 `[a-zA-Z0-9_-]`：对外是 `library_search`，内部仍写作 `library.search`（调用两种都认）

## 工具

| 工具 | 标题 | 说明 |
| --- | --- | --- |
| `library_search` | 检索部件 | 按类别/标签检索预制 YSM 部件，返回摘要与缩略图路径。 |
| `library_get` | 取部件包 | 按 id 取完整部件包：几何、UV 补丁、锚点、fit 建议、许可。 |
| `library_preview` | 看缩略图 | 返回部件缩略图（front / side / back / iso）。 |
| `part_ingest` | 入库拆件 | 从源包拆出子树入库（拆分 → UV 补丁 → craftAudit → 锚点 → 缩略图 → 索引）。 |
| `part_audit` | 工艺审计 | 对部件几何跑 craftAudit R1–R13，返回违规清单（含 bone / cube 定位）。 |
| `fit_solve` | 算装配参数 | 按锚点给出 attachTo / 比例 / 镜像建议，并检查目标骨架是否具备所需骨骼。 |
| `fit_transplant` | 装配部件 | 把部件装进目标模型副本（packUV + 像素搬运），返回 transplant 报告；**不修改源模型**。 |
| `fit_verify` | 装配校验 | 跑完整闭环闸门：拆件 → 装回 → 像素 / 锚点 / 质检 / 往返。 |
| `pack_export` | 导出包（许可守卫） | 导出本地包 + 署名清单；`redistribute=false` 的部件拒绝生成可再分发包。 |
| `license_check` | 许可判定 | 判定部件是否可再分发，以及可装配到哪些包。 |

## 自检

```powershell
npm run mcp:test          # 协议 + 只读工具
npm run mcp:test -- --heavy   # 追加 transplant / export / verify
```

自检覆盖：`initialize` → `tools/list` → 检索 → 取包 → 移植（mismatch 必须为 0）→ 许可守卫导出 → 闭环验证。

## 接入客户端

**stdio（推荐，客户端管生命周期）**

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

**streamable-http（服务需常驻）**

```yaml
- insert:
    - id: mcp-partkit
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: partkit
        transport: streamable-http
        url: "http://127.0.0.1:8790/parts"
        toolCallTimeoutMs: 120000
        failOnStartupError: false
```

`toolCallTimeoutMs` 给到 120 秒，是因为 `fit_verify` / `part_ingest` 要驱动无头浏览器跑完整闭环（约 40 秒）。

## 行为约定

- 所有写操作都落在**副本**上：源模型只读，`transplant` 的输出写到 `_stage/`，验证产物写到 `work/`。
- 返回体里带 `pixelMismatches` / `anchorDrift` / `craftAuditDelta` 等数值，调用方可以据此判断是否放行，不需要"看起来对"。
- 未注册到客户端时，直接用 HTTP 也能调：`POST http://127.0.0.1:8790/parts`，`GET /health` 看存活。
