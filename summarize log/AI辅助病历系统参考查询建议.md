# AI辅助病历系统参考查询建议

## 一、用户需求记录

> **原始问题**：这个病历系统的 app，GitHub 上面有类似的项目吗？
>
> **用户目的**：做参考。
>
> **后续聚焦方向**：AI 辅助电子病历结构化生成、提示词管理方面的参考。

---

## 二、GitHub 类似项目查询结果

### 1. 国际知名 EMR 项目

| 项目 | 技术栈 | Stars | 参考价值 |
|------|--------|-------|---------|
| **OpenEMR** (openemr/openemr) | PHP | 5.2k | 最流行开源 EMR，功能最全，数据库 schema 设计参考 |
| **Fasten** (fastenhealth/fasten-onprem) | Go | 2.8k | 自托管个人/家庭健康记录，本地优先架构参考 |
| **Juno EMR** (junoemr/junoemr) | Java | 13 | McMaster 大学分支，稳定性导向 |
| **HealthDB** (mishravikas/HealthDB) | Django | 44 | Django 简化版患者/病历 CRUD |

### 2. 与当前项目更相似的轻量项目

- **cosmos-emr-provider**（TypeScript，2 stars）
- **openish-emr**（Python，1 star）

### 3. 中文/国内 EMR 项目现状

GitHub 上中文 EMR 开源项目较少，多数是：
- OpenEMR 汉化 fork
- 医院内部项目未开源
- 小型毕设/练习项目

搜索建议：
- `电子病历系统`
- `医院信息管理系统 HIS`
- `门诊病历`
- `中医病历`

---

## 三、参考维度分类建议

### 1. 完整 EMR 架构参考

| 项目 | 推荐看哪里 |
|------|-----------|
| OpenEMR | 数据库 schema 设计、患者-病历关系、权限模型 |
| Fasten | 自托管本地优先架构、FHIR 数据导入 |
| HealthDB | Django 简化版患者/病历 CRUD |

### 2. AI 临床记录生成

- **OpenAI/Claude 医疗 prompt 示例**：prompt engineering——结构化提取主诉、现病史、鉴别诊断
- **Hippocratic AI / Nuance DAX**（商业）：产品形态参考——语音→结构化病历
- **Abridge**（商业）：AI 临床摘要的产品交互设计
- GitHub 搜索：`clinical-note-generator`、`soap-note-ai`、`medical-scribe`——有很多基于 LLM 的实验项目，值得看 prompt 模板设计

### 3. 轻量单页应用/无构建前端

当前项目走 **原生 JS + 无打包器** 路线，类似项目较少。但可看：
- **Vanilla JS SPA patterns**（非医疗）：路由、状态管理、组件化
- **local-first apps**（如 Actual Budget、Logseq）：离线优先、SQLite 同步

### 4. 中文医疗项目

GitHub 上中文 EMR 开源项目不多，建议搜索：
- `电子病历系统`
- `医院信息管理系统 HIS`
- `门诊病历`

### 5. 最值得参考的具体方向

1. **AI 结构化病历生成**：看 `soap-note-ai`、`medical-scribe-openai` 这类小项目的 prompt 模板
2. **病历数据模型**：看 OpenEMR 的 `forms` + `encounter` 表设计
3. **Registry/插件化字段**：看 FHIR 的 Resource 定义（Observation、Condition、Procedure）
4. **离线 mock/模板系统**：你已经做得不错了，OpenEMR 的 encounter template 也可参考

---

## 四、重点：AI 辅助病历结构化生成 + 提示词管理

### 推荐搜索关键词

```
medical scribe open source
clinical note generator llm
soap note ai
ehr llm structured output
ai discharge summary
medical-scribe-ai
clinical-note-generator
ehr-llm-assistant
soap-note-generator
medical-report-generator
ai-progress-note
电子病历系统
医院信息管理系统 HIS
门诊病历
```

### AI 医疗记录生成项目搜索

一般这些项目会有：
- `prompts/` 目录：按专科/病历类型分类的 prompt 文件
- `schemas/` 目录：输出 JSON schema
- `examples/` 目录：few-shot 示例
- `eval/` 目录：输出质量评测脚本

### Prompt 管理参考工具/框架

| 项目/工具 | 参考价值 |
|-----------|---------|
| **LangChain Prompt Templates** | 模板变量替换、FewShotPromptTemplate、ChatPromptTemplate |
| **PromptLayer** | prompt 版本管理、A/B 测试（商业，但思路可参考） |
| **Helicone** | prompt 版本、调用追踪、成本分析 |
| **LangSmith** | prompt 版本 + 评测 |
| **Dify / Flowise** | 可视化 prompt 编排 + 版本管理 |

