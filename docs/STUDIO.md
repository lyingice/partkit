# partkit Studio —— 看 AI 怎么入库

给人类看的观察台：**不重写引擎**，中间那块就是真实的 ModelLab（`/lab/model-lab.html` 跑在同一页面里）。
所有几何操作由 headless 引擎执行，Studio 只把每一步的过程、产物和判定摆出来。

```powershell
node tools/studio.mjs        # → http://127.0.0.1:8791/
```

## 三栏在干什么

| 栏 | 内容 | 你能做什么 |
| --- | --- | --- |
| 左 · OUTLINER | 源模型 290 个骨，列表右侧 `自身cube/子树cube`（如 `hudiejie 10/26`、`qunzi 0/138`、`shangyifu 69/103`） | 点骨名 → 引擎里选中并高亮它；表单自动填「所选骨 / 挂点 / 部件 id」 |
| 中 · 引擎视口 | 真实 ModelLab（导出、审计、相机都是引擎原生的） | 顶部按钮：显示全部 / 特写所选 / 只看所选 / 引擎面板。引擎底部 JSON 抽屉已隐藏 |
| 右 · 入库 | 14 种逐步事件流 + UV 补丁预览 + 四视图缩略图 + craftAudit 结论 + 库列表 | 填 id/类别/标签/挂点 → 「开始入库」（可勾「仅演练」不落盘） |

## 事件流长什么样（一次真实演练）

```
start    job-mx1ke25m-qicu
read     读源模型 · main.json
subtree  找子树 · hudiejie
subtree  26 cube / 2 骨 · 祖先链 shangyifu>UpperBody>Upbody>AllBody>Root>XRoot>RxRoot>RRoot
uv       算 UV 补丁
patch    UV 0,1,74,74 → 补丁 74×73（图 148×146）        ← 同时显示补丁 PNG
engine   起引擎（headless ModelLab）
anchor   量锚点（源模型世界 AABB）
anchor   AABB y 28.07..32.78 · 源模型质检 0 违规
audit    部件单独质检（craftAudit R1–R13）
audit    部件质检：0 违规 ✔                              ← 非零就红字列出 code/bone
thumbs   出四视图缩略图
thumb    front / side / back / iso                      ← 缩略图依次贴出
write    （dry）不落盘
done     入库完成：bow_dfy_01_demo（26 cube，挂 shangyifu）
```

「仅演练」时缩略图落到 `_stage/<jobId>/thumbs/`，所以过程能看全但库里不会多出东西。

## 接口（Studio 自己用，也可被脚本直接调）

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/state` | 源列表 / 库部件数 / 源 cube 数 |
| GET | `/api/bones` | 骨树（含自身与子树 cube 数） |
| GET | `/api/subtree?group=` | 某骨的子树名单 + 祖先链 + 缺失检查 |
| POST | `/api/ingest` | 起入库任务 → `{jobId}` |
| GET | `/api/jobs/:id/stream` | SSE 事件流（支持后连接重放） |
| GET | `/api/parts` · `/api/part/:id` | 库列表 / 单件完整包 |

## 已知粗糙处（等你指方向）

1. 视口机位固定为全身（目标 `[0,20,0]`、距离 70），头部会被裁一点；这是为了同时看到脚和胸口的部件。要不要按「骨骼高度百分比」自动取景？
2. 源模型里堆在上方/两侧的**备用模块**（替换发型/配件）仍会飘在画面里，目前无法自动识别隐藏，需要人工指定隐藏骨清单。
3. 缩略图按 `view()` 自动取景，蝴蝶结这类小件在图上偏小（缩略图条里看着更小）。
4. 入库的 UV 补丁按子树 UV 的 **bbox** 裁，不是紧凑打包 —— 补丁里会带少量别的部件像素。
5. 「只看所选」会保留祖先骨（引擎里父骨隐藏会连带子骨），所以会顺带看到衣服/身体。
