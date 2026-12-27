/**
 * ChatArea — streaming AI chat panel.
 *
 * Manages the chat input, send button, and message display.
 * Uses api.chatStream() for real-time streaming responses.
 *
 * Usage:
 *   import { ChatArea } from './components/ChatArea.js';
 *   const chat = new ChatArea(
 *     document.getElementById('chatMessages'),
 *     document.getElementById('chatInput'),
 *     document.getElementById('btnSend'),
 *   );
 *   await chat.render();
 */
import { store } from '../store.js';
import * as api from '../services/api.js';
import { createStatsElement } from '../utils/stats.js';
import { getPatientInfo } from '../utils/patient.js';
import { parseEmrUpdate, stripThinkTags } from '../utils/emrUpdate.js';

// Keep the chat prompt bounded so prefill time does not grow with history.
const MAX_HISTORY_MESSAGES = 8;
const MAX_HISTORY_CHARS = 2400;

// Explicit "write the whole record again" intent, even when the record is not
// empty. Single-field edits ("生成鉴别诊断") deliberately do NOT match.
const FULL_RECORD_RE = /(重新生成|重新写|重写|整份病历|完整病历|全部字段|从头写)/;

// A plain question ("…怎么办？") on an empty record must be answered, not turn
// into a full-record generation. Only clear question endings are treated as
// questions so pasted case descriptions keep working.
const QUESTION_RE = /[?？]\s*$|[吗呢么]$/;

/** Compact patient description used in the chat system prompt. */
function _formatPatient(p) {
  if (!p) return '';
  const parts = [];
  if (p.name) parts.push(`姓名 ${p.name}`);
  if (p.gender) parts.push(`性别 ${p.gender}`);
  if (p.age) parts.push(`年龄 ${p.age}岁`);
  if (p.bedNo) parts.push(`床号 ${p.bedNo}`);
  return parts.join('，');
}

/**
 * Trim a partially streamed reply down to its human-readable part: drop
 * everything from the first ``` fence, or from a trailing bare JSON object.
 * The full text is still kept internally so the field update can be parsed.
 */
