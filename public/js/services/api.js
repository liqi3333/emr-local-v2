/**
 * Backend API client — communicates with the Express proxy server.
 * All AI calls go through the backend to keep API keys secure.
 * Usage: import { api } from './services/api.js'
 */

const BASE = '/api';

/**
 * Timeouts are OFF by default (0 = 无限等待) so a slow local model is never
 * interrupted. Set these localStorage keys in milliseconds only if you want
 * a safety net back:
 *   aiCallTimeoutMs       — non-streaming request
 *   aiConnectTimeoutMs    — time until SSE headers arrive
 *   aiStreamIdleTimeoutMs — SSE with no new data
 * "0" / "off" / "none" also mean disabled.
 */
function readTimeout(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null || raw === '') return 0;
    if (/^(0|off|none|disabled|false)$/i.test(raw.trim())) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}
const TIMEOUT = readTimeout('aiCallTimeoutMs');
const STREAM_CONNECT_TIMEOUT = readTimeout('aiConnectTimeoutMs');
const STREAM_IDLE_TIMEOUT = readTimeout('aiStreamIdleTimeoutMs');

/** Helper: fetch with an optional timeout (0 or unset = no limit). */
async function fetchWithTimeout(url, options, timeoutMs) {
  if (!(timeoutMs > 0)) return fetch(url, options);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`请求超时（${timeoutMs / 1000}秒），请检查网络或模型配置`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Open an SSE stream. All timers are optional; with the default settings this
 * just opens the stream and leaves it alone until the server finishes or the
 * user closes the tab. reset() is called after every chunk (if enabled).
 */
async function openStream(url, options) {
  const controller = new AbortController();
  let timer = null;
  const arm = (ms) => {
    if (timer) clearTimeout(timer);
    timer = ms > 0 ? setTimeout(() => controller.abort(), ms) : null;
  };

  arm(STREAM_CONNECT_TIMEOUT);
  let res;
  try {
    res = await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    arm(0);
    if (err.name === 'AbortError' && STREAM_CONNECT_TIMEOUT > 0) {
      throw new Error(`连接超时（${STREAM_CONNECT_TIMEOUT / 1000}秒），请检查后端服务是否运行`);
    }
    throw err;
  }
  arm(0);

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }

  const reset = () => arm(STREAM_IDLE_TIMEOUT);
  const cleanup = () => arm(0);
  reset();
  return { res, reset, cleanup };
}

/** Turn an abort during body reading into a readable message (opt-in only). */
function idleAbortMessage() {
  return `长时间未收到数据（${STREAM_IDLE_TIMEOUT / 1000}秒），已中断。可稍后重试，或减少病历上下文后重试。`;
}

/** Get active model config from localStorage (shared with Settings panel) */
function getModelConfig() {
  try {
    const activeId = localStorage.getItem('activeModelId') || '';
    if (activeId === '__offline__') return null;
    const models = JSON.parse(localStorage.getItem('models') || '[]');
    const active = models.find((m) => m.id === activeId) || models[0];
    if (!active) return null;
    return {
      provider: active.provider || 'openai',
      model: active.modelName || 'gpt-4o',
      apiKey: active.apiKey || '',
      baseUrl: active.baseUrl || '',
    };
  } catch {
    return null;
  }
}

/**
 * Non-streaming chat completion via backend proxy.
 * @param {{ role: string, content: string }[]} messages
 * @param {object} [overrides]
 * @returns {Promise<{ content: string }>}
 */
export async function chatCompletion(messages, overrides = {}) {
  const cfg = getModelConfig();
  const res = await fetchWithTimeout(`${BASE}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      provider: overrides.provider || cfg?.provider,
      model: overrides.model || cfg?.model,
      apiKey: overrides.apiKey || cfg?.apiKey,
      baseUrl: overrides.baseUrl || cfg?.baseUrl,
    }),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Streaming chat completion via backend SSE proxy.
 * @param {{ role: string, content: string }[]} messages
 * @param {(chunk: string) => void} onChunk - called with each text chunk
 * @param {object} [overrides]
 * @returns {Promise<{ text: string, stats: object|null }>} full text + generation stats
 */
export async function chatStream(messages, onChunk, overrides = {}) {
  const cfg = getModelConfig();
  const { res, reset, cleanup } = await openStream(`${BASE}/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      provider: overrides.provider || cfg?.provider,
      model: overrides.model || cfg?.model,
      apiKey: overrides.apiKey || cfg?.apiKey,
      baseUrl: overrides.baseUrl || cfg?.baseUrl,
    }),
  });
  try {
    return await _readSSEStream(res, onChunk, reset);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(idleAbortMessage());
    throw err;
  } finally {
    cleanup();
  }
}

