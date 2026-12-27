# 电子病历系统 v2 — 本地部署版

AI 驱动的电子病历系统，内置 **19 种病历文书**（3 大类，支持自定义扩展）、多模型 AI 接入、SQLite 本地持久化，可完全离线运行。

> **初次使用？** 面向临床医生的零基础操作指南请查看：[临床医生使用手册（病历书写版）](summarize%20log/%E4%B8%B4%E5%BA%8A%E5%8C%BB%E7%94%9F%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C-%E7%97%85%E5%8E%86%E4%B9%A6%E5%86%99%E7%89%88.md)——涵盖 5 分钟上手流程、全部按钮说明、功能联动关系、常见场景与 FAQ。

---

## 快速开始

> 需 Node.js 18+（Windows 安装包方式除外）。首次运行自动创建 `data/emr-local.db`，无需手动配置。

### Windows

**方式 1：桌面安装包（.exe，免 Node.js）**

从 [Releases 页面](https://github.com/liqi3333/emr-local-v2/releases) 下载 `EMR-Local-Setup-*.exe` 安装，完成后双击桌面「电子病历工作台」启动。发布 `v*` 标签时由 GitHub Actions 自动构建。

**方式 2：双击 `start.bat`**

自动完成依赖安装、`.env` 创建、启动服务并打开浏览器。关闭窗口即停止服务。

**方式 3：cmd（命令提示符）**

```cmd
cd /d D:\path\to\emr-local-v2
npm install
npm start          # http://localhost:8000
```

**方式 4：PowerShell**

PowerShell 默认禁止运行 `npm.ps1`，必须用 `npm.cmd`：

```powershell
cd "D:\path\to\emr-local-v2"
npm.cmd start
```

或用 `--prefix` 免切换目录：

```powershell
npm.cmd --prefix "D:\path\to\emr-local-v2" start
```

> `npm` 只能在项目目录（含 `package.json`）下执行，否则报 `ENOENT: Could not read package.json`。

### macOS / Linux

```bash
cp .env.example .env   # 可选，无 Key 时自动使用 Mock 模式
npm install
npm start              # http://localhost:8000
npm run dev            # 开发模式：文件变更自动重启
```

### 常用命令

| 命令 | 说明 |
|------|------|
| `npm start` | 启动服务（生产用法） |
| `npm run dev` | 启动并监听文件变更自动重启 |
| `npm run electron:dev` | 启动 Electron 桌面版（开发模式） |
| `npm run electron:build:win` | 本地构建 Windows 安装包（或双击 `desktop/build-windows.bat`） |
| `Ctrl+C` | 停止服务（在运行窗口内） |

### 端口 8000 被占用

Windows（cmd）：

```cmd
netstat -ano | findstr :8000
taskkill /F /PID <占用进程的PID>
```

Windows（PowerShell）：

```powershell
Get-NetTCPConnection -LocalPort 8000 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

macOS / Linux：

```bash
lsof -ti:8000 | xargs kill -9
```

### 本地模型（Ollama）

使用本地模型时，**Ollama 必须处于运行状态**（Windows 默认开机自启，可开始菜单手动启动）。

`.env` 中的关键配置：

```env
OLLAMA_BASE_URL=http://localhost:11434/v1   # 必须带 /v1（OpenAI 兼容接口）
OLLAMA_MODEL=qwen3:1.7b                     # 当前使用的本地模型
OLLAMA_THINK=false                          # 关闭「先思考再回答」，CPU 推理快 2-3 倍
DEFAULT_PROVIDER=ollama
```

- 可在界面右上角「🧠 模型」中直接切换本地模型，写入 `.env` 且**无需重启**
- 手动修改 `.env` 后需**重启服务**才生效
- 本地模型选项（实测于 i3-12100 / 16GB 单通道，仅供参考）：

| 模型 | 一份病历耗时 | 说明 |
|------|------|------|
| `qwen3:1.7b` | 约 2 分钟 | 最快，日常推荐 |
| `qwen3:4b-instruct-2507-q4_K_M` | 约 6 分钟 | 质量更好，输出规整 |
| `qwen3:4b` | 约 5-6 分钟 | 思考型，关思考后输出易啰嗦，不推荐 |

### 数据与备份

所有病历、注册表、模型配置持久化在 `data/emr-local.db`（SQLite）。备份时直接复制该文件；`.env` 存放 API Key，不入库、不提交版本库。

---

## 功能概览

| 功能 | 说明 |
|------|------|
| **19 种病历类型** | 首次病程录、主治查房、主任查房、日常病程录、术前讨论、术前小结、手术记录、术后首次病程录、术后日常病程录、出院小结、疑难病历讨论、死亡小结、死亡讨论、手术/输血/麻醉同意书、护理评估/计划/记录单 |
| **单字段生成与参考勾选** | 支持单字段独立生成、跨标签勾选「参考」精准注入上下文，底部固定「已选参考」摘要栏 |
| **整份 / 单项可复用模板** | 支持将任意标签整份或单个字段存为可复用模板；讨论类标签的「主持人 / 参加人员」支持跨标签共享人员模板与姓名+职称快捷选择 |
| **右侧可收起 AI 对话** | 右侧独立侧栏流式对话，支持锁定单个字段局部修改、输入与修改目标分栏及拖拽调宽 |
| **精确记录时间与防误删** | 工具栏支持精确到年月日时分的记录时间设置与保存；全站删除/清空操作均具备二次确认弹窗 |
| **现代化 UI 重构与 SVG 图标** | 统一 SVG 图标工具（`public/js/utils/icons.js`），组件化图标渲染；新增 `ui-preview/` 预览页面，支持 UI 效果独立预览与调试 |
| **多模型 AI** | OpenAI / Claude / Gemini / DeepSeek / Ollama，GUI 切换，无 Key 自动 Mock |
| **SSE 流式生成** | AI 对话逐字渲染 + 结构化 JSON 输出 |
| **RAG 知识库** | `src/data/medical-files/{疾病}/*.md` 作为指南注入，支持自动路由小模型 |
| **模板进化** | 聚合 ≥3 条真实记录 → AI 分析字段填写模式 → 版本历史 |
| **提示词编辑器** | 访问 `/prompts` 可视化编辑双层提示词（只读默认模板 + 自定义模板） |
| **病历类型管理器** | 访问 `/record-types` 三栏配置：分类→类型→字段，支持动态启用/排序 |
| **疾病目录管理器** | 访问 `/diseases` 管理疾病分类/图标/颜色，重命名自动同步历史记录 |
| **患者管理** | 顶部摘要条展示姓名/性别/年龄/床号/住院号，Excel 风格列表支持搜索/排序/分页及身份证/籍贯/地址维护，跨患者数据安全守卫 |
| **SQLite 持久化** | 版本化迁移、服务端过滤与分页、6 个索引、SQL 注入防护 |
| **Electron 桌面版** | `desktop/` 提供桌面应用打包；GitHub Actions 随 `v*` 标签自动构建 Windows 安装包（.exe）；better-sqlite3 采用官方预编译包，免本地编译环境 |

---

## 项目结构

```
emr-local-v2/
├── server.js                 # Express 入口
├── start.bat                 # Windows 一键启动脚本
├── desktop/                  # Electron 桌面版
│   ├── electron/             # main.js（主进程）/ preload.js
│   ├── electron-builder.yml  # 打包配置（白名单机制，排除 .env/data/日志）
│   ├── build-windows.bat     # Windows 一键构建安装包脚本
│   └── build-resources/      # 应用图标（icon.png / icon.ico）
├── .github/workflows/        # GitHub Actions：发布 v* 标签自动构建 Windows 安装包
├── src/
│   ├── routes/               # API 路由（crud / api / prompts / recordTypes / diseases / knowledge / evolution / settings）
│   ├── services/             # 服务层（database / ai / ai-mock / promptTemplates / recordRegistry / diseaseRegistry / knowledge / templateEvolution / envWriter）
│   ├── data/                 # 数据定义（templates / defaultPrompts / recordRegistry / recordColumns / diseaseCategories / medical-files）
│   └── middleware/           # rateLimit
├── public/
│   ├── index.html / prompts.html / record-types.html / diseases.html
│   ├── css/style.css
│   └── js/                   # ES Modules 无框架（app / store / db / components / services / data）
├── ui-preview/               # UI 预览页面（v3 工作台预览等）
│   ├── v3-preview.html
│   └── EMR Local v3 开发日志.html
├── summarize log/            # 开发日志、方案文档与临床医生使用手册
├── data/                     # SQLite DB + prompt-templates + backup
└── scripts/                  # 完整性检查 / E2E 测试 / 数据修复
```

---

## 配置

### 模型配置

编辑 `.env` 或点击顶部 **🧠 模型** 按钮通过 GUI 管理：

```env
OPENAI_API_KEY=sk-...
CLAUDE_API_KEY=sk-ant-...
GEMINI_API_KEY=...
DEEPSEEK_API_KEY=...
DEFAULT_PROVIDER=gemini
RAG_AUTO_ROUTE=false
```

> 无 API Key 时自动进入模拟模式，可正常体验全部功能。

### 常用页面

| 页面 | 访问路径 |
|------|----------|
| 主界面 | `http://localhost:8000` |
| 提示词编辑器 | `http://localhost:8000/prompts` |
| 病历类型配置 | `http://localhost:8000/record-types` |
| 疾病目录管理 | `http://localhost:8000/diseases` |

---

## 技术栈

| 层 | 技术 |
|----|------|
| 后端 | Node.js 18+ / Express (CommonJS) |
| 前端 | Vanilla JS (ES Modules) / CSS Custom Properties |
| 桌面端 | Electron 35 / electron-builder（NSIS 安装包，Windows x64） |
| 数据库 | SQLite (better-sqlite3, WAL 模式) |
| AI | OpenAI / Claude / Gemini / DeepSeek / Ollama |
| 流式 | Server-Sent Events (SSE) |

---

## API 端点速览

| 分类 | 主要端点 |
|------|----------|
| **病历生成** | `POST /api/records/:typeId/generate`（统一入口）<br>`POST /api/records/:typeId/generate/stream`（SSE 流式，适合本地小模型） |
| **模板** | `GET /api/templates/:key/:disease`（统一入口） |
| **患者 CRUD** | `GET/POST /api/patients` `PUT/DELETE /api/patients/:id` |
| **病历 CRUD** | `GET /api/records?...` `POST /api/records` |
| **可复用模板** | `GET/POST /api/custom-templates` `DELETE /api/custom-templates/:id` |
| **注册表** | `GET/PUT /api/record-types/registry` + 分类/类型 CRUD |
| **疾病目录** | `GET/PUT /api/diseases` + 分类/疾病 CRUD + reset |
| **提示词** | 11 个端点：模板 CRUD + 活动模板 + 合并 + 同步 |
| **知识库** | 6 个端点：按疾病查询/读写文件 |
| **模板进化** | 4 个端点：版本历史 + 触发分析 |
| **模型配置** | `GET/PUT /api/settings/env` |

---

## 关键设计决策

| 决策 | 选择 |
|------|------|
| 病历类型管理 | 注册表驱动 + 动态订阅，新增类型零改动前端组件 |
| 生成端点 | `_generateCore` 单一入口，旧端点为 thin proxy 向后兼容 |
| 列定义 | `RECORD_DATA_COLUMNS` 数组为唯一真实来源，INSERT/UPDATE/ALTER 自动生成 |
| 数据库 | SQLite + JSON 列 + 版本化迁移（事务包裹） |
| 模型配置 | `.env` 文件统一管理，API Key 不暴露到前端 |
| 离线方案 | Mock + Ollama，无需网络 |
| 提示词管理 | 独立 JSON + 3 层解析 + 合并算法 |

---

## 更新记录

- [临床医生使用手册（2026-12-27）](summarize%20log/%E4%B8%B4%E5%BA%8A%E5%8C%BB%E7%94%9F%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C-%E7%97%85%E5%8E%86%E4%B9%A6%E5%86%99%E7%89%88.md)：新增面向零基础临床医生的病历书写使用手册（仅聚焦病历书写功能与按钮联动）。
- [开发日志（2026-12-27）]：Electron 桌面应用改造（v9.11）——新增 `desktop/` 目录、electron-builder 打包白名单、GitHub Actions 自动构建 Windows 安装包；better-sqlite3 改用官方 Electron 预编译包，解决 CI 源码编译失败问题。同日目录重构（v10.01）：桌面端文件统一归入 `desktop/`，清理 2026-07-01 遗留的 `electron-builder/` 备份目录。
- [开发日志（2026-12-21）]：新增 `ui-preview/v3-preview.html`（EMR Local v3 病历工作台预览，暖白青绿主题）与开发日志，更新 `style.css` / `index.html` / `app.js` / `ChatArea.js` / `EmrPreview.js` 等 UI 样式与交互逻辑。
- [开发日志（2026-12-20）]：UI 重构与 SVG 图标组件化，新增 `ui-preview/v2-preview.html` 预览页面，优化 ChatArea / DiseaseTree / EmrPreview 组件样式。
- [开发日志（2026-12-17）](summarize%20log/%E5%BC%80%E5%8F%91%E6%97%A5%E5%BF%97-20261217.md)：单字段生成与跨标签参考勾选、现代化浅色 UI 重构、术前讨论字段扩展与人员选择器、整份/单项可复用模板、提示词专业化升级及全站删除二次确认。
- [开发日志（2026-12-13 ~ 2026-12-14）](summarize%20log/%E5%BC%80%E5%8F%91%E6%97%A5%E5%BF%97-20261213-1214.md)：本地模型 TTFT 优化、OpenRouter 支持与新增文书类型。