### 轻量自研 Prompt 管理方案参考设计

1. **模板版本化**：每个 prompt 有 version + hash
2. **变量插值**：`{{disease}}`、`{{patientContext}}`
3. **分层模板**：系统提示 + 类型提示 + 字段描述 + 用户输入
4. **Few-shot 示例库**：按疾病分类保存示例对
5. **Prompt 效果追踪**：保存生成结果，人工标注质量，用于迭代

### 医疗结构化生成核心模式

1. **角色设定**
   ```
   你是一位经验丰富的[科室]主任医师，请基于病历资料生成...
   ```

2. **输出格式强制 JSON**
   - 用 `response_format: { type: "json_object" }`（OpenAI）
   - 或 system prompt 里明确 JSON schema + 字段说明
   - 后端清洗：`replace(/```json?/g, '').trim()`

3. **字段级指令**
   - 每个字段写清楚"要包含什么、格式要求、注意事项"
   - 例如鉴别诊断要求"列出需排除的疾病及排除依据"

4. **Few-shot 示例**
   - 常见病给 1-2 个高质量示例
   - 可显著提升输出稳定性

5. **上下文传递**
   - 首次病程录 → 查房 → 术前小结 → 手术记录 → 出院小结
   - 每一步都带上前面已生成的内容作为上下文

---

## 五、针对当前项目的升级建议

你现在的架构已经不错：

```
defaultPrompts.json（默认模板）
data/prompt-templates/（用户自定义模板）
promptTemplates.js（3 层组装逻辑）
/prompts（可视化编辑器）
```

如果要参考外部项目做升级，优先看：

1. **模板版本管理** — 类似 Dify 的版本切换
2. **按疾病/类型细分 prompt** — 当前按 type，可以细化到 disease × type
3. **Few-shot 示例管理** — 把高质量历史病历作为示例喂给模型
4. **生成结果评分/反馈循环** — 医生修改后自动沉淀为 better example

---

## 六、当前项目 Prompt 管理现状

| 组件 | 说明 |
|------|------|
| `defaultPrompts.json` | 默认提示词模板（只读，版本控制） |
| `data/prompt-templates/` | 用户自定义模板存储（JSON 文件） |
| `promptTemplates.js` | 3 层组装逻辑：现有模板 → buildFromRegistryFields 自动生成 → 错误 |
| `GET /api/prompts/templates` | 获取模板列表 |
| `POST /api/prompts/templates` | 创建/更新模板 |
| `GET /api/prompts/merged` | 获取合并后模板 |
| `POST /api/prompts/preview/:templateKey` | 预览组装后 prompt |
| `/prompts` 页面 | 可视化编辑器 |

### 可借鉴的升级路径

1. **版本管理**：给每个模板加 `version` 和 `hash` 字段，支持回滚
2. **效果追踪**：每次生成记录 prompt_id + 输出结果 + 人工评分
3. **Few-shot 注入**：从高质量历史记录中检索相似病例作为示例
4. **A/B 测试**：同一疾病随机选择不同 prompt 版本，对比效果
5. **模板分类**：按 `疾病 × 病历类型 × 版本` 组织模板

---

## 七、2026 年 9 月更新：GitHub 相关项目搜索结果

> 查询时间：2026-09-15。Stars 已通过 GitHub API 核实。

### 1. AI Scribe / 病历生成（最直接相关）

| 项目 | Stars | 协议 | 说明 |
|------|-------|------|------|
| [OpenScribe](https://github.com/sammargolis/OpenScribe) | 212 | MIT | 最流行的开源 AI Scribe。本地 Whisper 转写 + Claude 生成结构化病历。支持桌面端（Electron）和 OpenEMR 集成（Send to OpenClaw）。SAM 一键启动。 |
| [prompt-manage](https://github.com/zhuchenyu2008/prompt-manage) | 190 | - | **Flask + SQLite 提示词管理器**。支持版本、标签、分类。与本项目架构最接近的 prompt 管理参考。 |
| [AI-Medical-Scribe](https://github.com/hutchpd/AI-Medical-Scribe) | 16 | - | 纯浏览器 + Chrome 内置 AI（Gemini Nano），本地优先，FHIR R4 导出，置信度标注。 |
| [MediNote](https://github.com/EPFL-IC-Make-Team/medinote) | 16 | - | EPFL 出品，微调 Meditron（Llama-2 医疗版）生成临床病历。基于 PMC-Patients + NoteChat 数据集。 |
| [clinical_notes_generator](https://github.com/iamwrick/clinical_notes_generator) | 5 | MIT | Whisper 转写 → Anthropic Sonnet 生成 SOAP/BIRP 病历。 |
| [Fine_Tuning_LLM_Clinical_Notes](https://github.com/yohanmarkose/Fine_Tuning_LLM_Clinical_Notes_Generation) | - | - | Llama 3.1 8B QLoRA 微调，医患对话→结构化病历。ACI-Bench 数据集。 |

### 2. 医疗 LLM 框架

| 项目 | Stars | 说明 |
|------|-------|------|
| [MedicalGPT](https://github.com/shibing624/MedicalGPT) | 5,828 | 中文医疗大模型训练全流程（预训练→微调→RLHF）。 |
| [OpenMed](https://github.com/OpenMedLab/OpenMed) | 5,358 | 医疗 LLM 工具集。 |
| [DISC-MedLLM](https://github.com/FudanDISC/DISC-MedLLM) | 566 | 复旦大学医疗对话模型。 |
| [Asclepius](https://github.com/forannu/Asclepius) | 121 | 医疗指令微调。 |
| [PromptEHR](https://github.com/AI4HealthUW/PromptEHR) | 31 | Prompt 驱动的 EHR 合成数据生成。 |

### 3. 开源 EMR 系统（带 AI 能力）

| 项目 | Stars | 说明 |
|------|-------|------|
| [OpenEMR](https://github.com/openemr/openemr) | 5,200 | 最流行开源 EMR，FHIR API，CCDA 文档生成。 |
| [OpenMRS](https://github.com/openmrs/openmrs-core) | - | 新增 AI 模块：`chartsearchai`（AI 图表搜索）、`querystore`（CQRS + AI 查询投影）。 |
| [Open-O](https://github.com/open-osp/Open-O) | 11 | **有 `prompts/` 目录**——EMR 系统内置提示词管理的实际案例。GPL-2.0，30,000+ commits。 |
| [OwnChart](https://github.com/nickpdawson/OwnChart) | 26 | 自托管 AI 健康记录平台。FHIR 吸收 + 引用式 AI 回答 + BYO API Key + 证据溯源。 |
| [Fasten](https://github.com/fastenhealth/fasten-onprem) | 2,800 | 自托管个人/家庭健康记录，FHIR 聚合。 |

### 4. Prompt 管理工具（开源）

| 项目 | Stars | 说明 |
|------|-------|------|
| [Langfuse](https://github.com/langfuse/langfuse) | 34,924 | 最流行开源 LLM 观测平台：prompt 版本管理 + 评测 + 调用追踪。 |
| [prompt-manage](https://github.com/zhuchenyu2008/prompt-manage) | 190 | 轻量本地 prompt 管理器（Flask+SQLite），支持版本、标签、分类。**与本项目架构最接近**。 |

### 5. 研究论文与数据集

| 资源 | 说明 |
|------|------|
| [SOAP Note 评测论文](https://arxiv.org/abs/2605.24902) (2026) | **关键发现：推理模式（reasoning）反而降低 SOAP 病历质量**。GPT-5.4 非推理模式最佳，DeepSeek-V4-Flash 在推理模式中最佳。验证了用非推理模型做结构化生成的思路。 |
| [MEDIQA-Chat 2023](https://aclanthology.org/2023.clinicalnlp-1.36/) | 医患对话→病历生成基准。GPT-4 few-shot 接近人类水平。 |
| [factehr](https://github.com/som-shahlab/factehr) | 43★，LLM 生成病历的事实验证框架。 |
| [MTS-Dialog](https://github.com/abachaa/MTS-Dialog) | 134★，1.7k 医患对话 + 病历配对数据集。 |
| [Longitudinal Clinical Notes Pipeline](https://arxiv.org/pdf/2606.26879) (2026) | 合成长程临床病历的模块化管线：结构化患者生成→病程模拟→LLM 病历生成→验证增强。代码开源。 |

### 6. 对本项目的重点参考价值

1. **prompt-manage（190★）**——最值得细看。Flask+SQLite 存 prompt，支持版本和标签，与 `/prompts` 编辑器架构几乎一样。
2. **Open-O 的 `prompts/` 目录**——成熟 EMR 系统内置提示词管理的实际案例。
3. **SOAP 评测论文**——推理模式反而降低病历质量，验证了非推理模型做结构化生成的正确性。
4. **OpenMRS AI 模块**——成熟 EMR 加 AI 能力的参考路径（chartsearchai、querystore）。
5. **Langfuse（34.9k★）**——如果要做 prompt 效果追踪 + 评测，这是最成熟的开源方案。
