const { Router } = require('express');
const ai = require('../services/ai');
const promptTemplates = require('../services/promptTemplates');
const { createRateLimiter } = require('../middleware/rateLimit');
const { findType, getRegistry } = require('../services/recordRegistry');
const { mockGenerate } = require('../services/ai-mock');
const knowledge = require('../services/knowledge');
const db = require('../services/database');

const router = Router();

// Apply rate limiter to all /api routes
router.use(createRateLimiter({ windowMs: 60_000, maxRequests: 60 }));

// ──────────────────────────────────────────────
//  GET /api/health  –  Health check
// ──────────────────────────────────────────────
router.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ──────────────────────────────────────────────
//  POST /api/chat  –  Non-streaming chat
// ──────────────────────────────────────────────
router.post('/chat', async (req, res) => {
  try {
    const { provider, model, messages, apiKey, baseUrl } = req.body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages is required and must be a non-empty array' });
    }

    let stats = null;
    const content = await ai.callAI(provider, model, messages, apiKey, baseUrl, (s) => {
      stats = s;
    });
    res.json({ content, stats });
  } catch (err) {
    console.error('[POST /api/chat]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ──────────────────────────────────────────────
//  POST /api/chat/stream  –  Streaming chat (SSE)
// ──────────────────────────────────────────────
router.post('/chat/stream', async (req, res) => {
  const { provider, model, messages, apiKey, baseUrl } = req.body;

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages is required and must be a non-empty array' });
  }

  // SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // Disable nginx buffering if behind a proxy
  });
  // Flush immediately: writeHead() alone buffers the headers until the first
  // write(). Without this, fetch() waits for the model's first token before
  // resolving, and a slow local model (>60s) trips the client's connect
  // timeout — which then aborts the upstream request ("Client disconnected").
  res.flushHeaders();

  // Track client disconnection; note: req.on('close') fires after body
  // consumption, not on disconnect — use res.on('close') instead.
  // The controller also cancels the upstream Ollama request so a closed tab
  // does not keep the CPU busy generating.
  const clientAbort = new AbortController();
  let aborted = false;
  res.on('close', () => { aborted = true; clientAbort.abort(); });

  try {
    let stats = null;
    const stream = ai.streamAI(provider, model, messages, apiKey, baseUrl, (s) => {
      stats = s;
    }, { signal: clientAbort.signal });

    for await (const chunk of stream) {
      if (aborted) break;
      res.write(`data: ${JSON.stringify({ content: chunk })}\n\n`);
    }

    if (!aborted) {
      if (stats) {
        res.write(`data: ${JSON.stringify({ type: 'done', stats })}\n\n`);
      }
      res.write('data: [DONE]\n\n');
    }
  } catch (err) {
    // A closed tab is normal — no point logging or writing to a dead socket.
    if (aborted) return;
    console.error('[POST /api/chat/stream]', err.message);
    res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
  } finally {
    if (!aborted) {
      res.end();
    }
  }
});

// ──────────────────────────────────────────────
//  Shared generation core (A3: eliminates duplicate logic between the
//  unified endpoint and the 7 deprecated endpoints)
// ──────────────────────────────────────────────

/**
 * Normalize a parsed EMR object so every field is a string.
 * Arrays become newline-joined; objects inside arrays are flattened via
 * Object.values().join('：') (clinical-friendly: "字段：值" pairs).
 */
function _normalizeEmr(emr) {
  if (!emr || typeof emr !== 'object') return emr;
  for (const [k, v] of Object.entries(emr)) {
    if (v == null) {
      emr[k] = '';
    } else if (typeof v === 'string') {
      if (v.includes('\\')) {
        emr[k] = v.replace(/\\r\\n|\\n/g, '\n').replace(/\\t/g, '\t');
      }
    } else {
      if (Array.isArray(v)) {
        emr[k] = v.map(item => {
          if (typeof item === 'string') return item;
          if (typeof item === 'object' && item !== null) {
            return Object.values(item).join('：');
          }
          return String(item);
        }).join('\n');
      } else {
        emr[k] = JSON.stringify(v, null, 2);
      }
    }
  }
  return emr;
}

