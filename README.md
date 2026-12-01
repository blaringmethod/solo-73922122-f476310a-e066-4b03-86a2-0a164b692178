# 资料表双稿校样页

两份 JSON 排版稿（同一批数据、可能调整了行/列顺序）并排校对的单页工具。
数据行、数据列带**稳定编号**；上方列表头与左侧行表头各两层，表头区与数据区都允许矩形合并。
在数据区按方向键可一次跨越合并格，朗读“行表头（外→内）→ 列表头（外→内）→ 格值”，并通过 `aria-live` 播报；
换稿或替换当前稿时按落点的行/列稳定编号续读。JSON 解析与校验在 Web Worker 中进行，等待期间页面仍可导航与换稿。

技术栈：Vite 6 + TypeScript 5（严格模式）+ 原生 DOM，无运行时框架；测试用 Vitest（含 jsdom 端到端用例）。

## 启动

### Docker Compose（交付方式）

```bash
docker compose up -d --build
# 打开 http://localhost:8080
docker compose logs -f
docker compose down
```

镜像为多阶段构建：node:22-alpine 内 `npm ci && npm run build` 产出 `dist/`，再由 nginx:1.27-alpine 托管静态资源（含 SPA 回退）。

### 本地开发

```bash
npm ci
npm run dev        # 开发服务器
npm test           # 47 个单测/DOM 用例
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 本地静态托管 dist/（端口 8080）
```

## 操作

1. 把两份 JSON 分别粘进“稿件 A / 稿件 B”文本框，点“载入 / 替换”。
   解析与全量校验在 Web Worker 中进行，各栏分别显示“正在解析并校验”的等待状态；
   等待期间方向键仍可继续读当前稿，也可切换到另一份已载入的稿件。
   同一栏再次提交时，只有**最近一次提交**的结果能换稿或更新提示；另一栏的等待不受影响。
   两栏同时等待**同一段 JSON 原文**时共享同一次解析/校验（结果返回前按原文去重）。
2. 数据格聚焦后用 `↑ ↓ ← →`（或上方按钮）移动：落点按**合并前的单格** `(rowId, colId)` 记录；
   按方向键时沿落点所在行/列，跳到**当前所属合并矩形之外的第一格**（仍按单格落点），到边界无格则不动。
3. 落点编号与读屏文案实时显示在“当前落点与读屏文案”面板；完整句子写入 `aria-live=polite` 区域，
   载入失败/拒绝切换等告警写入 `aria-live=assertive` 区域。
4. “切到稿件 X 续读”或替换当前稿：按**结果返回那一刻**落点的行、列稳定编号在新稿定位。
   - 新稿缺对应行/列编号：**拒绝替换/切换，提示原因，保留该栏旧稿、当前活动栏与原落点**。
   - 新稿布局存在空洞、矩形重叠、越界、编号重复等：解析失败，**该栏旧稿、当前活动栏与落点不变**，逐条列出原因。

## JSON 排版稿结构

```jsonc
{
  "name": "稿件名",
  "rowCount": 4,
  "colCount": 4,
  "rowIds": ["r1", "r2"],          // 数据行稳定编号，长度 = rowCount，不可重复
  "colIds": ["Q1", "Q2"],          // 数据列稳定编号，长度 = colCount，不可重复
  "columnHeaders": [               // 上方两层列表头
    { "id": "ch-east", "text": "东区", "layer": 0, "start": 0, "span": 2 },
    { "id": "ch-q1", "text": "一季度", "layer": 1, "start": 0 },
    { "id": "ch-big", "text": "纵贯", "layer": 0, "start": 3, "layerSpan": 2 }
  ],
  "rowHeaders": [                  // 左侧两层行表头，字段含义同上，start 沿数据行方向
    { "id": "rh-food", "text": "食品类", "layer": 0, "start": 0, "span": 2 },
    { "id": "rh-r1", "text": "坚果", "layer": 1, "start": 0 }
  ],
  "cells": [                       // 数据单元格，坐标用稳定编号
    { "rowId": "r1", "colId": "Q1", "value": "10" },
    { "rowId": "r3", "colId": "Q1", "value": "半年合并", "width": 2 },
    { "rowId": "a",  "colId": "x",  "value": "纵向合并", "height": 2 }
  ]
}
```

字段约定：

- 表头 `layer`：`0` 外层、`1` 内层；`start` 为沿对应轴的起点（从 0 开始）；`span` 沿轴跨度，默认 1；
  `layerSpan` 跨层数，默认 1（用于跨两层合并的表头，渲染为 `rowspan`）。
- 数据格 `width`/`height` 默认 1，大于 1 即合并矩形；`rowId+colId` 是矩形**锚定单格**，
  矩形覆盖的每个单格都能解析到该格。落点永远记录单格，不要求落在锚点上。