// ──────────────────────────────────────────────
//  A4: legacy per-type generate/template functions removed.
//  Use generateRecord(typeId, ...) and getTemplate(templateKey, disease)
//  below instead. generateEMRStream kept (streaming endpoint not unified).
// ──────────────────────────────────────────────

/**
 * Generate structured EMR with streaming.
 * @param {string} disease
 * @param {object} [patientInfo]
 * @param {(chunk: string) => void} onChunk
 * @param {object} [overrides]
 * @returns {Promise<void>}
 */
export async function generateEMRStream(disease, patientInfo = {}, onChunk, overrides = {}) {
  const cfg = getModelConfig();
  const { res, reset, cleanup } = await openStream(`${BASE}/emr/generate/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      disease,
      patientInfo,
      provider: overrides.provider || cfg?.provider,
      model: overrides.model || cfg?.model,
      apiKey: overrides.apiKey || cfg?.apiKey,
      baseUrl: overrides.baseUrl || cfg?.baseUrl,
    }),
  });
  try {
    await _readSSEStream(res, onChunk, reset);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(idleAbortMessage());
    throw err;
  } finally {
    cleanup();
  }
}

/** Internal: read SSE stream from response */
async function _readSSEStream(response, onChunk, onActivity = null) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let stats = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (onActivity) onActivity();

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return { text: fullText, stats };

        try {
          const parsed = JSON.parse(payload);
          if (parsed.error) throw new Error(parsed.error);
          if (parsed.stats) stats = parsed.stats;
          if (parsed.content) {
            fullText += parsed.content;
            if (onChunk) onChunk(parsed.content);
          }
        } catch (e) {
          if (e instanceof SyntaxError) continue; // skip malformed lines
          throw e; // propagate backend errors
        }
      }
    }
    // Process residual buffer
    if (buffer.trim()) {
      const trimmed = buffer.trim();
      if (trimmed.startsWith('data:')) {
        const payload = trimmed.slice(5).trim();
        if (payload !== '[DONE]') {
          try {
            const parsed = JSON.parse(payload);
            if (parsed.error) throw new Error(parsed.error);
            if (parsed.stats) stats = parsed.stats;
            if (parsed.content) {
              fullText += parsed.content;
              if (onChunk) onChunk(parsed.content);
            }
          } catch (e) {
            if (e instanceof SyntaxError) { /* skip */ } else throw e;
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return { text: fullText, stats };
}

// ──────────────────────────────────────────────
//  Prompt Template Management
// ──────────────────────────────────────────────

/**
 * Generate record for any type via the unified backend endpoint.
 * Works for both old 7 types and new registry-driven types.
 *
 * @param {string} typeId - e.g. 'firstCourse', 'informedConsent'
 * @param {object} opts
 * @param {string} opts.disease
 * @param {object} [opts.patientInfo]
 * @param {object} [opts.contextData] - dependent data keyed by storeKey (e.g. { emrData: {...} })
 * @param {object} [overrides] - provider/model/apiKey/baseUrl overrides
 * @returns {Promise<{ emr: object|null, content: string, typeId: string, category: string, parseError?: boolean }>}
 */
export async function generateRecord(typeId, { disease, patientInfo = {}, contextData = {}, fieldKey = null, currentData = null, recordDateTime = '' } = {}, overrides = {}) {
  const cfg = getModelConfig();
  const body = {
    disease,
    patientInfo,
    ...contextData,
    ...(fieldKey ? { fieldKey } : {}),
    ...(currentData && Object.keys(currentData).length > 0 ? { currentData } : {}),
    ...(recordDateTime ? { recordDateTime } : {}),
    provider: overrides.provider || cfg?.provider,
    model: overrides.model || cfg?.model,
    apiKey: overrides.apiKey || cfg?.apiKey,
    baseUrl: overrides.baseUrl || cfg?.baseUrl,
  };
  const res = await fetchWithTimeout(`${BASE}/records/${encodeURIComponent(typeId)}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * 流式生成病历（SSE）。适合本地小模型：边生成边回调进度，且不会因
 * 请求过长而被一次性超时中断。
 * @param {string} typeId
 * @param {object} opts - { disease, patientInfo, contextData }
 * @param {(info: {received: number}) => void} [onProgress]
 * @param {object} [overrides] - provider/model/apiKey/baseUrl
 * @returns {Promise<{ emr: object|null, content: string, typeId: string, category: string, parseError?: boolean }>}
 */
export async function generateRecordStream(typeId, { disease, patientInfo = {}, contextData = {}, fieldKey = null, currentData = null, recordDateTime = '' } = {}, onProgress, overrides = {}) {
  const cfg = getModelConfig();
  const body = {
    disease,
    patientInfo,
    ...contextData,
    ...(fieldKey ? { fieldKey } : {}),
    ...(currentData && Object.keys(currentData).length > 0 ? { currentData } : {}),
    ...(recordDateTime ? { recordDateTime } : {}),
    provider: overrides.provider || cfg?.provider,
    model: overrides.model || cfg?.model,
    apiKey: overrides.apiKey || cfg?.apiKey,
    baseUrl: overrides.baseUrl || cfg?.baseUrl,
  };

  const { res, reset, cleanup } = await openStream(
    `${BASE}/records/${encodeURIComponent(typeId)}/generate/stream`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = null;

  const handlePayload = (payload) => {
    if (!payload || payload === '[DONE]') return;
    let evt;
    try {
      evt = JSON.parse(payload);
    } catch {
      return; // ignore malformed line
    }
    if (evt.error) throw new Error(evt.error);
    if (evt.type === 'chunk') {
      if (onProgress) onProgress({ received: evt.received || 0 });
    } else if (evt.type === 'done') {
      result = evt;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      reset();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        handlePayload(trimmed.slice(5).trim());
      }
    }
    const rest = buffer.trim();
    if (rest.startsWith('data:')) handlePayload(rest.slice(5).trim());
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(idleAbortMessage());
    throw err;
  } finally {
    cleanup();
    reader.releaseLock();
  }

  if (!result) throw new Error('生成中断，未收到完整结果');
  return result;
}

/**
 * Get offline template for a disease by templateKey (A4: unified replacement
 * for the 6 per-type get*Template functions).
 * @param {string} templateKey - e.g. 'attending', 'chief', 'preop', 'discussion', 'surgery', 'discharge', 'emr'
 * @param {string} disease
 * @returns {Promise<{template: object|null}>}
 */
export async function getTemplate(templateKey, disease) {
  const res = await fetchWithTimeout(`${BASE}/templates/${encodeURIComponent(templateKey)}/${encodeURIComponent(disease)}`, {}, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function listPromptTemplates() {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates`, {}, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function getPromptTemplate(name) {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates/${encodeURIComponent(name)}`, {}, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function createPromptTemplate(name, basedOn = 'default') {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, basedOn }),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function savePromptTemplate(name, data) {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function duplicatePromptTemplate(name, targetName) {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates/${encodeURIComponent(name)}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetName }),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function deletePromptTemplate(name) {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function getActivePromptTemplate() {
  const res = await fetchWithTimeout(`${BASE}/prompts/active`, {}, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function setActivePromptTemplate(name) {
  const res = await fetchWithTimeout(`${BASE}/prompts/active`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function getMergedPromptTemplate() {
  const res = await fetchWithTimeout(`${BASE}/prompts/merged`, {}, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function syncPromptTemplate(name) {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates/${encodeURIComponent(name)}/sync`, {
    method: 'POST',
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function getPromptTemplateStatus(name) {
  const res = await fetchWithTimeout(`${BASE}/prompts/templates/${encodeURIComponent(name)}/status`, {}, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Get assembled system + user prompt for a given type and context.
 * Used by ChatArea to inherit PromptEditor templates.
 */
export async function getPromptPreview(templateKey, context = {}) {
  const res = await fetchWithTimeout(`${BASE}/prompts/preview/${encodeURIComponent(templateKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ context }),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Create a skeleton entry in the active prompt template for a new type.
 */
export async function createPromptTemplateSkeleton(templateKey, label) {
  const res = await fetchWithTimeout(`${BASE}/prompts/skeleton`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateKey, label }),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

/**
 * Remove a type from all custom prompt templates.
 */
export async function cleanupPromptTemplate(templateKey) {
  const res = await fetchWithTimeout(`${BASE}/prompts/cleanup/${encodeURIComponent(templateKey)}`, {
    method: 'POST',
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

// ── Custom Reusable Templates (type & field) ───────────────────────────────

export async function listCustomTemplates({ scope, typeId, fieldKey = '' } = {}) {
  const params = new URLSearchParams();
  if (scope) params.set('scope', scope);
  if (typeId) params.set('typeId', typeId);
  if (fieldKey) params.set('fieldKey', fieldKey);
  const res = await fetchWithTimeout(`${BASE}/custom-templates?${params.toString()}`, {}, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function saveCustomTemplate(payload) {
  const res = await fetchWithTimeout(`${BASE}/custom-templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function deleteCustomTemplate(id) {
  const res = await fetchWithTimeout(`${BASE}/custom-templates/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }, TIMEOUT);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}
