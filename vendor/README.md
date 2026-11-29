# vendor/

`model-lab.html` 是几何 / UV / 审计引擎的**构建产物副本**（单文件，~900 KB，内含 three.js）。

## 为什么要放一份在这里

partkit 的定位是复用工作台引擎、不重写第二套实现（见 PROJECT.md §2「零移植」）。
引擎产物原本在工作区外，直接引用会让仓库离开那台机器就跑不起来；所以放一份副本进来，`tools/studio.mjs` 优先从 `vendor/` 出 `/lab/*`，找不到才回落到 `config` 里的工作台路径。

## 改了什么

只有三处颜色常量，为了让视口配色贴合界面主题（中性灰而非原来的蓝灰）：

| 位置 | 原值 | 现值 |
| --- | --- | --- |
| 地面网格 | `GridHelper(64, 64, 0x3d5872, 0x1b2836)` | `0x5a5a5a / 0x3a3a3a` |
| 半球光 | `HemisphereLight(0xdcecff, 0x1a2430, 0.98)` | `0xeeeeee / 0x3c3c3c` |
| 补光 | `DirectionalLight(0x93b8ff, 0.38)` | `0xdcdcdc, 0.34` |

改由 `tools/patch-engine.mjs` 完成（幂等，`--check` 可先看命中数）。**引擎升级后重跑一次**即可重新打上。

几何、UV、审计的 JS 逻辑一行未改。

## 许可

- `model-lab.html` 内的 three.js：MIT，© 2010-2024 three.js authors。
- 其余为本项目作者自己的引擎产物。
- 模型与贴图**不在**本目录，也不在本仓库内分发。