/**
 * Build a JSON Schema for record generation (used by Ollama structured output
 * to constrain keys and types at token-sampling time).
 */
function _buildJsonSchema(typeConfig, fieldKey = null) {
  const properties = {};
  const required = [];
  for (const field of typeConfig?.fields || []) {
    if (field.enabled === false) continue;
    if (/(signed|signature)$/i.test(field.key)) continue;
    if (fieldKey && field.key !== fieldKey) continue;
    properties[field.key] = { type: 'string' };
    required.push(field.key);
  }
  if (required.length === 0) return null;
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

/**
 * Repair loose JSON emitted by local models (raw newlines/tabs inside strings,
 * trailing commas). Valid JSON passes through unchanged.
 */
function _repairJsonString(raw) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of raw) {
    if (inString) {
      if (escaped) { escaped = false; out += ch; continue; }
      if (ch === '\\') { escaped = true; out += ch; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function _tryParseLooseJson(raw) {
  const body = String(raw || '').trim();
  if (!body) return null;
  const variants = [body];
  if (/[\u201c\u201d\u2018\u2019]/.test(body)) {
    variants.push(body.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'"));
  }
  const repaired = _repairJsonString(body);
  if (!variants.includes(repaired)) variants.push(repaired);
  if (/[\u201c\u201d\u2018\u2019]/.test(body)) {
    variants.push(_repairJsonString(body.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")));
  }
  for (const candidate of variants) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* try next */ }
  }
  return null;
}

/**
 * Parse generated record JSON from AI response with fallback for markdown
 * fences, surrounding prose, loose formatting, and Chinese field labels.
 */
function _parseGeneratedEmr(content, typeConfig, fieldKey = null) {
  const text = String(content || '');
  const cleaned = text.replace(/```(?:json)?\s*/gi, '').replace(/```\s*$/g, '').trim();

  let parsed = _tryParseLooseJson(cleaned);
  if (!parsed) {
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      parsed = _tryParseLooseJson(text.slice(firstBrace, lastBrace + 1));
    }
  }
  if (!parsed) return null;

  const allowedKeys = new Set();
  const labelToKey = new Map();
  const defaults = {};
  for (const field of typeConfig?.fields || []) {
    if (field.enabled === false) continue;
    allowedKeys.add(field.key);
    defaults[field.key] = '';
    if (field.label) labelToKey.set(field.label, field.key);
  }

  // Unwrap single-key wrapper object (e.g. { "fields": { ... } })
  let source = parsed;
  const topKeys = Object.keys(source);
  if (
    topKeys.length === 1 &&
    source[topKeys[0]] &&
    typeof source[topKeys[0]] === 'object' &&
    !Array.isArray(source[topKeys[0]]) &&
    !allowedKeys.has(topKeys[0])
  ) {
    source = source[topKeys[0]];
  }

  const mapped = {};
  for (const [rawKey, rawVal] of Object.entries(source)) {
    let targetKey = null;
    const trimmed = String(rawKey || '').trim().replace(/^[`"'\s]+|[`"'\s:：]+$/g, '');
    if (allowedKeys.size === 0 || allowedKeys.has(rawKey)) {
      targetKey = rawKey;
    } else if (allowedKeys.has(trimmed)) {
      targetKey = trimmed;
    } else if (labelToKey.has(trimmed)) {
      targetKey = labelToKey.get(trimmed);
    } else {
      const noParen = trimmed.replace(/[（(][^)）]*[)）]/g, '').trim();
      if (labelToKey.has(noParen)) targetKey = labelToKey.get(noParen);
    }
    if (targetKey) {
      mapped[targetKey] = rawVal;
    }
  }

  if (fieldKey) {
    if (Object.prototype.hasOwnProperty.call(mapped, fieldKey)) {
      return _normalizeEmr({ [fieldKey]: mapped[fieldKey] });
    }
    // Single-field fallback: if the model returned a 1-key object under another label
    const vals = Object.values(source);
    if (vals.length === 1 && vals[0] != null) {
      return _normalizeEmr({ [fieldKey]: vals[0] });
    }
    return null;
  }

  if (Object.keys(mapped).length === 0) return null;
  return _normalizeEmr({ ...defaults, ...mapped });
}

/**
 * Look up the latest saved record for a dependent type (patient + disease).
 * Used when the client didn't send dependency data — e.g. after a page
 * refresh the user generates without loading the firstCourse record first.
 * Returns the record's field map, or null when nothing is found.
 */
function _latestDependencyData(patientId, depType, disease) {
  try {
    const rows = db.getRecords(patientId, { type: depType.id });
    const row = rows.find(r => !disease || r.disease === disease);
    if (!row) return null;

    let content = {};
    try {
      content = JSON.parse(row.content || '{}');
    } catch { content = {}; }

    if (!content || Object.keys(content).length === 0) {
      // Legacy row without content JSON — rebuild from the data columns.
      const full = db.getRecordById(row.id);
      if (full) {
        for (const field of depType.fields || []) {
          if (field.enabled === false) continue;
          content[field.key] = full[field.key] || '';
        }
      }
    }

    return content && Object.keys(content).length > 0 ? content : null;
  } catch (err) {
    console.warn('[generate] dependency lookup failed:', err.message);
    return null;
  }
}

/**
 * Core generation routine shared by the unified endpoint and the
 * deprecated legacy endpoints. Returns { content, emr, parseError? }.
 */
async function _generateCore(typeConfig, categoryId, reqBody, onToken = null, onStats = null, signal = null) {
  const {
    disease,
    patientInfo = {},
    provider,
    model,
    apiKey,
    baseUrl,
    fieldKey = null,
    currentData = null,
    recordDateTime = '',
    ...restData
  } = reqBody;

  if (!disease) {
    const err = new Error('disease is required');
    err.status = 400;
    throw err;
  }

  if (fieldKey) {
    const targetField = (typeConfig.fields || []).find(
      f => f.key === fieldKey && f.enabled !== false
    );
    if (!targetField) {
      const err = new Error(`Field '${fieldKey}' not found in '${typeConfig.id}'`);
      err.status = 400;
      throw err;
    }
  }

  // Build context from any cross-tab storeKey data sent in reqBody (checked
  // reference fields), plus any explicit contextDependencies if configured.
  const context = { disease, patientInfo };
  const registry = getRegistry();
  const depSet = new Set(typeConfig.contextDependencies || []);
  if (registry) {
    for (const cat of registry.categories || []) {
      for (const t of cat.types || []) {
        if (!t.storeKey || t.id === typeConfig.id) continue;
        let depData = restData[t.storeKey];
        const isEmpty = !depData
          || typeof depData !== 'object'
          || Object.keys(depData).length === 0;
        if (isEmpty && depSet.has(t.id) && patientInfo && patientInfo.id) {
          depData = _latestDependencyData(patientInfo.id, t, disease);
        }
        if (depData && typeof depData === 'object' && Object.keys(depData).length > 0) {
          context[t.storeKey] = depData;
        }
      }
    }
  }

  // Knowledge-base injection mode: off | first-only | always
  // - off: never inject (best for slow local models)
  // - first-only: only firstCourse (首次病程录)
  // - always: inject for every type
  const knowledgeMode = (process.env.KNOWLEDGE_MODE || 'first-only').toLowerCase();
  const skipKbForField = fieldKey && ['chief', 'past'].includes(fieldKey);
  const shouldInjectKnowledge =
    !skipKbForField && (
      knowledgeMode === 'always' ||
      (knowledgeMode === 'first-only' && typeConfig.id === 'firstCourse')
    );
  const kb = shouldInjectKnowledge
    ? knowledge.getKnowledgeForType(disease, typeConfig.knowledgeFiles)
    : { text: '', files: [], truncated: false };

  // Ollama 本地模型无需 API Key，ai.hasApiKey 会把 ollama 视为可用，
  // 否则本地部署时会被静默降级为 Mock 数据。
  const isMockMode = !ai.hasApiKey(provider, apiKey);
  let content;
  let stats = null;
  if (isMockMode) {
    content = mockGenerate(typeConfig, disease, context);
    if (fieldKey) {
      try {
        const parsedMock = JSON.parse(content);
        content = JSON.stringify({ [fieldKey]: parsedMock[fieldKey] ?? '' });
      } catch { /* keep raw content */ }
    }
    if (onToken) onToken(content);
    if (process.env.DEBUG_PROMPT === 'true') {
      console.log(`[prompt] type=${typeConfig.id} field=${fieldKey || '*'} mock=true kb=${kb.text.length}`);
    }
  } else {
    let systemPrompt;
    let userPrompt;
    if (fieldKey) {
      const single = promptTemplates.assembleSingleFieldPrompt(
        typeConfig.templateKey,
        fieldKey,
        { ...context, currentData, recordDateTime },
        typeConfig,
      );
      systemPrompt = single.systemPrompt;
      userPrompt = single.userPrompt;
    } else {
      systemPrompt = promptTemplates.assembleSystemPrompt(typeConfig.templateKey, context, typeConfig);
      userPrompt = promptTemplates.assembleUserPrompt(
        typeConfig.templateKey,
        { ...context, currentData, recordDateTime },
        typeConfig,
      );
    }
    if (kb.text) {
      systemPrompt += `\n\n---\n以下为"${disease}"诊疗参考知识（仅用于规范鉴别诊断与治疗计划，严禁据此编造患者未提供的病史、体征、辅助检查或伴发诊断）：\n${kb.text}`;
    }

    // F2: RAG auto-routing — when enabled and a KB exists, route to a small
    // local model (e.g. Ollama qwen2.5:1.5b) to save tokens. Only triggers
    // when the caller didn't explicitly choose a provider (user choice wins).
    let useProvider = provider;
    let useModel = model;
    let useApiKey = apiKey;
    let useBaseUrl = baseUrl;
    if (process.env.RAG_AUTO_ROUTE === 'true' && kb.text && !provider) {
      useProvider = process.env.RAG_SMALL_PROVIDER || 'ollama';
      useModel = process.env.RAG_SMALL_MODEL || undefined; // fall back to ai.js default
      // ai.callAI will read OLLAMA_* env for apiKey/baseUrl when provider=ollama
      useApiKey = undefined;
      useBaseUrl = undefined;
    }

    if (process.env.DEBUG_PROMPT === 'true') {
      // Lengths only — never log patient content.
      const depLens = Object.entries(context)
        .filter(([key]) => key !== 'disease' && key !== 'patientInfo')
        .map(([key, value]) => `${key}:${JSON.stringify(value).length}`)
        .join(', ');
      console.log(
        `[prompt] type=${typeConfig.id} field=${fieldKey || '*'} system=${systemPrompt.length} user=${userPrompt.length} kb=${kb.text.length} deps=[${depLens}]`,
      );
    }
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ];

    const jsonSchema = _buildJsonSchema(typeConfig, fieldKey);
    const temperature = typeConfig.temperature ?? (typeConfig.id === 'dailyCourse' ? 0.7 : null);

    if (onToken) {
      // 流式：逐 token 回调，便于前端展示进度（本地小模型较慢）
      let acc = '';
      for await (const chunk of ai.streamAI(useProvider, useModel, messages, useApiKey, useBaseUrl, (s) => {
        stats = s;
        if (onStats) onStats(s);
      }, { signal, jsonMode: true, jsonSchema, temperature })) {
        acc += chunk;
        onToken(chunk);
      }
      content = acc;
    } else {
      content = await ai.callAI(useProvider, useModel, messages, useApiKey, useBaseUrl, (s) => {
        stats = s;
        if (onStats) onStats(s);
      }, { signal, jsonMode: true, jsonSchema, temperature });
    }
  }

  // Parse JSON response (tolerates markdown fences, loose newlines, trailing commas, Chinese labels)
  const emr = _parseGeneratedEmr(content, typeConfig, fieldKey);
  if (emr) {
    return { content, emr, fieldKey: fieldKey || undefined, typeId: typeConfig.id, category: categoryId, stats };
  }
  return { content, emr: null, fieldKey: fieldKey || undefined, parseError: true, typeId: typeConfig.id, category: categoryId, stats };
}

// ──────────────────────────────────────────────
//  POST /api/records/:typeId/generate  –  Generic record generation
// ──────────────────────────────────────────────
router.post('/records/:typeId/generate', async (req, res) => {
  try {
    const { typeId } = req.params;
    const result = findType(typeId);
    if (!result) {
      return res.status(404).json({ error: `Record type '${typeId}' not found` });
    }
    const { type: typeConfig, category } = result;
    const out = await _generateCore(typeConfig, category.id, req.body);
    res.json(out);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/records/:typeId/generate]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ──────────────────────────────────────────────
//  POST /api/records/:typeId/generate/stream  –  Streaming record generation (SSE)
//  事件顺序：{type:'chunk',content} × N → {type:'done',emr,...} → [DONE]
// ──────────────────────────────────────────────
router.post('/records/:typeId/generate/stream', async (req, res) => {
  const { typeId } = req.params;
  const result = findType(typeId);
  if (!result) {
    return res.status(404).json({ error: `Record type '${typeId}' not found` });
  }
  if (!req.body || !req.body.disease) {
    return res.status(400).json({ error: 'disease is required' });
  }

  const { type: typeConfig, category } = result;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders(); // let the client know the stream is open before prefill

  let aborted = false;
  const clientAbort = new AbortController();
  res.on('close', () => { aborted = true; clientAbort.abort(); });

  let received = 0;
  try {
    const out = await _generateCore(typeConfig, category.id, req.body, (chunk) => {
      if (aborted) return;
      received += chunk.length;
      res.write(`data: ${JSON.stringify({ type: 'chunk', content: chunk, received })}\n\n`);
    }, null, clientAbort.signal);

    if (!aborted) {
      res.write(`data: ${JSON.stringify({
        type: 'done',
        emr: out.emr,
        content: out.content,
        typeId: out.typeId,
        category: out.category,
        parseError: !!out.parseError,
        stats: out.stats,
      })}\n\n`);
      res.write('data: [DONE]\n\n');
    }
  } catch (err) {
    if (aborted) return; // client already gone
    console.error('[POST /api/records/:typeId/generate/stream]', err.message);
    res.write(`data: ${JSON.stringify({ type: 'error', error: err.message })}\n\n`);
  } finally {
    if (!aborted) res.end();
  }
});

// ──────────────────────────────────────────────
//  DEPRECATED: Old 7 generate endpoints
//  Use POST /api/records/:typeId/generate instead
//  Kept for backward compatibility during migration (A3: now thin proxies)
// ──────────────────────────────────────────────
const _DEPRECATED_MAP = {
  '/emr/generate': 'firstCourse',
  '/attending/generate': 'attendingRound',
  '/chief/generate': 'chiefRound',
  '/preop/generate': 'preop',
  '/discussion/generate': 'discussion',
  '/surgery/generate': 'surgery',
  '/discharge/generate': 'discharge',
};
for (const [oldPath, typeId] of Object.entries(_DEPRECATED_MAP)) {
  router.post(oldPath, async (req, res) => {
    try {
      const result = findType(typeId);
      if (!result) return res.status(404).json({ error: `Type '${typeId}' not found` });
      const out = await _generateCore(result.type, result.category.id, req.body);
      res.json(out);
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      console.error(`[DEPRECATED ${oldPath}]`, err.message);
      res.status(500).json({ error: err.message });
    }
  });
}

// ──────────────────────────────────────────────
//  POST /api/emr/generate/stream  –  Streaming EMR generation (SSE)
// ──────────────────────────────────────────────
router.post('/emr/generate/stream', async (req, res) => {
  const {
    disease,
    patientInfo = {},
    provider,
    model,
    apiKey,
    baseUrl,
  } = req.body;

  if (!disease) {
    res.status(400).json({ error: 'disease is required' });
    return;
  }

  const systemPrompt = promptTemplates.assembleSystemPrompt('emr', {
    disease,
    patientInfo,
  });
  const userPrompt = promptTemplates.assembleUserPrompt('emr', { disease, patientInfo });

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  // SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders(); // let the client know the stream is open before prefill

  let aborted = false;
  const clientAbort = new AbortController();
  res.on('close', () => { aborted = true; clientAbort.abort(); });

  try {
    const firstCourseType = findType('firstCourse')?.type || null;
    const stream = ai.streamAI(provider, model, messages, apiKey, baseUrl, null, {
      signal: clientAbort.signal,
      jsonMode: true,
      jsonSchema: _buildJsonSchema(firstCourseType),
    });

    for await (const chunk of stream) {
      if (aborted) break;
      res.write(`data: ${JSON.stringify({ content: chunk })}\n\n`);
    }

    if (!aborted) {
      res.write('data: [DONE]\n\n');
    }
  } catch (err) {
    if (aborted) return; // client already gone
    console.error('[POST /api/emr/generate/stream]', err.message);
    res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
  } finally {
    if (!aborted) {
      res.end();
    }
  }
});

// ──────────────────────────────────────────────
//  GET /api/templates/:templateKey/:disease  –  Unified template fetch (A2)
//  Also keeps legacy per-key endpoints as thin proxies for backward compat
//  until DiseaseTree.js is migrated (A4).
// ──────────────────────────────────────────────
const _TEMPLATE_GETTERS = {
  emr: () => require('../data/templates').getTemplate,
  attending: () => require('../data/templates').getAttendingTemplate,
  chief: () => require('../data/templates').getChiefTemplate,
  preop: () => require('../data/templates').getPreopTemplate,
  discussion: () => require('../data/templates').getDiscussionTemplate,
  surgery: () => require('../data/templates').getSurgeryTemplate,
  discharge: () => require('../data/templates').getDischargeTemplate,
};

function _serveTemplate(templateKey, disease, res) {
  try {
    // Clear require cache to ensure latest template is loaded
    delete require.cache[require.resolve('../data/templates')];
    const getterFactory = _TEMPLATE_GETTERS[templateKey];
    if (!getterFactory) {
      return res.status(404).json({ error: `Unknown template key '${templateKey}'` });
    }
    const template = getterFactory()(disease);
    if (!template) {
      return res.json({ template: null, message: 'No template found for this disease' });
    }
    res.json({ template });
  } catch (err) {
    console.error(`[GET /api/templates/${templateKey}/${disease}]`, err.message);
    res.status(500).json({ error: err.message });
  }
}

// Unified endpoint
router.get('/templates/:templateKey/:disease', (req, res) => {
  _serveTemplate(req.params.templateKey, req.params.disease, res);
});

// Legacy per-key endpoints (thin proxies — kept until DiseaseTree.js migrated)
router.get('/templates/attending/:disease', (req, res) => _serveTemplate('attending', req.params.disease, res));
router.get('/templates/chief/:disease', (req, res) => _serveTemplate('chief', req.params.disease, res));
router.get('/templates/preop/:disease', (req, res) => _serveTemplate('preop', req.params.disease, res));
router.get('/templates/discussion/:disease', (req, res) => _serveTemplate('discussion', req.params.disease, res));
router.get('/templates/surgery/:disease', (req, res) => _serveTemplate('surgery', req.params.disease, res));
router.get('/templates/discharge/:disease', (req, res) => _serveTemplate('discharge', req.params.disease, res));

router._buildJsonSchema = _buildJsonSchema;
router._parseGeneratedEmr = _parseGeneratedEmr;

module.exports = router;
