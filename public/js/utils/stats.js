/**
 * Formatting and rendering helpers for model generation statistics.
 * Supports Ollama native, llama.cpp (OpenAI-compatible `timings`),
 * OpenAI/DeepSeek/OpenRouter (`usage`), Claude, and Gemini stats.
 */

const PROVIDER_LABELS = {
  ollama: 'Ollama',
  custom: '自定义 / 本地',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
  claude: 'Claude',
  gemini: 'Gemini',
};

const THINK_LABELS = {
  off: 'Off（关闭）',
  default: '默认（跟随模型）',
  true: 'On（开启）',
  low: 'Low（低）',
  medium: 'Medium（中）',
  high: 'High（高）',
  xhigh: 'XHigh（超高）',
  max: 'Max（最大）',
};

export function fmtDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  if (ms >= 60_000) {
    const mins = Math.floor(ms / 60_000);
    const secs = ((ms % 60_000) / 1000).toFixed(1);
    return `${mins}m${secs}s`;
  }
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

function fmtSpeed(tps) {
  if (typeof tps !== 'number' || !Number.isFinite(tps) || tps <= 0) return null;
  return `${tps.toFixed(2)} tok/s`;
}

function fmtTime(iso) {
  if (!iso) return null;
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return null;
  }
}

/**
 * Compact one-line summary for generation stats.
 * Returns '' when stats are missing (mock mode).
 */
export function formatGenerationStats(stats) {
  if (!stats || typeof stats !== 'object') return '';

  const parts = [];
  if (stats.scopeLabel) parts.push(stats.scopeLabel);
  if (stats.model) parts.push(stats.model);
  if (stats.totalDurationMs != null) parts.push(`总耗时 ${fmtDuration(stats.totalDurationMs)}`);
  if (stats.ttftMs != null) parts.push(`TTFT ${fmtDuration(stats.ttftMs)}`);
  if (stats.loadDurationMs != null && stats.loadDurationMs > 0) parts.push(`加载 ${fmtDuration(stats.loadDurationMs)}`);

  if (stats.promptEvalCount != null || stats.promptEvalDurationMs != null) {
    const dur = fmtDuration(stats.promptEvalDurationMs);
    const spd = fmtSpeed(stats.promptPerSecond);
    const bits = [];
    if (stats.promptEvalCount != null) bits.push(`${stats.promptEvalCount}t`);
    if (dur) bits.push(dur);
    if (spd) bits.push(spd);
    parts.push(`Prefill ${bits.join(' / ')}`);
  }

  if (stats.promptCacheTokens != null && stats.promptCacheTokens > 0) {
    parts.push(`KV命中 ${stats.promptCacheTokens}t`);
  }

  if (stats.evalCount != null || stats.evalDurationMs != null) {
    const dur = fmtDuration(stats.evalDurationMs);
    const spd = fmtSpeed(stats.tokensPerSecond);
    const bits = [];
    if (stats.evalCount != null) bits.push(`${stats.evalCount}t`);
    if (dur) bits.push(dur);
    if (spd) bits.push(spd);
    parts.push(`Decode ${bits.join(' / ')}`);
  } else if (stats.tokensPerSecond != null) {
    parts.push(`Decode ${fmtSpeed(stats.tokensPerSecond)}`);
  }

  if (stats.outputChars != null && stats.outputChars > 0) {
    parts.push(`${stats.outputChars}字`);
  }

  return parts.join(' · ');
}

/**
 * Structured list of detailed metric entries [{ label, value, group }].
 */
export function buildStatsDetails(stats) {
  if (!stats || typeof stats !== 'object') return [];
  const items = [];
  const push = (group, label, value) => {
    if (value === null || value === undefined || value === '') return;
    items.push({ group, label, value: String(value) });
  };

  // 基础信息
  push('模型', '提供商', PROVIDER_LABELS[stats.provider] || stats.provider);
  push('模型', '模型名称', stats.model);
  push('模型', '生成范围', stats.scopeLabel);
  push('模型', '思考档位', stats.thinkLevel ? (THINK_LABELS[stats.thinkLevel] || stats.thinkLevel) : null);
  push('模型', '温度 (temp)', stats.temperature != null ? stats.temperature : null);
  push('模型', '调用方式', stats.stream ? '流式 SSE' : '非流式');
  push('模型', '结束原因', stats.finishReason);
  push('模型', '生成时间', fmtTime(stats.generatedAt));

  // 耗时指标
  push('耗时', '端到端总耗时', fmtDuration(stats.wallDurationMs));
  if (stats.totalDurationMs != null && stats.totalDurationMs !== stats.wallDurationMs) {
    push('耗时', '服务端推理耗时', fmtDuration(stats.totalDurationMs));
  }
  push('耗时', '首字延迟 (TTFT)', fmtDuration(stats.ttftMs));
  push('耗时', '模型加载耗时', fmtDuration(stats.loadDurationMs));

  // Prefill (提示词预填充)
  push('Prefill', '总 Prompt Tokens', stats.promptTokens != null ? `${stats.promptTokens} tokens` : null);
  if (stats.promptEvalCount != null && stats.promptEvalCount !== stats.promptTokens) {
    push('Prefill', '实际计算 Tokens', `${stats.promptEvalCount} tokens`);
  }
  if (stats.promptCacheTokens != null) {
    const rate = stats.promptTokens > 0
      ? ` (${((stats.promptCacheTokens / stats.promptTokens) * 100).toFixed(1)}%)`
      : '';
    push('Prefill', 'KV 缓存命中', `${stats.promptCacheTokens} tokens${rate}`);
  }
  push('Prefill', 'Prefill 耗时', fmtDuration(stats.promptEvalDurationMs));
  push('Prefill', 'Prefill 速度', fmtSpeed(stats.promptPerSecond));
  push('Prefill', '每 Token 耗时', stats.promptMsPerToken != null ? `${stats.promptMsPerToken.toFixed(2)} ms/tok` : null);

  // Decode (输出解码)
  push('Decode', '输出 Tokens', stats.evalCount != null ? `${stats.evalCount} tokens` : null);
  push('Decode', 'Decode 耗时', fmtDuration(stats.evalDurationMs));
  push('Decode', 'Decode 速度', fmtSpeed(stats.tokensPerSecond));
  push('Decode', '每 Token 耗时', stats.evalMsPerToken != null ? `${stats.evalMsPerToken.toFixed(2)} ms/tok` : null);
  push('Decode', '输出字数', stats.outputChars != null ? `${stats.outputChars} 字` : null);

  // 思考 / 总量 / 投机解码
  if (stats.reasoningTokens != null && stats.reasoningTokens > 0) {
    push('其他', '思考 Tokens', `${stats.reasoningTokens} tokens`);
  }
  if (stats.reasoningChars != null && stats.reasoningChars > 0) {
    push('其他', '思考字数', `${stats.reasoningChars} 字`);
  }
  if (stats.totalTokens != null) {
    push('其他', '总 Tokens', `${stats.totalTokens} tokens`);
  }
  if (stats.draftN != null && stats.draftN > 0) {
    const rate = stats.draftAccepted != null
      ? ` (${((stats.draftAccepted / stats.draftN) * 100).toFixed(1)}%)`
      : '';
    push('其他', '投机解码命中', `${stats.draftAccepted ?? 0}/${stats.draftN}${rate}`);
  }

  return items;
}

