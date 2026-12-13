/**
 * AI Service Layer
 *
 * Supports three providers:
 *   - OpenAI-compatible (OpenAI, Azure, Ollama, etc.)
 *   - Anthropic Claude
 *   - Google Gemini
 *
 * Exports:
 *   callAI(provider, model, messages, apiKey, baseUrl, onStats?) → string
 *   streamAI(provider, model, messages, apiKey, baseUrl, onStats?) → AsyncGenerator<string>
 *
 *   onStats is called with normalized Ollama timing data when available.
 */

// ──────────────────────────────────────────────
//  Default configurations from environment
// ──────────────────────────────────────────────
const DEFAULTS = {
  openai: {
    baseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    model: process.env.OPENAI_MODEL || "gpt-5.4",
    apiKey: process.env.OPENAI_API_KEY || "",
  },
  claude: {
    baseUrl: "https://api.anthropic.com",
    model: process.env.CLAUDE_MODEL || "claude-sonnet-4-6",
    apiKey: process.env.CLAUDE_API_KEY || "",
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
    apiKey: process.env.GEMINI_API_KEY || "",
  },
  deepseek: {
    baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/v1",
    model: process.env.DEEPSEEK_MODEL || "deepseek-v4-flash",
    apiKey: process.env.DEEPSEEK_API_KEY || "",
  },
  openrouter: {
    baseUrl: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    model: process.env.OPENROUTER_MODEL || "",
    apiKey: process.env.OPENROUTER_API_KEY || "",
  },
  ollama: {
    baseUrl: process.env.OLLAMA_BASE_URL || "http://localhost:11434/v1",
    model: process.env.OLLAMA_MODEL || "qwen3:1.7b",
    apiKey: process.env.OLLAMA_API_KEY || "",
  },
  custom: {
    baseUrl: process.env.CUSTOM_BASE_URL || "",
    model: process.env.CUSTOM_MODEL || "",
    apiKey: process.env.CUSTOM_API_KEY || "",
  },
};

// ──────────────────────────────────────────────
//  Helpers – build request payload per provider
// ──────────────────────────────────────────────

/**
 * Normalise provider string (accept "openai", "claude", "gemini").
 * Falls back to DEFAULT_PROVIDER env or "openai".
 */
function resolveProvider(provider) {
  const p = (
    provider ||
    process.env.DEFAULT_PROVIDER ||
    "openai"
  ).toLowerCase();
  if (p === "anthropic") return "claude";
  if (p === "deepseek" || p === "ollama" || p === "openrouter" || p === "custom") return p;
  if (!["openai", "claude", "gemini", "deepseek", "openrouter", "ollama", "custom"].includes(p)) return "openai";
  return p;
}

/**
 * Sampling temperature. Local models follow structured instructions (and emit
 * valid JSON) far more reliably at a low temperature, so Ollama defaults to
 * 0.2. Cloud providers keep their own default unless AI_TEMPERATURE is set.
 */
function resolveTemperature(provider, override) {
  const raw = override != null ? override : process.env.AI_TEMPERATURE;
  if (raw != null && raw !== "") {
    // Opt-out: send no temperature at all and let the model/server default win
    // (Ollama Modelfile PARAMETER temperature / provider built-in default).
    if (/^(default|off|none|inherit|model)$/i.test(String(raw).trim())) return null;
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0 && value <= 2) return value;
  }
  return provider === "ollama" ? 0.2 : null;
}

/**
 * Build the fetch URL, headers, and body for a given provider.
 */
