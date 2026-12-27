/**
 * Robust EMR field-update extraction for AI chat replies.
 *
 * Small local models (Qwen, Llama, …) rarely emit perfectly clean JSON when
 * they are asked to update a record. Common defects this module tolerates:
 *
 *   - the JSON is wrapped in prose, or is not the last thing in the reply
 *   - the ``` fence is missing / never closed
 *   - raw line breaks, smart quotes or trailing commas inside the object
 *   - Chinese field labels ("主诉") instead of registry keys ("chief")
 *   - an extra wrapper level ({ "fields": { … } }, { "record": { … } })
 *   - the update is a list of { key, value } pairs
 *
 * Usage:
 *   import { parseEmrUpdate } from '../utils/emrUpdate.js';
 *   const { parsed, cleaned } = parseEmrUpdate(replyText, typeConfig);
 *
 * `parsed` is keyed by registry field key and values are strings, or null when
 * the reply carries no usable record update.
 */

/** Object keys that only wrap the real field map. */
const WRAPPER_KEYS = new Set([
  'fields', 'field', 'record', 'emr', 'data', 'changes', 'updates',
  'update', 'result', 'content', 'medicalrecord',
  '病历', '字段', '内容', '修改', '修改内容', '更新', '结果',
]);

/** Candidate ways to read a value that is a list of key/value pairs. */
const PAIR_KEY_NAMES = ['key', 'field', 'name', '字段', '名称', '项目'];
const PAIR_VALUE_NAMES = ['value', 'content', 'text', '内容', '值', '描述'];

/**
 * Repair JSON that a local model formatted loosely: escape literal newlines and
 * tabs inside strings, and drop trailing commas. Valid JSON is unaffected.
 */
function repairJson(raw) {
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

/** Try every plausible reading of a JSON fragment. Returns null on failure. */
function tryParseJson(fragment) {
  const body = String(fragment || '').trim();
  if (!body) return null;

  const variants = [body];
  if (/[\u201c\u201d\u2018\u2019]/.test(body)) {
    variants.push(body.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'"));
  }
  const repaired = repairJson(body);
  if (!variants.includes(repaired)) variants.push(repaired);
  if (/[\u201c\u201d\u2018\u2019]/.test(body)) {
    variants.push(repairJson(body.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")));
  }

  for (const candidate of variants) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object') return value;
    } catch { /* try the next variant */ }
  }
  return null;
}

/** Index of the close char matching the open char at `start`, or null. */
function findBalancedEnd(text, start, open = '{', close = '}') {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return null;
}

/** Fenced block + every balanced brace group, as { body, start, end }. */
function collectCandidates(text) {
  const out = [];

  const fenceRe = /```[a-zA-Z]*[ \t]*\r?\n?([\s\S]*?)(?:```|$)/g;
  let match;
  while ((match = fenceRe.exec(text)) !== null) {
    out.push({ body: match[1], start: match.index, end: match.index + match[0].length });
  }

  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue;
    const end = findBalancedEnd(text, i);
    if (end === null) {
      out.push({ body: text.slice(i), start: i, end: text.length });
      break;
    }
    out.push({ body: text.slice(i, end + 1), start: i, end: end + 1 });
    i = end;
  }

  // [{ key, value }, …] style updates are arrays, not objects.
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '[') continue;
    if (!/^\[\s*\{/.test(text.slice(i))) continue;
    const end = findBalancedEnd(text, i, '[', ']');
    if (end === null) {
      out.push({ body: text.slice(i), start: i, end: text.length });
      break;
    }
    out.push({ body: text.slice(i, end + 1), start: i, end: end + 1 });
    i = end;
  }

  return out;
}

/** Convert [{ key, value }] / [{ 字段, 内容 }] into a plain object. */
function pairsToObject(items) {
  const out = {};
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    let key;
    let value;
    for (const name of PAIR_KEY_NAMES) {
      if (item[name] != null) { key = item[name]; break; }
    }
    for (const name of PAIR_VALUE_NAMES) {
      if (item[name] != null) { value = item[name]; break; }
    }
    if (key != null) out[String(key)] = value ?? '';
  }
  return out;
}