/**
 * Create a persistent, expandable DOM element showing summary + full parameter grid.
 * @param {object} stats
 * @param {'record'|'chat'} variant
 * @param {object} [opts]
 * @param {boolean} [opts.defaultOpen=false]
 * @returns {HTMLDetailsElement|null}
 */
export function createStatsElement(stats, variant = 'record', opts = {}) {
  const summaryText = formatGenerationStats(stats);
  if (!summaryText) return null;

  const details = document.createElement('details');
  details.className = `stats-card stats-card--${variant}`;
  if (opts.defaultOpen) details.open = true;

  const summary = document.createElement('summary');
  summary.className = 'stats-summary';

  const chips = document.createElement('div');
  chips.className = 'stats-chips';

  const addChip = (label, value, cls = '') => {
    if (value == null || value === '') return;
    const span = document.createElement('span');
    span.className = `stats-chip${cls ? ' ' + cls : ''}`;
    if (label) {
      const k = document.createElement('span');
      k.className = 'stats-chip-k';
      k.textContent = label;
      span.appendChild(k);
    }
    const v = document.createElement('span');
    v.className = 'stats-chip-v';
    v.textContent = value;
    span.appendChild(v);
    chips.appendChild(span);
  };

  if (stats.scopeLabel) addChip('', stats.scopeLabel, 'is-scope');
  if (stats.model) addChip('', stats.model, 'is-model');
  if (stats.totalDurationMs != null) addChip('总', fmtDuration(stats.totalDurationMs));
  if (stats.ttftMs != null) addChip('TTFT', fmtDuration(stats.ttftMs));
  if (stats.promptEvalCount != null || stats.promptEvalDurationMs != null || stats.promptPerSecond != null) {
    const prefillParts = [
      stats.promptEvalCount != null ? `${stats.promptEvalCount}t` : null,
      fmtDuration(stats.promptEvalDurationMs),
      stats.promptPerSecond != null ? `${stats.promptPerSecond.toFixed(1)}t/s` : null,
    ].filter(Boolean);
    addChip('Prefill', prefillParts.join(' · '), 'is-prefill');
  }
  if (stats.promptCacheTokens != null && stats.promptCacheTokens > 0) {
    addChip('KV', `${stats.promptCacheTokens}t`, 'is-cache');
  }
  if (stats.evalCount != null || stats.evalDurationMs != null || stats.tokensPerSecond != null) {
    const decodeParts = [
      stats.evalCount != null ? `${stats.evalCount}t` : null,
      fmtDuration(stats.evalDurationMs),
      stats.tokensPerSecond != null ? `${stats.tokensPerSecond.toFixed(1)}t/s` : null,
    ].filter(Boolean);
    addChip('Decode', decodeParts.join(' · '), 'is-decode');
  }
  if (stats.outputChars != null && stats.outputChars > 0) {
    addChip('字数', `${stats.outputChars}`);
  }

  summary.appendChild(chips);
  const toggleHint = document.createElement('span');
  toggleHint.className = 'stats-toggle-hint';
  toggleHint.textContent = '详情';
  summary.appendChild(toggleHint);
  details.appendChild(summary);

  const body = document.createElement('div');
  body.className = 'stats-grid';
  const entries = buildStatsDetails(stats);
  for (const item of entries) {
    const cell = document.createElement('div');
    cell.className = 'stats-cell';
    const k = document.createElement('span');
    k.className = 'stats-cell-k';
    k.textContent = item.label;
    const v = document.createElement('span');
    v.className = 'stats-cell-v';
    v.textContent = item.value;
    cell.appendChild(k);
    cell.appendChild(v);
    body.appendChild(cell);
  }
  details.appendChild(body);

  return details;
}