function buildRequest({
  provider: rawProvider,
  model,
  messages,
  apiKey,
  baseUrl,
  stream = false,
  temperature = null,
  jsonMode = false,
  jsonSchema = null,
}) {
  const provider = resolveProvider(rawProvider);
  const config = DEFAULTS[provider];
  const resolvedKey = apiKey || config.apiKey;
  const resolvedBase = baseUrl || config.baseUrl;
  const resolvedModel = model || config.model;
  const temp = resolveTemperature(provider, temperature);

  let url, headers, body;

  switch (provider) {
    case "ollama": {
      // Use Ollama's native /api/chat endpoint so the final chunk contains
      // timing stats (prompt_eval_duration, eval_duration, etc.). The OpenAI
      // compatibility layer does not expose those fields.
      const nativeBase = (
        process.env.OLLAMA_NATIVE_BASE_URL ||
        resolvedBase.replace(/\/v1\/?$/, "")
      ).replace(/\/+$/, "");
      url = `${nativeBase}/api/chat`;
      headers = { "Content-Type": "application/json" };
      if (resolvedKey) headers.Authorization = `Bearer ${resolvedKey}`;
      body = {
        model: resolvedModel,
        messages,
        stream,
        // Ollama reads sampling parameters from `options`, unlike the
        // OpenAI-compatible endpoint which takes them at the top level.
        options: {},
      };
      // qwen3 等模型默认开启「思考」，在 CPU 推理下会先输出上千个隐藏
      // reasoning token（且 content 始终为空，导致生成失败/看似无响应）。
      // 默认关闭；需要质量优先时在 .env 设置 OLLAMA_THINK=true。
      if (process.env.OLLAMA_THINK !== "true") {
        body.think = false;
      }
      if (temp != null) body.options.temperature = temp;
      // top_p is optional and off by default: unset = Ollama's own default.
      // Set OLLAMA_TOP_P=0.9 (0~1) in .env to pin it explicitly.
      const topP = Number(process.env.OLLAMA_TOP_P);
      if (Number.isFinite(topP) && topP > 0 && topP <= 1) body.options.top_p = topP;
      // Ollama's default context window is small (4k tokens for many models).
      // Long EMR prompts plus chat history can exceed it, and a truncated
      // prompt makes the model ignore instructions. Raise it via .env.
      const numCtx = Number(process.env.OLLAMA_NUM_CTX);
      if (Number.isFinite(numCtx) && numCtx > 0) body.options.num_ctx = numCtx;
      if (Object.keys(body.options).length === 0) delete body.options;
      // Keep the local model warm in memory across requests so consecutive
      // generations avoid cold model reload latency.
      const rawKeepAlive = process.env.OLLAMA_KEEP_ALIVE;
      if (rawKeepAlive == null || rawKeepAlive === "") {
        body.keep_alive = "15m";
      } else if (!/^(default|off|none|false)$/i.test(rawKeepAlive.trim())) {
        body.keep_alive = rawKeepAlive.trim();
      }
      // Grammar-constrained JSON (or JSON Schema when provided): guarantees a
      // parseable object with the expected fields even from a tiny model.
      // Only used by the record-generation path, never by the general chat.
      if (jsonMode) {
        const useSchema = jsonSchema && process.env.OLLAMA_JSON_SCHEMA !== "false";
        body.format = useSchema ? jsonSchema : "json";
      }
      break;
    }

    // ──── OpenAI / DeepSeek / OpenRouter / Custom OpenAI-compatible ────
    case "openai":
    case "deepseek":
    case "openrouter":
    case "custom": {
      url = `${resolvedBase.replace(/\/+$/, "")}/chat/completions`;
      headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${resolvedKey}`,
      };
      body = {
        model: resolvedModel,
        messages,
        stream,
      };
      if (temp != null) body.temperature = temp;
      // Opt-in only: not every OpenAI-compatible server accepts this field.
      if (jsonMode && process.env.AI_JSON_MODE === "true") {
        body.response_format = { type: "json_object" };
      }
      break;
    }

    // ──── Anthropic Claude ────
    case "claude": {
      url = `${resolvedBase.replace(/\/+$/, "")}/v1/messages`;
      headers = {
        "Content-Type": "application/json",
        "x-api-key": resolvedKey,
        "anthropic-version": "2023-06-01",
      };
      // Claude separates system prompt from messages
      let system;
      const claudeMessages = messages
        .filter((m) => {
          if (m.role === "system") {
            system = m.content;
            return false;
          }
          return true;
        })
        .map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        }));
      body = {
        model: resolvedModel,
        messages: claudeMessages,
        max_tokens: 4096,
        stream,
      };
      if (system) body.system = system;
      if (temp != null) body.temperature = Math.min(1, temp);
      break;
    }

    // ──── Google Gemini ────
    case "gemini": {
      const endpoint = stream ? "streamGenerateContent" : "generateContent";
      // Remove trailing slash from baseUrl if present
      const cleanBase = resolvedBase.replace(/\/+$/, "");
      const altParam = stream ? "&alt=sse" : "";
      url = `${cleanBase}/models/${resolvedModel}:${endpoint}?key=${resolvedKey}${altParam}`;
      headers = { "Content-Type": "application/json" };

      // Gemini uses {contents} instead of {messages}, system_instruction is separate
      let systemInstruction;
      const contents = messages
        .filter((m) => {
          if (m.role === "system") {
            systemInstruction = m.content;
            return false;
          }
          return true;
        })
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        }));

      body = {
        contents,
        generationConfig: {
          maxOutputTokens: 4096,
          temperature: temp != null ? temp : 0.7,
        },
      };
      if (systemInstruction) {
        body.system_instruction = { parts: [{ text: systemInstruction }] };
      }
      break;
    }

    default:
      throw new Error(`Unsupported provider: ${provider}`);
  }

  return { url, headers, body };
}

/**
 * Extract response text from provider-specific JSON response (non-streaming).
 */
function extractResponseText(provider, data) {
  switch (provider) {
    case "openai":
    case "deepseek":
    case "openrouter":
    case "custom":
      return data.choices?.[0]?.message?.content || "";
    case "ollama":
      return data.message?.content || "";
    case "claude":
      return data.content?.map((c) => c.text).join("") || "";
    case "gemini":
      return (
        data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || ""
      );
    default:
      return "";
  }
}

/**
 * Extract a text chunk from a single SSE data line (streaming).
 * Returns null if the line is not a text-carrying event.
 */
function extractStreamChunk(provider, parsed) {
  if (!parsed) return null;

  switch (provider) {
    case "openai":
    case "deepseek":
    case "openrouter":
    case "custom": {
      const choice = parsed.choices?.[0];
      if (!choice) return null;
      // Finish reason indicates end
      if (choice.finish_reason) return null;
      return choice.delta?.content || null;
    }
    case "ollama": {
      // Native Ollama puts the text in message.content. The final done:true
      // chunk usually has empty content, but keep it if the model sent a token.
      return parsed.message?.content || null;
    }
    case "claude": {
      if (parsed.type === "content_block_delta" && parsed.delta?.text) {
        return parsed.delta.text;
      }
      return null;
    }
    case "gemini": {
      // Streaming returns array [{$ref, candidates}], non-streaming returns object
      const chunk = Array.isArray(parsed) ? parsed[0] : parsed;
      const text = chunk?.candidates?.[0]?.content?.parts?.[0]?.text;
      return text || null;
    }
    default:
      return null;
  }
}

/**
 * Normalize Ollama native stats. Durations are nanoseconds in the API;
 * convert to milliseconds and compute tokens/second.
 */
function normalizeOllamaStats(data) {
  const ms = (ns) => (typeof ns === "number" && Number.isFinite(ns) ? ns / 1e6 : null);
  const evalCount = typeof data.eval_count === "number" ? data.eval_count : null;
  const evalDurationMs = ms(data.eval_duration);
  return {
    provider: "ollama",
    totalDurationMs: ms(data.total_duration),
    loadDurationMs: ms(data.load_duration),
    promptEvalCount: typeof data.prompt_eval_count === "number" ? data.prompt_eval_count : null,
    promptEvalDurationMs: ms(data.prompt_eval_duration),
    evalCount,
    evalDurationMs,
    tokensPerSecond: evalCount != null && evalDurationMs
      ? evalCount / (evalDurationMs / 1000)
      : null,
  };
}

// ──────────────────────────────────────────────
//  Timeout / abort helpers
// ──────────────────────────────────────────────

/**
 * Read a timeout from .env. `0`, `off`, `none` or `disabled` means "no limit"
 * — the request is only cancelled when the client disconnects.
 */
function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const trimmed = raw.trim();
  if (/^(0|off|none|disabled|false)$/i.test(trimmed)) return 0;
  const v = Number(trimmed);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function makeAbortError(name, message) {
  if (typeof DOMException === "function") return new DOMException(message, name);
  const err = new Error(message);
  err.name = name;
  return err;
}

/**
 * One AbortController shared by a request. For streams the timer is an
 * *idle* timeout: call reset() every time a chunk arrives, so a slow but
 * progressing local generation is never killed. An optional external signal
 * (client disconnect) also aborts the upstream request.
 */
function createAbortGuard({ timeoutMs = 0, idleMs = 0, externalSignal = null }) {
  const controller = new AbortController();
  let timer = null;

  const abortWith = (name, message) => {
    if (controller.signal.aborted) return;
    controller.abort(makeAbortError(name, message));
  };

  const arm = (ms) => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (ms > 0) {
      timer = setTimeout(
        () => abortWith("TimeoutError", idleMs > 0 ? "AI stream idle timeout" : "AI request timeout"),
        ms,
      );
    }
  };

  arm(idleMs > 0 ? idleMs : timeoutMs);

  const reset = () => {
    if (idleMs > 0) arm(idleMs);
  };

  const onExternalAbort = () => abortWith("AbortError", "客户端已断开连接，请求已取消");
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  return {
    signal: controller.signal,
    reset,
    cleanup() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    },
  };
}

/** Translate undici's raw timeout message into an actionable Chinese one. */
function friendlyTimeoutError(err, provider, ms, isStream) {
  const message = err?.message || "";
  const isTimeout =
    err?.name === "TimeoutError" ||
    /aborted due to timeout|idle timeout/i.test(message);
  if (!isTimeout) return err;

  const secs = Math.max(1, Math.round(ms / 1000));
  const who = provider === "ollama" ? "本地模型" : "模型服务";
  const what = isStream
    ? `${who} ${secs} 秒内没有输出新内容`
    : `请求在 ${secs} 秒内未完成`;
  const envKey = isStream ? "AI_STREAM_IDLE_TIMEOUT_MS" : "AI_CALL_TIMEOUT_MS";
  return new Error(
    `[${provider}] ${what}，已自动中断。可在 .env 调大 ${envKey} 后重启服务。`,
  );
}

// ──────────────────────────────────────────────
//  SSE line reader (async generator)
// ──────────────────────────────────────────────

async function* readSSEStream(body, provider, onStats, onActivity = null) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  // Parses one line. Returns { done: true } for the end sentinel, { chunk }
  // for a text chunk, or null when the line carries no text.
  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("event:")) return null;

    let payload;
    if (trimmed.startsWith("data:")) {
      payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") return { done: true };
    } else if (provider === "ollama") {
      // Native Ollama streams NDJSON (one JSON object per line).
      payload = trimmed;
    } else {
      return null;
    }

    try {
      const parsed = JSON.parse(payload);
      if (provider === "ollama" && parsed.done && onStats) {
        onStats(normalizeOllamaStats(parsed));
      }
      const chunk = extractStreamChunk(provider, parsed);
      return chunk ? { chunk } : null;
    } catch {
      // Skip malformed JSON lines
      return null;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (onActivity) onActivity();

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      // Keep the last partial line in the buffer
      buffer = lines.pop() || "";

      for (const line of lines) {
        const result = handleLine(line);
        if (!result) continue;
        if (result.done) return;
        if (result.chunk) yield result.chunk;
      }
    }

    // Process remaining buffer content
    if (buffer.trim()) {
      const result = handleLine(buffer);
      if (result && !result.done && result.chunk) yield result.chunk;
    }
  } finally {
    reader.releaseLock();
  }
}

// ──────────────────────────────────────────────
//  Exported API
// ──────────────────────────────────────────────

const { mockCallAI, mockStreamAI } = require("./ai-mock");

function hasApiKey(provider, apiKey) {
  const resolved = resolveProvider(provider);
  // Ollama 是本地服务，不需要 API Key
  if (resolved === "ollama") return true;
  if (apiKey) return true;
  const config = DEFAULTS[resolved];
  if (config && config.apiKey) return true;
  return false;
}

async function callAI(provider, model, messages, apiKey, baseUrl, onStats = null, options = {}) {

  // Use mock mode if no API key
  if (!hasApiKey(provider, apiKey)) {
    return mockCallAI(messages);
  }

  const resolvedProvider = resolveProvider(provider);
  const { url, headers, body } = buildRequest({
    provider,
    model,
    messages,
    apiKey,
    baseUrl,
    stream: false,
    temperature: options.temperature ?? null,
    jsonMode: options.jsonMode === true,
    jsonSchema: options.jsonSchema || null,
  });

  // Local models on CPU can take several minutes; cloud APIs are much faster.
  const timeoutMs =
    options.timeoutMs !== undefined
      ? options.timeoutMs
      : envMs("AI_CALL_TIMEOUT_MS", 0); // 0 = no limit

  let lastError;

  // Simple retry: attempt up to 2 times
  for (let attempt = 0; attempt < 2; attempt++) {
    const guard = createAbortGuard({
      timeoutMs,
      externalSignal: options.signal || null,
    });
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: guard.signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        throw new Error(
          `[${resolvedProvider}] HTTP ${response.status}: ${response.statusText} — ${errorText.slice(0, 200)}`,
        );
      }

      const data = await response.json();
      if (resolvedProvider === "ollama" && onStats) {
        onStats(normalizeOllamaStats(data));
      }
      const text = extractResponseText(resolvedProvider, data);
      if (!text) {
        throw new Error(`[${resolvedProvider}] Empty response from API`);
      }
      return text;
    } catch (err) {
      lastError = friendlyTimeoutError(err, resolvedProvider, timeoutMs, false);
      // The client disconnected — retrying would only waste CPU.
      if (options.signal?.aborted) throw lastError;
      if (attempt === 0) {
        // Wait 1s before retrying on first failure
        await new Promise((r) => setTimeout(r, 1000));
      }
    } finally {
      guard.cleanup();
    }
  }

  throw lastError;
}

/**
 * Streaming AI call.
 * Returns an AsyncGenerator that yields text chunks.
 *
 * options.signal          – abort when the client disconnects
 * options.idleTimeoutMs   – abort when no chunk arrives for this long
 */
async function* streamAI(provider, model, messages, apiKey, baseUrl, onStats = null, options = {}) {

  // Use mock mode if no API key
  if (!hasApiKey(provider, apiKey)) {
    yield* mockStreamAI(messages);
    return;
  }

  const resolvedProvider = resolveProvider(provider);
  const { url, headers, body } = buildRequest({
    provider,
    model,
    messages,
    apiKey,
    baseUrl,
    stream: true,
    temperature: options.temperature ?? null,
    jsonMode: options.jsonMode === true,
    jsonSchema: options.jsonSchema || null,
  });

  // Covers both the initial prefill (no bytes yet) and long pauses.
  const idleMs =
    options.idleTimeoutMs !== undefined
      ? options.idleTimeoutMs
      : envMs("AI_STREAM_IDLE_TIMEOUT_MS", 0); // 0 = no limit

  const guard = createAbortGuard({
    idleMs,
    externalSignal: options.signal || null,
  });

  try {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: guard.signal,
      });
    } catch (err) {
      throw friendlyTimeoutError(err, resolvedProvider, idleMs, true);
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `[${resolvedProvider}] HTTP ${response.status}: ${response.statusText} — ${errorText.slice(0, 200)}`,
      );
    }

    if (!response.body) {
      throw new Error(
        `[${resolvedProvider}] Response body is null (streaming not supported)`,
      );
    }

    yield* readSSEStream(response.body, resolvedProvider, onStats, guard.reset);
  } catch (err) {
    throw friendlyTimeoutError(err, resolvedProvider, idleMs, true);
  } finally {
    guard.cleanup();
  }
}

module.exports = { callAI, streamAI, resolveProvider, hasApiKey, buildRequest };