/** Peel { fields: { … } } / { record: { … } } style wrappers. */
function unwrap(obj) {
  let value = Array.isArray(obj) ? pairsToObject(obj) : obj;
  for (let depth = 0; depth < 3; depth++) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) break;
    const keys = Object.keys(value);
    if (keys.length !== 1) break;
    const only = keys[0];
    const inner = value[only];
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) break;
    if (!WRAPPER_KEYS.has(String(only).trim().toLowerCase())) break;
    value = inner;
  }
  return value;
}

/** Normalise one field value to a newline-joined string (matches the backend). */
function normalizeValueCore(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item == null) return '';
        if (typeof item === 'string') return item;
        if (typeof item === 'object') return Object.values(item).join('：');
        return String(item);
      })
      .filter((item) => item !== '')
      .join('\n');
  }
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => `${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join('\n');
  }
  return String(value);
}

/**
 * Some models double-escape line breaks ("…\\n…"), which would otherwise show
 * up literally in the record. Real backslashes are practically never intended
 * in Chinese medical text, so convert the sequences to real newlines.
 */
function normalizeValue(value) {
  const text = normalizeValueCore(value);
  if (typeof text !== 'string' || !text.includes('\\')) return text;
  return text.replace(/\\r\\n|\\n/g, '\n').replace(/\\t/g, '\t');
}

/** Build a label → key lookup from a registry type config. */
export function buildFieldIndex(typeConfig) {
  const keys = new Set();
  const labelToKey = new Map();
  for (const field of typeConfig?.fields || []) {
    if (!field || !field.key) continue;
    keys.add(field.key);
    if (field.label) labelToKey.set(field.label, field.key);
  }
  return { keys, labelToKey };
}

/** Resolve a model-provided key ("主诉", "chief", "主诉 (chief)") to a field key. */
function resolveFieldKey(rawKey, keys, labelToKey) {
  const original = String(rawKey ?? '').trim();
  if (!original) return null;
  if (keys.has(original)) return original;

  // Quotes / backticks / trailing colon the model may have left in the key.
  const trimmed = original
    .replace(/^[`"'“”‘’\s]+/, '')
    .replace(/[`"'“”‘’\s:：]+$/, '')
    .trim();
  if (keys.has(trimmed)) return trimmed;

  const lower = trimmed.toLowerCase();
  for (const key of keys) {
    if (key.toLowerCase() === lower) return key;
  }
  if (labelToKey.has(trimmed)) return labelToKey.get(trimmed);

  const withoutParen = trimmed.replace(/[（(][^)）]*[)）]/g, '').trim();
  if (labelToKey.has(withoutParen)) return labelToKey.get(withoutParen);

  // "主诉（chief）" / "chief 主诉" style composites — prefer the most specific
  // (longest) label contained in the model's key.
  let bestLabel = null;
  let bestKey = null;
  for (const [label, key] of labelToKey) {
    if (label && trimmed.includes(label) && (!bestLabel || label.length > bestLabel.length)) {
      bestLabel = label;
      bestKey = key;
    }
  }
  if (bestKey) return bestKey;

  // The model may shorten a label ("诊断" for "初步诊断") — pick the shortest
  // matching label so the result is as close as possible.
  for (const [label, key] of labelToKey) {
    if (label && label.includes(trimmed) && (!bestLabel || label.length < bestLabel.length)) {
      bestLabel = label;
      bestKey = key;
    }
  }
  return bestKey;
}

/** Map a parsed object onto registry field keys, dropping unknown keys. */
function mapToFields(obj, keys, labelToKey) {
  const unwrapped = unwrap(obj);
  if (!unwrapped || typeof unwrapped !== 'object' || Array.isArray(unwrapped)) return null;

  const out = {};
  for (const [rawKey, rawValue] of Object.entries(unwrapped)) {
    const key = keys.size === 0 ? rawKey : resolveFieldKey(rawKey, keys, labelToKey);
    if (!key) continue;
    if (keys.size > 0 && !keys.has(key)) continue;
    out[key] = normalizeValue(rawValue);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Strip the consumed JSON (and a dangling fence) out of the reply text. */
function cleanReply(text, candidate) {
  const before = text.slice(0, candidate.start);
  const after = text.slice(candidate.end);
  return `${before}\n${after}`
    .replace(/```[a-zA-Z]*/g, '')
    .replace(/```/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Strip <think>...</think> reasoning blocks emitted by local reasoning models. */
export function stripThinkTags(text) {
  if (!text || typeof text !== 'string') return '';
  // Remove complete <think>...</think> blocks
  let out = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // If an unclosed <think> remains (streaming or truncated), drop from it to the end
  const openIdx = out.search(/<think>/i);
  if (openIdx >= 0) out = out.slice(0, openIdx);
  return out.trim();
}

/**
 * Fallback parser for non-JSON replies formatted as labeled Chinese sections:
 *   主诉：发现右上腹痛2天
 *   **现病史**：患者于2天前...
 *   ## 辅助检查\n暂缺
 *   【术前诊断】急性胆囊炎
 * Only matches exact known labels from the active typeConfig to avoid
 * mis-parsing normal prose.
 */
function parseLabeledText(text, keys, labelToKey) {
  if (!text || labelToKey.size === 0) return null;

  const lines = text.split(/\r?\n/);
  const result = {};
  let currentKey = null;
  let buffer = [];

  const flush = () => {
    if (!currentKey) return;
    const val = buffer.join('\n').trim();
    if (val) result[currentKey] = result[currentKey] ? `${result[currentKey]}\n${val}` : val;
    currentKey = null;
    buffer = [];
  };

  // Exact labels sorted longest-first so "术前诊断" matches before "诊断".
  const labels = Array.from(labelToKey.keys()).sort((a, b) => b.length - a.length);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (currentKey) buffer.push('');
      continue;
    }

    // Remove leading markdown heading/list markers and surrounding bold/brackets
    const stripped = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/^(?:[-*•]|\d+[.、)）])\s*/, '')
      .replace(/^\*{1,2}([^*]+?)\*{1,2}/, '$1')
      .trim();

    let matched = false;
    // Pattern 1: 【标签】内容 或 [标签]内容
    const bracketMatch = stripped.match(/^[【\[]([^】\]]+)[】\]]\s*[：:]?\s*(.*)$/);
    if (bracketMatch) {
      const candidateLabel = bracketMatch[1].trim();
      const k = labelToKey.get(candidateLabel);
      if (k && keys.has(k)) {
        flush();
        currentKey = k;
        if (bracketMatch[2].trim()) buffer.push(bracketMatch[2].trim());
        matched = true;
      }
    }

    // Pattern 2: 标签：内容  或 单独一行标签
    if (!matched) {
      for (const label of labels) {
        if (stripped === label || stripped === `${label}：` || stripped === `${label}:`) {
          flush();
          currentKey = labelToKey.get(label);
          matched = true;
          break;
        }
        const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[：:]\\s*(.*)$`);
        const m = stripped.match(re);
        if (m) {
          flush();
          currentKey = labelToKey.get(label);
          if (m[1].trim()) buffer.push(m[1].trim());
          matched = true;
          break;
        }
      }
    }

    if (!matched && currentKey) {
      buffer.push(rawLine);
    }
  }

  flush();
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * @param {string} content - full assistant reply
 * @param {{ fields?: Array<{key: string, label?: string}> }} [typeConfig]
 *        - registry type config of the record being edited
 * @returns {{ parsed: object|null, cleaned: string }}
 */
export function parseEmrUpdate(content, typeConfig = null) {
  const text = stripThinkTags(content || '');
  if (!text) return { parsed: null, cleaned: '' };

  const { keys, labelToKey } = buildFieldIndex(typeConfig);
  const candidates = collectCandidates(text).sort((a, b) => b.start - a.start);

  for (const candidate of candidates) {
    const parsed = tryParseJson(candidate.body);
    if (!parsed) continue;
    const mapped = mapToFields(parsed, keys, labelToKey);
    if (!mapped) continue;
    return { parsed: mapped, cleaned: cleanReply(text, candidate) };
  }

  // Fallback: extract labeled Chinese sections (主诉：... / ## 现病史 / 【诊断】...)
  const labeled = parseLabeledText(text, keys, labelToKey);
  if (labeled) {
    return { parsed: labeled, cleaned: '' };
  }

  return { parsed: null, cleaned: text };
}