function _visibleStreamText(text) {
  if (!text) return '';
  const clean = stripThinkTags(text);
  if (!clean) return '';
  const trimmed = clean.trimStart();
  // Some prompts make the model answer with JSON only (no prose, no fence).
  // Nothing is readable there, so the caller shows a progress hint instead.
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return '';

  const fence = clean.indexOf('```');
  let visible = fence >= 0 ? clean.slice(0, fence) : clean;
  const bare = visible.search(/\n\s*\{|\{\s*"/);
  if (bare >= 0) visible = visible.slice(0, bare);
  return visible.trimEnd();
}

/**
 * Collapse an exact duplicate of the whole text ("X X" → "X").
 * Small local models occasionally emit the same answer twice; showing it
 * once keeps the chat readable. Only exact repetitions are collapsed.
 */
function _dedupeRepeatedText(text) {
  const t = (text || '').trim();
  if (t.length < 40) return text;
  const min = Math.floor(t.length * 0.4);
  const max = Math.floor(t.length * 0.6);
  for (let cut = min; cut <= max; cut++) {
    const a = t.slice(0, cut).trim();
    const b = t.slice(cut).trim();
    if (a && a === b) return a;
  }
  return text;
}

export class ChatArea {
  constructor(containerEl, inputEl, sendBtnEl) {
    this.container = containerEl;
    this.input = inputEl;
    this.sendBtn = sendBtnEl;
    this._unsub = [];
    this._abortController = null;
    // DOM node of the text inside the currently streaming bubble. Updating
    // this node directly avoids re-rendering the whole chat on every token
    // (which restarts every bubble's fade-in animation → visible flicker).
    this._streamTextEl = null;
    this._streamFrame = null;
    this._targetFieldKey = '';
    this._targetBarEl = null;
    this._targetSelectEl = null;
    this._refHintEl = null;
    this._statsOpenMap = new Map();
  }

  _chatStorageKey(patientId = store.state.currentPatient?.id) {
    return `emr_chat_history_${patientId || 'default'}`;
  }

  _saveChatHistory(messages = store.state.chatMessages, patientId = store.state.currentPatient?.id) {
    try {
      const list = (messages || [])
        .filter((m) => m && !m.streaming && m.content)
        .slice(-60)
        .map((m) => ({
          role: m.role,
          content: m.content,
          timestamp: m.timestamp,
          ...(m.stats ? { stats: m.stats } : {}),
          ...(m.appliedToRecord ? { appliedToRecord: true } : {}),
        }));
      localStorage.setItem(this._chatStorageKey(patientId), JSON.stringify(list));
    } catch { /* quota or private mode */ }
  }

  _loadChatHistory(patientId = store.state.currentPatient?.id) {
    try {
      const raw = localStorage.getItem(this._chatStorageKey(patientId));
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  // ────────────────────────────────────────────────────────────────
  //  Initialisation
  // ────────────────────────────────────────────────────────────────

  async render() {
    this._setupEventListeners();
    this._renderTargetBar();
    this._subscribeToStore();
    const restored = this._loadChatHistory();
    if (restored.length > 0 && (!store.state.chatMessages || store.state.chatMessages.length === 0)) {
      store.setState({ chatMessages: restored });
    } else {
      this.renderMessages();
    }
    this._updateInputState();
  }

  // ────────────────────────────────────────────────────────────────
  //  Event bindings
  // ────────────────────────────────────────────────────────────────

  _setupEventListeners() {
    // Send button
    this._boundSend = () => this.sendMessage();
    this.sendBtn.addEventListener('click', this._boundSend);

    // Keyboard – Enter or Ctrl+Enter sends, Shift+Enter reserved for newline
    this._boundKeydown = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || !e.shiftKey)) {
        e.preventDefault();
        this.sendMessage();
      }
    };
    this.input.addEventListener('keydown', this._boundKeydown);

    // Auto-grow textarea height
    this._boundInput = () => {
      if (this.input.tagName === 'TEXTAREA') {
        this.input.style.height = 'auto';
        this.input.style.height = Math.min(110, this.input.scrollHeight) + 'px';
      }
    };
    this.input.addEventListener('input', this._boundInput);

    // Clear chat button
    this._clearBtn = document.getElementById('btnClearChat');
    this._boundClear = () => {
      if (store.state.loading) return;
      if (!store.state.chatMessages || store.state.chatMessages.length === 0) {
        store.toast('info', '当前暂无对话记录');
        return;
      }
      const overlay = document.createElement('div');
      overlay.className = 'pm-modal-overlay';
      overlay.innerHTML = `
        <div class="pm-confirm-dialog">
          <div class="pm-confirm-title">确认清空对话</div>
          <div class="pm-confirm-text">确定要清空当前 AI 对话记录吗？<br/>此操作无法恢复。</div>
          <div class="pm-confirm-actions">
            <button type="button" class="pm-btn pm-btn-cancel" id="confirmCancel">取消</button>
            <button type="button" class="pm-btn pm-btn-danger" id="confirmDelete">清空</button>
          </div>
        </div>
      `;
      const close = () => overlay.remove();
      overlay.querySelector('#confirmCancel').addEventListener('click', close);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close();
      });
      overlay.querySelector('#confirmDelete').addEventListener('click', () => {
        close();
        this._statsOpenMap.clear();
        store.setState({ chatMessages: [] });
        this._saveChatHistory([]);
        store.toast('info', '已清空对话记录');
      });
      document.getElementById('modalContainer').appendChild(overlay);
    };
    this._clearBtn?.addEventListener('click', this._boundClear);
  }

  // ────────────────────────────────────────────────────────────────
  //  Store subscriptions
  // ────────────────────────────────────────────────────────────────

  _subscribeToStore() {
    this._unsub.push(
      store.subscribe('chatMessages', () => this.renderMessages()),
    );
    this._unsub.push(
      store.subscribe('loading', () => this._updateInputState()),
    );
    this._unsub.push(
      store.subscribe('currentDisease', () => this._updateInputState()),
    );
    this._unsub.push(
      store.subscribe('activeType', () => {
        this._updateTargetBar();
        if (!store.state.loading) this.renderMessages();
      }),
    );
    this._unsub.push(
      store.subscribe('recordRegistry', () => this._updateTargetBar()),
    );
    this._unsub.push(
      store.subscribe('contextSelection', () => this._updateRefHint()),
    );
    this._unsub.push(
      store.subscribe('currentPatient', (next, prev) => {
        if ((next?.id || '') === (prev?.id || '')) return;
        this._statsOpenMap.clear();
        const restored = this._loadChatHistory(next?.id);
        store.setState({ chatMessages: restored });
      }),
    );
  }

  /** Render the single-field chat target selector above the chat input (firstCourse only). */
  _renderTargetBar() {
    const outerArea = this.input?.closest('.chat-input-area');
    const composerWrap = this.input?.closest('.chat-composer-wrap');
    if (!outerArea || !composerWrap) return;
    if (this._targetBarEl) {
      this._updateTargetBar();
      return;
    }

    const bar = document.createElement('div');
    bar.className = 'chat-target-bar';
    bar.id = 'chatTargetBar';
    bar.hidden = true;
    bar.innerHTML = `
      <label for="chatTargetField">修改目标：</label>
      <select id="chatTargetField"></select>
      <span class="chat-ref-hint" id="chatRefHint"></span>
    `;
    outerArea.insertBefore(bar, composerWrap);

    this._targetBarEl = bar;
    this._targetSelectEl = bar.querySelector('#chatTargetField');
    this._refHintEl = bar.querySelector('#chatRefHint');

    this._targetSelectEl.addEventListener('change', () => {
      this._targetFieldKey = this._targetSelectEl.value || '';
      this._highlightTargetField(this._targetFieldKey);
    });

    this._ctxPillEl = document.getElementById('chatCtxPill');
    this._ctxPillEl?.addEventListener('click', () => {
      const refBar = document.getElementById('emrRefBar');
      if (refBar) {
        refBar.classList.add('is-pulse');
        setTimeout(() => refBar.classList.remove('is-pulse'), 900);
      }
    });

    this._updateTargetBar();
  }

  _highlightTargetField(fieldKey) {
    document.querySelectorAll('#dynamicPreview .emr-section.is-targeted')
      .forEach((el) => el.classList.remove('is-targeted'));
    if (!fieldKey) return;
    const targetEl = document.querySelector(`#dynamicPreview .emr-section[data-field="${CSS.escape(fieldKey)}"]`);
    if (targetEl) {
      targetEl.classList.add('is-targeted');
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  _updateTargetBar() {
    if (!this._targetBarEl || !this._targetSelectEl) return;
    const activeType = store.state.activeType || 'firstCourse';
    const typeConfig = store.getTypeConfig(activeType);
    if (!typeConfig || typeConfig.enabled === false) {
      this._targetBarEl.hidden = true;
      this._targetFieldKey = '';
      return;
    }

    const fields = (typeConfig.fields || []).filter(
      (f) => f.enabled !== false && !/(signed|signature)$/i.test(f.key),
    );
    const prev = this._targetFieldKey;
    this._targetSelectEl.innerHTML = [
      '<option value="">全部字段（自由对话）</option>',
      ...fields.map((f) => `<option value="${f.key}">${f.label}</option>`),
    ].join('');
    if (prev && fields.some((f) => f.key === prev)) {
      this._targetSelectEl.value = prev;
    } else {
      this._targetFieldKey = '';
      this._targetSelectEl.value = '';
    }
    this._targetBarEl.hidden = false;
    this._updateRefHint();
  }

  _updateRefHint() {
    const activeType = store.state.activeType || 'firstCourse';
    const ownCount = store.getSelectedContextFields(activeType).length;
    const crossCount = store.getCrossTabSelectedCount(activeType);
    const total = ownCount + crossCount;
    if (this._refHintEl) {
      if (total === 0) {
        this._refHintEl.textContent = '';
      } else {
        this._refHintEl.textContent = this._targetFieldKey ? '已锁定联动' : '';
      }
    }
    if (this._ctxPillEl) {
      this._ctxPillEl.textContent = total > 0 ? `已注入 ${total} 项参考` : '0 项参考';
      this._ctxPillEl.classList.toggle('has-ref', total > 0);
    }
  }

  // ────────────────────────────────────────────────────────────────
  //  Input state
  // ────────────────────────────────────────────────────────────────

  _updateInputState() {
    const loading = store.state.loading;
    const hasDisease = !!store.state.currentDisease;

    this.input.disabled = loading || !hasDisease;
    this.sendBtn.disabled = loading || !hasDisease;

    if (loading) {
      this.input.placeholder = 'AI 处理中...';
    } else if (!hasDisease) {
      this.input.placeholder = '请先选择疾病以开始对话';
    } else {
      this.input.placeholder = '输入消息... (Enter 发送)';
    }
  }

  // ────────────────────────────────────────────────────────────────
  //  Send message (streaming)
  // ────────────────────────────────────────────────────────────────

  /**
   * Build the API message array with a bounded recent-history window.
   * Keeps the most recent messages, always keeps the latest message, and
   * drops leading assistant messages so the conversation starts cleanly.
   */
  _buildApiMessages() {
    const all = store.state.chatMessages
      .filter((m) => m.content)
      .map((m) => ({ role: m.role, content: m.content }));

    const kept = [];
    let chars = 0;
    for (let i = all.length - 1; i >= 0; i--) {
      const msg = all[i];
      if (kept.length >= MAX_HISTORY_MESSAGES) break;
      if (kept.length > 0 && chars + msg.content.length > MAX_HISTORY_CHARS) break;
      kept.unshift(msg);
      chars += msg.content.length;
    }

    while (kept.length > 0 && kept[0].role === 'assistant') kept.shift();
    return kept;
  }

  async sendMessage() {
    const text = this.input.value.trim();
    if (!text || store.state.loading) return;

    // 1. Append user message
    const userMsg = {
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };
    store.setState({ chatMessages: [...store.state.chatMessages, userMsg] });
    this.input.value = '';
    if (this.input.tagName === 'TEXTAREA') this.input.style.height = 'auto';

    // 2. Create placeholder AI message for streaming
    const aiMsg = {
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      streaming: true,
    };
    let msgs = [...store.state.chatMessages, aiMsg];
    store.setState({ chatMessages: msgs, loading: true, loadingLabel: 'AI 思考中...', error: null });

    // 3. Build messages array for the API (bounded recent history)
    const apiMessages = this._buildApiMessages();

    // 4. Attach the task-appropriate system prompt + the current record.
    //    The record goes into the latest user message (not the system
    //    prompt) so the system prefix stays byte-identical between turns
    //    and Ollama can reuse its KV cache — this is the main first-token
    //    latency win for local models.
    const lockedField = this._targetFieldKey || '';
    await this._attachSystemContext(apiMessages, text, lockedField);

    let raw = '';
    try {
      // 5. Streaming call
      const result = await api.chatStream(apiMessages, (chunk) => {
        raw += chunk;
        // Update only the text node of the streaming bubble. Writing to the
        // store here would re-render every message on every token.
        this._appendStreamChunk(raw);
      });
      const fullContent = result.text;

      // 6. Mark streaming as complete. Extract the JSON update block and
      //    show only the human-readable part in the chat bubble (otherwise
      //    the record content is repeated verbatim in the JSON block).
      this._cancelStreamFrame();
      const final = [...store.state.chatMessages];
      const last = final[final.length - 1];
      if (last && last.role === 'assistant') {
        delete last.streaming;
        if (result.stats) last.stats = result.stats;

        const update = this._parseEmrUpdate(fullContent);
        if (update.parsed && store.state.currentDisease) {
          const applied = this._applyEmrUpdate(update.parsed, lockedField);
          if (applied) last.appliedToRecord = true;
          last.content = update.cleaned
            || (applied ? this._describeUpdate(update.parsed) : stripThinkTags(fullContent));
        } else {
          last.content = update.cleaned || stripThinkTags(fullContent);
        }
        last.content = _dedupeRepeatedText(last.content);

        store.setState({ chatMessages: final });
        this._saveChatHistory(final);
      }
    } catch (err) {
      // 6. Error — toast + stop streaming UI
      this._cancelStreamFrame();
      store.toast('error', err.message);

      const msgs = [...store.state.chatMessages];
      const last = msgs[msgs.length - 1];
      if (last && last.role === 'assistant' && last.streaming) {
        // Chunks were only painted into the DOM, not written to the store.
        // Put the visible partial text back before deciding whether to keep
        // the bubble.
        last.content = _visibleStreamText(raw);
        if (!last.content) {
          // Empty placeholder — remove it
          msgs.pop();
        } else {
          // Partial content — keep but stop streaming indicator
          delete last.streaming;
        }
      }
      store.setState({ chatMessages: msgs, error: err.message });
      this._saveChatHistory(msgs);
    } finally {
      store.setState({ loading: false, loadingLabel: '' });
    }
  }

  /**
   * Attach the system prompt that matches the current task, and the current
   * record to the latest user message.
   *
   * Two modes — local models follow explicit, field-complete instructions far
   * better than a generic "modify the record" prompt:
   *
   *  - WRITE (record empty, or the user asked for a full rewrite): reuse the
   *    PromptEditor template that the 🔄 重新生成 button uses, so chat
   *    generation gets the same field-by-field writing requirements and custom
   *    template edits apply to both paths. Falls back to the registry
   *    descriptions if the preview cannot be fetched.
   *  - EDIT (record exists): compact prompt that lists every field's writing
   *    requirements but asks for an output containing ONLY the changed fields.
   *
   * Design goals:
   *  - Stable system prefix across turns → Ollama KV-cache reuse → faster
   *    first token on CPU inference.
   *  - Include patient info (name/gender/age/bed) so the AI writes with the
   *    real patient context.
   *  - Never repeat the whole record in the reply: JSON carries the fields.
   */
  async _attachSystemContext(apiMessages, userText = '', lockedField = '') {
    const disease = store.state.currentDisease;
    if (!disease) return;

    const activeType = store.state.activeType || 'firstCourse';
    const typeConfig = store.getTypeConfig(activeType);
    if (!typeConfig) return;

    const patientInfo = getPatientInfo();
    const contextData = store.buildSelectedContextData(activeType);
    const ownKey = typeConfig.storeKey;
    const rawOwn = ownKey ? store._sanitizeContextData(store.state[ownKey]) : null;
    const hasContent = !!(rawOwn && Object.keys(rawOwn).length > 0);
    const message = userText.trim();
    const writeMode = lockedField
      ? false
      : (FULL_RECORD_RE.test(message) || (!hasContent && !QUESTION_RE.test(message)));

    // In edit/locked-field mode, only inject checked reference fields (plus the
    // locked target field itself) from the current record to keep prefill minimal.
    if (!writeMode && ownKey && rawOwn) {
      const checked = new Set(store.getSelectedContextFields(activeType));
      const filteredOwn = {};
      for (const [k, v] of Object.entries(rawOwn)) {
        if (k === lockedField || checked.has(k)) {
          filteredOwn[k] = v;
        }
      }
      if (Object.keys(filteredOwn).length > 0) {
        contextData[ownKey] = filteredOwn;
      }
    }

    let systemPrompt = '';
    let userHint = '';
    let rolePrompt = '';

    // One preview call serves both modes: write mode uses the full template
    // system prompt, edit mode reuses only the (possibly customised) role text.
    try {
      const preview = await api.getPromptPreview(typeConfig.templateKey || activeType, {
        disease,
        patientInfo,
        ...contextData,
      });
      userHint = preview.userPrompt || '';
      rolePrompt = preview.rolePrompt || '';
      if (writeMode) systemPrompt = preview.systemPrompt || '';
    } catch {
      systemPrompt = '';
    }

    if (writeMode && systemPrompt) {
      // Keep the strict JSON requirement clear so local models reliably emit structured fields.
      systemPrompt += '\n\n请直接输出包含全部字段的严格 JSON 对象（键名使用英文），不要省略字段。';
    } else {
      systemPrompt = this._buildChatSystemPrompt(typeConfig, disease, patientInfo, writeMode, rolePrompt, lockedField);
    }

    apiMessages.unshift({ role: 'system', content: systemPrompt });

    // Current record + dependency data goes into the latest user message so
    // the system prompt above stays identical between turns. A full rewrite
    // starts from scratch, exactly like the 重新生成 button.
    const parts = [];
    if (!writeMode) {
      const block = this._formatRecordBlock(contextData);
      if (block) parts.push(block.trimEnd());
    }
    if (writeMode && userHint) parts.push(userHint.trim());
    const recordDateTime = String(store.getRecordDateTime(activeType) || '').trim();
    if (recordDateTime) {
      parts.push(`记录日期时间：${recordDateTime}（若涉及日期或时间，请优先使用此时间，严禁另外编造日期）`);
    }
    if (userText.trim()) {
      parts.push(writeMode ? `医生提供的信息：${userText.trim()}` : userText.trim());
    }
    const lockedLabel = lockedField
      ? ((typeConfig.fields || []).find((f) => f.key === lockedField)?.label || lockedField)
      : '';
    parts.push(
      lockedField
        ? `【本次任务】只修改「${lockedLabel}」（JSON 键：${lockedField}），请直接输出如下格式：{"${lockedField}":"修改后的内容"}，禁止输出其他字段。`
        : writeMode
          ? '【本次任务】请输出完整病历 JSON，包含全部字段。'
          : '【本次任务】如需修改病历，请按英文键输出被修改字段的 JSON（例如 {"字段英文键":"修改后的内容"}）。',
    );

    for (let i = apiMessages.length - 1; i >= 0; i--) {
      if (apiMessages[i].role === 'user') {
        apiMessages[i] = { ...apiMessages[i], content: parts.join('\n\n') };
        break;
      }
    }
  }

  /**
   * Fallback chat prompt (also used when the PromptEditor preview is
   * unavailable). Field keys, labels AND writing requirements are listed so a
   * small model knows what "整份病史" actually contains — labels alone made it
   * write a one-paragraph summary per field.
   *
   * @param {string} [rolePrompt] - role text from the active PromptEditor
   *        template, so customised roles also apply to chat edits.
   */
  _buildChatSystemPrompt(typeConfig, disease, patientInfo, writeMode, rolePrompt = '', lockedField = '') {
    let fields = (typeConfig?.fields || []).filter(
      (f) => f.enabled !== false && !/(signed|signature)$/i.test(f.key),
    );
    if (lockedField) {
      fields = fields.filter((f) => f.key === lockedField);
    }
    const fieldMap = {};
    for (const f of fields) {
      fieldMap[f.key] = f.description ? `${f.label}：${f.description}` : f.label;
    }

    const patientText = _formatPatient(patientInfo);
    const lines = [
      rolePrompt || '你是一位经验丰富的普外科主治医师，正在协助医生书写和修改电子病历。',
    ];
    if (!rolePrompt || !rolePrompt.includes(disease)) lines.push(`疾病：${disease}`);
    if (patientText && (!rolePrompt || !rolePrompt.includes(patientInfo?.name || '\u0000'))) {
      lines.push(`患者：${patientText}`);
    }
    lines.push(
      `当前病历类型：${typeConfig?.label || ''}`,
      '',
      '可编辑字段（JSON 键 → 中文名 / 书写要求）：',
      JSON.stringify(fieldMap),
      '',
      '规则：',
      '1. 直接、简洁地回答，使用专业医学表述。',
      '2. 回复末尾必须输出一个 ```json 代码块：键使用上面的英文键，值必须是字符串（换行写成 \\n），不要用数组或嵌套对象。',
      '3. 不要用中文名作为 JSON 键，不要在 JSON 之外重复病历正文。',
    );
    if (lockedField) {
      const targetLabel = fields[0]?.label || lockedField;
      lines.push(
        `4. 本次仅修改「${targetLabel}」（键：${lockedField}），禁止输出其他字段。`,
        `5. 输出示例：\`\`\`json\n{"${lockedField}":"这里填写修改后的完整内容"}\n\`\`\``,
      );
    } else if (writeMode) {
      lines.push('4. 用户提供了病情资料或要求书写病历时，输出全部字段，且每段内容要完整具体，不要只写一句概括。');
    } else {
      lines.push(
        '4. 只修改用户点名的字段，未提到的字段一律不要输出；被修改字段输出完整的新值。',
        '5. 若用户要求重新生成整份病历，则输出全部字段。',
        '6. 仅在纯咨询医学知识且与修改当前病历无关时，才直接回答不输出 JSON。',
      );
    }
    return lines.join('\n');
  }


  /** Serialize { storeKey: data } into a compact labelled text block. */
  _formatRecordBlock(contextData) {
    const reg = store.state.recordRegistry;
    const labels = {};
    if (reg && Array.isArray(reg.categories)) {
      for (const cat of reg.categories) {
        for (const t of cat.types) {
          if (t.storeKey) labels[t.storeKey] = t.label;
        }
      }
    }

    const parts = [];
    for (const [key, value] of Object.entries(contextData || {})) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      if (Object.keys(value).length === 0) continue;
      parts.push(`${labels[key] || key}：${JSON.stringify(value)}`);
    }
    return parts.length ? `当前病历资料：\n${parts.join('\n')}\n` : '';
  }

  /**
   * Split an AI reply into the human-readable part and the JSON update block.
   * Local models are unreliable JSON writers, so the heavy lifting (fences,
   * prose around the object, Chinese labels, loose formatting) lives in
   * utils/emrUpdate.js.
   * @returns {{ parsed: object|null, cleaned: string }}
   */
  _parseEmrUpdate(content) {
    const activeType = store.state.activeType || 'firstCourse';
    const typeConfig = store.getTypeConfig(activeType);
    return parseEmrUpdate(content, typeConfig);
  }


  /**
   * Route parsed fields to the active type's store slot.
   * @returns {boolean} true when at least one known field was applied
   */
  _applyEmrUpdate(parsed, lockedField = '') {
    const activeType = store.state.activeType || 'firstCourse';
    const typeConfig = store.getTypeConfig(activeType);
    const enabledKeys = new Set(
      (typeConfig?.fields || []).filter(f => f.enabled !== false).map(f => f.key)
    );
    const filtered = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (lockedField && k !== lockedField) continue;
      if (enabledKeys.size === 0 || enabledKeys.has(k)) filtered[k] = v;
    }
    if (Object.keys(filtered).length === 0) return false;

    const current = store.getActiveTypeData() || {};
    for (const k of Object.keys(filtered)) {
      if (filtered[k] && String(filtered[k]).trim()) {
        window._emrPreview?._setFieldStatus?.(activeType, k, 'ai');
      }
    }
    store.setTypeData(activeType, { ...current, ...filtered });
    window._emrPreview?._markDirty?.(activeType);
    // Keep generation stats visible even after subsequent chat edits.
    store.toast('info', '病历已更新（AI 草稿 · 待审核）');
    return true;
  }

  /** Human summary of which fields were updated (used when the AI sent no prose). */
  _describeUpdate(parsed) {
    const activeType = store.state.activeType || 'firstCourse';
    const typeConfig = store.getTypeConfig(activeType);
    const labelByKey = {};
    for (const f of typeConfig?.fields || []) labelByKey[f.key] = f.label;
    const names = Object.keys(parsed).map((k) => labelByKey[k] || k);
    return names.length ? `✅ 已更新病历字段：${names.join('、')}` : '✅ 病历已更新';
  }

  // ────────────────────────────────────────────────────────────────
  //  Render messages
  // ────────────────────────────────────────────────────────────────

  /**
   * Paint a streaming chunk straight into the existing bubble's text node.
   * Coalesced with requestAnimationFrame so fast providers don't cause a
   * layout thrash; the bubble element (and its CSS blink animation) stays
   * mounted the whole time.
   */
  _appendStreamChunk(raw) {
    this._streamRaw = raw;
    if (this._streamFrame) return;
    this._streamFrame = requestAnimationFrame(() => {
      this._streamFrame = null;
      const streamed = this._streamRaw || '';
      const visible = _visibleStreamText(streamed);
      if (this._streamTextEl) {
        // A JSON-only reply has nothing readable until it is done — show a
        // progress hint instead of an apparently frozen "思考中...".
        this._streamTextEl.textContent = visible
          || (streamed ? `正在生成病历…（已输出 ${streamed.length} 字）` : '思考中...');
        this.container.scrollTop = this.container.scrollHeight;
      }
    });
  }

  _cancelStreamFrame() {
    if (this._streamFrame) {
      cancelAnimationFrame(this._streamFrame);
      this._streamFrame = null;
    }
    this._streamTextEl = null;
  }

  renderMessages() {
    this.container.innerHTML = '';
    this._streamTextEl = null;

    const messages = store.state.chatMessages;

    if (!messages || messages.length === 0) {
      this.container.innerHTML = `
        <div class="chat-welcome">
          <div class="icon">💬</div>
          <div>点击左侧疾病生成结构化病历</div>
          <div style="font-size:12px;color:var(--text-muted)">或直接在下方输入对话</div>
        </div>
      `;
      return;
    }

    for (const msg of messages) {
      const div = document.createElement('div');
      div.className = `msg msg-${msg.role === 'user' ? 'user' : 'ai'}`;
      if (msg.streaming) {
        div.classList.add('streaming');
      }

      // Content
      const contentDiv = document.createElement('div');
      contentDiv.className = 'msg-content';

      if (msg.role === 'user') {
        contentDiv.textContent = msg.content;
      } else {
        const displayText = msg.content || (msg.streaming ? '思考中...' : '');
        // Dedicated text node: streaming updates only this node, while the
        // bubble itself (and its ::after blink cursor) stays untouched.
        const textSpan = document.createElement('span');
        textSpan.className = 'msg-text';
        textSpan.textContent = displayText;
        contentDiv.appendChild(textSpan);
        if (msg.streaming) this._streamTextEl = textSpan;
      }
      div.appendChild(contentDiv);

      // Timestamp
      if (msg.timestamp) {
        const timeDiv = document.createElement('div');
        timeDiv.className = 'msg-time';
        timeDiv.textContent = new Date(msg.timestamp).toLocaleTimeString(
          'zh-CN',
          { hour: '2-digit', minute: '2-digit' },
        );
        div.appendChild(timeDiv);
      }

      // Persistent detailed generation stats card (always visible per AI reply)
      if (msg.role !== 'user' && msg.stats) {
        const msgKey = msg.timestamp || `${msg.role}_${(msg.content || '').slice(0, 16)}`;
        const statsEl = createStatsElement(msg.stats, 'chat', {
          defaultOpen: !!this._statsOpenMap.get(msgKey),
        });
        if (statsEl) {
          statsEl.addEventListener('toggle', () => {
            this._statsOpenMap.set(msgKey, statsEl.open);
          });
          div.appendChild(statsEl);
        }
      }

      // Always show one-click "填入「字段」" bar on completed AI replies
      // (skip pure system receipts like "✅ 已更新病历字段：...").
      const isReceiptOnly = /^\s*✅\s*已更新病历字段/.test(msg.content || '');
      if (msg.role !== 'user' && !msg.streaming && msg.content && !isReceiptOnly) {
        const activeType = store.state.activeType || 'firstCourse';
        const typeConfig = store.getTypeConfig(activeType);
        const fields = (typeConfig?.fields || []).filter(
          (f) => f.enabled !== false && !/(signed|signature)$/i.test(f.key),
        );
        if (fields.length > 0) {
          const bar = document.createElement('div');
          bar.className = 'msg-apply-bar';

          const select = document.createElement('select');
          select.className = 'msg-apply-select';
          const preferredKey = this._targetFieldKey
            || window._emrPreview?._selectedFieldKey
            || fields[0].key;
          for (const f of fields) {
            const opt = document.createElement('option');
            opt.value = f.key;
            opt.textContent = f.label;
            if (f.key === preferredKey) opt.selected = true;
            select.appendChild(opt);
          }

          const applyBtn = document.createElement('button');
          applyBtn.type = 'button';
          applyBtn.className = 'msg-apply-btn';
          const syncBtnLabel = () => {
            const label = fields.find(f => f.key === select.value)?.label || '字段';
            applyBtn.textContent = `填入「${label}」`;
          };
          syncBtnLabel();
          select.addEventListener('change', syncBtnLabel);

          applyBtn.addEventListener('click', () => {
            const targetKey = select.value;
            const targetLabel = fields.find(f => f.key === targetKey)?.label || targetKey;
            const cleanText = stripThinkTags(msg.content);
            const ok = this._applyEmrUpdate({ [targetKey]: cleanText }, targetKey);
            if (ok) {
              applyBtn.textContent = `✓ 已填入「${targetLabel}」`;
              setTimeout(syncBtnLabel, 1500);
              store.toast('success', `已填入「${targetLabel}」`);
            }
          });

          bar.appendChild(select);
          bar.appendChild(applyBtn);
          div.appendChild(bar);
        }
      }

      this.container.appendChild(div);
    }

    // Auto-scroll to bottom
    this.container.scrollTop = this.container.scrollHeight;
  }

  // ────────────────────────────────────────────────────────────────
  //  Cleanup
  // ────────────────────────────────────────────────────────────────

  destroy() {
    this._unsub.forEach((fn) => fn());
    this._unsub = [];

    if (this._boundSend) {
      this.sendBtn.removeEventListener('click', this._boundSend);
    }
    if (this._boundKeydown) {
      this.input.removeEventListener('keydown', this._boundKeydown);
    }
    if (this._boundInput) {
      this.input.removeEventListener('input', this._boundInput);
    }
    if (this._clearBtn && this._boundClear) {
      this._clearBtn.removeEventListener('click', this._boundClear);
    }

    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }

    this._cancelStreamFrame();
    this.container.innerHTML = '';
  }
}