- `value` 支持字符串/数字/布尔/空值（`null` 朗读为“（空）”，布尔转“是/否”）。
- 表头 `id` 与单元格 `id` 可省略，省略时自动生成；显式提供时同区不可重复，用于“同一表头只读一次”的去重。

校验规则（任一不满足即拒绝载入，并汇总所有可定位原因）：行列计数为正整数；稳定编号非空、不重复、长度匹配；
表头与数据格不越界；两层表头区、整个数据区无空洞、无矩形重叠；数据格 `rowId/colId` 必须存在于编号表。

## 目录与实现要点

```
src/
  types.ts        领域类型（原稿/规整布局/落点/朗读/校样状态/等待提交）
  parse.ts        JSON 解析与全量校验：编号、越界、空洞、重叠，构建 cellAt 与两层表头网格
  parse.worker.ts Web Worker 入口：JSON.parse + parseDraft 都在线程内完成
  parse-client.ts 解析器抽象：Worker 实现、同原文并发去重（DedupeParser）、无 Worker 时的异步退化
  navigate.ts     合并格方向键跳转、表头路径（外→内、同 id 去重）、朗读句拼装
  store.ts        纯函数状态机：提交（beginLoad）与结算（settleLoad）分离，按槽位令牌丢弃过期结果
  app.ts          DOM 渲染（两层表头、rowspan/colspan、落点高亮）、事件、aria-live
tests/            逻辑用例 + jsdom 端到端用例（含异步等待/交错/去重）
samples/          可直接粘贴的示例稿（含重排稿、空洞坏稿、重叠坏稿）
```

读屏顺序固定为：行表头（外层→内层，同一表头单元格只出现一次）→ 列表头（同规则）→ 格值，中文逗号连接。
合并矩形内不同单格落点共享格值，但各自的行/列表头按落点所在行列分别读取。

## 验证

- `npm test`：5 个文件 47 用例全绿。解析校验（空洞/重叠/越界/编号）、横向与纵向合并格的进出、
  跨层表头去重朗读、换稿按编号续读、缺编号拒绝并留原稿、坏 JSON 不覆盖；
  异步场景用可控解析器逐一驱动：每栏独立等待态、等待中方向键与换栏、同栏旧结果被丢弃、
  另一栏结算不影响本栏等待、同原文并发只解析一次、结果返回时按当刻落点续读；
  以及 jsdom 下真实点击/键盘/`aria-live` 播报。
- `npm run build`：`tsc --noEmit` 严格类型检查通过，Vite 构建成功，产物含独立的
  `assets/parse.worker-*.js`（Worker 以 module worker 方式打包）。
- 浏览器实测（Chromium 131 headless + 生产产物，23 项断言全过）：9.5MB / 1 万格稿件点击提交仅约 20ms，
  A 栏立即进入等待而 B 栏状态不变；等待期间方向键处理 0.3–11ms 并读到新落点，可切到 B 稿续读；
  大稿结果返回后只更新 A 栏、活动栏仍是 B；同栏连发「慢稿 + 空洞坏稿」时慢稿结果被丢弃，
  提示停在空洞原因；两栏同时粘贴同一 9.5MB 原文只向 Worker 投递一次解析；替换结果按返回时落点续读；
  缺列编号替换被拒绝且旧稿/活动栏/落点不变；无未捕获页面错误。
- 生产产物经 `vite preview` 托管，`/`、JS/CSS 与 worker 资源均返回 200（worker 为 `text/javascript`）。
- 受限沙箱中 Vitest 默认 worker 池回收会栈溢出，已固定 `pool: 'vmThreads'`（见 `vite.config.ts`），不影响断言。

## 余项

- 本机未安装 Docker，`docker compose build/up` 未在当前环境实跑；Dockerfile 为标准多阶段静态构建，
  已用等价的静态托管方式验证产物（含 worker 资源）可正常访问，请在有 Docker 的环境执行一次
  `docker compose up -d --build` 复核。
- 解析已移出主线程，但超大稿件的**首次渲染**仍在主线程：万格以上表格会整表重绘，
  虚拟滚动未实现。另：向 `<textarea>` 写入数 MB 单行文本时，Chromium 的同步文本排布约需 3 秒，
  这是粘贴/输入框本身的成本，与解析无关；实际粘贴多行 JSON 时通常更轻，仍建议超大稿分成多行。
- jsdom 无 Worker，单测覆盖的是注入解析器与去重逻辑；Worker 真实路径已由上述 Chromium 实测确认
  （`Worker` 实例指向 `assets/parse.worker-*.js`，解析请求只发一次）。
- 暂未做拖拽/触屏手势导航与撤销重做；读屏文案为固定中文模板，未做多语言与可配置分隔符。
