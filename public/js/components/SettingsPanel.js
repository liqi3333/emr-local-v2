/**
 * SettingsPanel — modal popup for AI model management.
 *
 * CRUD for models stored in localStorage ('models', 'activeModelId').
 * Compatible with v1 localStorage schema.
 *
 * Usage:
 *   import { SettingsPanel } from './components/SettingsPanel.js';
 *   const panel = new SettingsPanel(document.getElementById('btnModels'));
 *   panel.render();
 */
import { store } from '../store.js';

/** Provider presets */
const PROVIDERS = [
  {
    id: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5.4',
    models: [
      { value: 'gpt-5.5', label: 'GPT-5.5 (最新)' },
      { value: 'gpt-5.4', label: 'GPT-5.4 (稳定)' },
      { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
      { value: 'gpt-5.4-nano', label: 'GPT-5.4 Nano' },
      { value: 'gpt-4o', label: 'GPT-4o (旧版本)' },
    ],
  },
  {
    id: 'claude',
    label: 'Claude (Anthropic)',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-6',
    models: [
      { value: 'claude-opus-4-8', label: 'Claude Opus 4.8 (最新)' },
      { value: 'claude-opus-4-7', label: 'Claude Opus 4.7' },
      { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (推荐)' },
      { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (最快)' },
    ],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    models: [
      { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (推荐)' },
      { value: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash (备选)' },
      { value: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash (最新)' },
      { value: 'gemma-4-31b', label: 'Gemma 4 31B' },
      { value: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite' },
      { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite (预览)' },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-v4-flash',
    models: [
      { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro (最新)' },
      { value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash (推荐)' },
      { value: 'deepseek-chat', label: 'DeepSeek Chat (旧版本)' },
      { value: 'deepseek-reasoner', label: 'DeepSeek Reasoner (旧版本)' },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: '',
    models: [],
  },
  {
    id: 'ollama',
    label: 'Ollama (本地)',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen3:1.7b',
    // 每个条目都会在「🧠 模型」面板中单独显示，可手动切换。
    // 速度基于本机 CPU 推理实测（无可用 GPU）。
    models: [
      { value: 'qwen3:1.7b', label: 'Qwen3 1.7B（最快 · 约 2 分钟/份）' },
      { value: 'qwen3:4b', label: 'Qwen3 4B（更细 · 约 5-6 分钟/份）' },
      {
        value: 'qwen3:4b-instruct-2507-q4_K_M',
        label: 'Qwen3 4B Instruct（质量最好 · 约 6 分钟/份）',
      },
      {
        value: 'qwen3-30b-a3b-instruct-2507:q4_K_M',
        label: 'Qwen3 30B A3B Instruct（MoE · 仅 3B 激活 · 需 32GB 内存）',
      },
    ],
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    defaultBaseUrl: '',
    defaultModel: '',
    models: [],
  },
];

function generateId() {
  return crypto.randomUUID();
}

/** Read models array from localStorage */
function loadModels() {
  try {
    return JSON.parse(localStorage.getItem('models') || '[]');
  } catch {
    return [];
  }
}

/** Read active model id from localStorage */
function loadActiveId() {
  return localStorage.getItem('activeModelId') || '';
}

/** Write models array to localStorage */
function saveModels(models) {
  localStorage.setItem('models', JSON.stringify(models));
}

/** Write active model id to localStorage */
function saveActiveId(id) {
  localStorage.setItem('activeModelId', id || '');
}

/** Fetch current config from backend .env file */
async function loadConfigFromBackend() {
  try {
    const res = await fetch('/api/settings/env');
    const data = await res.json();
    return data;
  } catch (err) {
    console.warn('[SettingsPanel] Failed to load config from backend:', err);
    return null;
  }
}

/** Save config to backend .env file */
async function saveConfigToBackend(config) {
  try {
    const res = await fetch('/api/settings/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    const data = await res.json();
    return { success: !!data.success, error: data.error || '' };
  } catch (err) {
    console.warn('[SettingsPanel] Failed to save config to backend:', err);
    return { success: false, error: err.message };
  }
}

/** Thinking level options (Ollama native `think` / OpenAI-compatible `reasoning_effort`) */
const THINK_LEVEL_OPTIONS = [
  { value: 'off', label: 'Off（关闭）' },
  { value: 'default', label: '默认（跟随模型）' },
  { value: 'low', label: 'Low（低）' },
  { value: 'medium', label: 'Medium（中）' },
  { value: 'high', label: 'High（高）' },
  { value: 'xhigh', label: 'XHigh（超高）' },
];

function formatThinkBadge(level) {
  const map = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max', true: 'Think', default: '默认' };
  return map[String(level || '').toLowerCase()] || '';
}

/** Update the header badge and store state */
async function updateModelUI() {
  const badge = document.getElementById('modelBadge');
  if (!badge) return;

  const activeId = loadActiveId();
  if (activeId === '__offline__') {
    badge.textContent = '📴 离线模式';
    store.setState({ activeModel: null });
    return;
  }

  try {
    const config = await loadConfigFromBackend();
    if (config && config.defaultProvider) {
      const provider = PROVIDERS.find(p => p.id === config.defaultProvider);
      const providerConfig = config[config.defaultProvider];
      if (provider && providerConfig && providerConfig.model) {
        const displayLabel = providerConfig.name || provider.label;
        const thinkSuffix = formatThinkBadge(config.thinkLevel);
        badge.textContent = `🧠 ${displayLabel} - ${providerConfig.model}${thinkSuffix ? ` · ${thinkSuffix}` : ''}`;
        store.setState({
          activeModel: {
            name: displayLabel,
            provider: config.defaultProvider,
            model: providerConfig.model,
            baseUrl: providerConfig.baseUrl,
            apiKey: providerConfig.apiKey,
            thinkLevel: config.thinkLevel || 'off',
          }
        });
        return;
      }
    }
    badge.textContent = '⚙️ 未配置模型';
    store.setState({ activeModel: null });
  } catch (err) {
    badge.textContent = '⚙️ 未配置模型';
    store.setState({ activeModel: null });
  }
}

export class SettingsPanel {
  constructor(triggerBtn) {
    this.triggerBtn = triggerBtn; // #btnModels
    this._modalEl = null;
    this._overlayEl = null;
    this._boundKeydown = null;
    this._editingId = null; // id of model being edited (null = adding new)
  }

  render() {
    this.triggerBtn.addEventListener('click', () => this.show());
  }

  // ────────────────────────────────────────────────────────────────
  //  Show / Close
  // ────────────────────────────────────────────────────────────────

  show() {
    // Singleton: remove existing modal if any
    const existing = document.querySelector('.modal-overlay');
    if (existing) existing.remove();

    this._renderModal();
    this._bindEvents();
  }

  close() {
    if (this._overlayEl) {
      this._overlayEl.remove();
      this._overlayEl = null;
      this._modalEl = null;
    }
    if (this._boundKeydown) {
      document.removeEventListener('keydown', this._boundKeydown);
      this._boundKeydown = null;
    }
  }

  // ────────────────────────────────────────────────────────────────
  //  Build modal DOM
  // ────────────────────────────────────────────────────────────────

  _renderModal() {
    this._overlayEl = document.createElement('div');
    this._overlayEl.className = 'modal-overlay';

    this._modalEl = document.createElement('div');
    this._modalEl.className = 'modal';

    // ── Header ──
    const header = document.createElement('div');
    header.className = 'modal-header';
    header.innerHTML = `
      <h3>🧠 AI 模型管理</h3>
      <button class="btn-close" data-action="close">✕</button>
    `;
    this._modalEl.appendChild(header);

    // ── Body ──
    const body = document.createElement('div');
    body.className = 'modal-body';
    body.id = 'settingsModalBody';
    // Bind event delegation ONCE to prevent duplicate handlers on re-render
    body.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const modelItem = btn.closest('.model-item');
      const modelId = modelItem ? modelItem.dataset.modelId : null;
      if (action === 'close') {
        this.close();
      } else if (action === 'select' && modelId) {
        this._selectModel(modelId);
      } else if (action === 'edit' && modelId) {
        this._editModel(modelId);
      } else if (action === 'delete' && modelId) {
        this._deleteModel(modelId);
      }
    });
    this._modalEl.appendChild(body);

    // ── Footer ──
    const footer = document.createElement('div');
    footer.className = 'modal-footer';
    const closeBtn = document.createElement('button');
    closeBtn.dataset.action = 'close';
    closeBtn.textContent = '关闭';
    footer.appendChild(closeBtn);
    this._modalEl.appendChild(footer);

    this._overlayEl.appendChild(this._modalEl);
    document.body.appendChild(this._overlayEl);

    // Render the model list
    this._renderModelList();
  }

  async _renderModelList() {
    const body = this._modalEl.querySelector('#settingsModalBody');
    if (!body) return;
    body.innerHTML = '<div style="text-align:center;padding:20px;">加载中...</div>';

    // 从后端加载配置
    this._currentConfig = await loadConfigFromBackend();

    body.innerHTML = '';

    const activeId = loadActiveId();

    // ── Offline mode card (always shown first) ──
    const list = document.createElement('div');
    list.id = 'modelList';

    const offlineItem = document.createElement('div');
    offlineItem.className = 'model-item' + (activeId === '__offline__' ? ' active' : '');
    offlineItem.dataset.modelId = '__offline__';
    offlineItem.innerHTML = `
      <div class="info">
        <div class="name">📴 离线模式</div>
        <div class="detail">使用内置模板，无需模型</div>
      </div>
      <div class="actions">
        <button data-action="select" title="切换至离线模式">✓</button>
      </div>
    `;
    offlineItem.addEventListener('click', (e) => {
      if (e.target.closest('.actions')) return;
      this._selectModel('__offline__');
    });
    list.appendChild(offlineItem);

    // ── Model items from .env config — only show providers with API key ──
    const config = this._currentConfig;
    if (config) {
      // 当前实际使用的模型（localStorage 中的选择优先于 .env 默认值）
      const storedActive = loadModels().find((m) => m.id === activeId) || null;

      const addProviderCard = (prov, modelValue, title, modelId) => {
        const isDefault = config.defaultProvider === prov.id;
        const effectiveModel = storedActive?.modelName || config[prov.id]?.model || '';
        const isActive = activeId !== '__offline__' && isDefault && effectiveModel === modelValue;

        const item = document.createElement('div');
        item.className = 'model-item' + (isActive ? ' active' : '');
        item.dataset.modelId = modelId;

        const info = document.createElement('div');
        info.className = 'info';
        const defaultTag = isActive
          ? ' <span style="color:var(--primary);font-size:11px">[当前]</span>'
          : '';
        info.innerHTML = `
          <div class="name">${this._escapeHtml(title)}${defaultTag}</div>
          <div class="detail">${this._escapeHtml(prov.id)} · ${this._escapeHtml(modelValue || '未配置模型')}</div>
        `;
        item.appendChild(info);

        const actions = document.createElement('div');
        actions.className = 'actions';
        actions.innerHTML = `
          <button data-action="select" title="${isActive ? '当前选中' : '设为当前模型'}"${isActive ? ' class="btn-active"' : ''}>✓</button>
          <button data-action="edit" title="编辑">✎</button>`;
        item.appendChild(actions);

        item.addEventListener('click', (e) => {
          if (e.target.closest('.actions')) return;
          this._selectModel(modelId);
        });

        list.appendChild(item);
      };

      for (const prov of PROVIDERS) {
        const providerConfig = config[prov.id];
        if (!providerConfig) continue;
        // Show provider if API key is configured, or ollama (local), or custom with baseUrl/model
        const hasCustomEndpoint = prov.id === 'custom' && (providerConfig.baseUrl || providerConfig.model);
        if (!providerConfig.apiKey && prov.id !== 'ollama' && !hasCustomEndpoint) continue;

        // Ollama 本地模型：每个已安装模型单独列一项，方便手动切换
        let variants = null;
        if (prov.id === 'ollama') {
          variants = (prov.models || []).map((m) => ({ ...m }));
          if (providerConfig.model && !variants.some((v) => v.value === providerConfig.model)) {
            variants.unshift({ value: providerConfig.model, label: providerConfig.name || providerConfig.model });
          }
        }

        const displayName = providerConfig.name || prov.label;
        if (!variants || variants.length === 0) {
          addProviderCard(
            prov,
            providerConfig.model || '',
            `${displayName} — ${providerConfig.model || '未配置模型'}`,
            `__provider__${prov.id}`,
          );
          continue;
        }

        for (const v of variants) {
          const cardTitle = (providerConfig.model === v.value && providerConfig.name)
            ? `${providerConfig.name} · ${v.value}`
            : `${prov.label} · ${v.label}`;
          addProviderCard(
            prov,
            v.value,
            cardTitle,
            `__provider__${prov.id}::${v.value}`,
          );
        }
      }
    }
    body.appendChild(list);

    // ── Thinking Level Quick Switcher ──
    const curThink = config?.thinkLevel || 'off';
    const thinkBox = document.createElement('div');
    thinkBox.style.cssText =
      'margin-top:12px;padding:10px 12px;background:var(--bg-subtle);border:1px solid var(--border);border-radius:var(--radius-sm);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap';
    thinkBox.innerHTML = `
      <div style="font-size:12.5px;color:var(--text-secondary)">
        <strong style="color:var(--text)">思考档位</strong>
        <span style="margin-left:6px;font-size:11.5px;color:var(--text-muted)">适用于 Ollama / 支持 reasoning_effort 的模型</span>
      </div>
      <select id="spThinkSelect" style="height:28px;padding:0 8px;border:1px solid var(--border);border-radius:6px;background:var(--surface);font-size:12.5px;color:var(--text)">
        ${THINK_LEVEL_OPTIONS.map(o => `<option value="${o.value}" ${curThink === o.value ? 'selected' : ''}>${o.label}</option>`).join('')}
      </select>
    `;
    thinkBox.querySelector('#spThinkSelect')?.addEventListener('change', async (e) => {
      const nextLevel = e.target.value;
      const res = await saveConfigToBackend({ thinkLevel: nextLevel });
      if (res.success) {
        if (this._currentConfig) this._currentConfig.thinkLevel = nextLevel;
        await updateModelUI();
        store.toast?.('success', `思考档位已切换为：${THINK_LEVEL_OPTIONS.find(o => o.value === nextLevel)?.label || nextLevel}`);
      } else {
        alert(`思考档位保存失败：${res.error || '请重试'}`);
      }
    });
    body.appendChild(thinkBox);

    // ── OAuth hint ──
    const oauthHint = document.createElement('div');
    oauthHint.style.cssText =
      'margin-top:12px;padding:8px 10px;background:var(--warning-light);border-radius:var(--radius-sm);font-size:12px;color:var(--warning)';
    oauthHint.innerHTML = `
      🔑 <a href="#" id="oauthLink" style="color:var(--warning);text-decoration:underline">OAuth 2.0 登录</a>
      · 也可手动输入 API Key
    `;
    body.appendChild(oauthHint);

    // ── Add model button ──
    const addBtn = document.createElement('button');
    addBtn.id = 'btnAddModel';
    addBtn.style.cssText =
      'margin-top:12px;width:100%;padding:8px;border:1px dashed var(--border);border-radius:var(--radius-sm);background:none;font-size:13px;cursor:pointer';
    addBtn.textContent = '+ 添加模型';
    body.appendChild(addBtn);

    // ── Edit / Add form (hidden initially) ──
    const formContainer = document.createElement('div');
    formContainer.id = 'modelFormContainer';
    formContainer.style.display = 'none';
    body.appendChild(formContainer);

    // OAuth link
    oauthHint.querySelector('#oauthLink')?.addEventListener('click', (e) => {
      e.preventDefault();
      alert('OAuth 2.0 将在后续版本支持。当前请手动输入 API Key。');
    });

    // Add model button
    addBtn.addEventListener('click', () => this._addModel());
  }

  // ────────────────────────────────────────────────────────────────
  //  Model CRUD
  // ────────────────────────────────────────────────────────────────

  async _selectModel(id) {
    if (id === '__offline__') {
      saveActiveId('__offline__');
      updateModelUI();
      const items = this._modalEl.querySelectorAll('.model-item');
      items.forEach((item) => {
        item.classList.toggle('active', item.dataset.modelId === '__offline__');
      });
      return;
    }

    // Switch default provider in .env
    if (id.startsWith('__provider__')) {
      // id 形如 __provider__ollama 或 __provider__ollama::qwen3:4b（指定具体本地模型）
      const raw = id.slice('__provider__'.length);
      const sep = raw.indexOf('::');
      const providerId = sep === -1 ? raw : raw.slice(0, sep);
      const pickedModel = sep === -1 ? '' : raw.slice(sep + 2);

      const config = await loadConfigFromBackend();
      if (config && config[providerId]) {
        const providerConfig = config[providerId];
        const modelName = pickedModel || providerConfig.model || '';
        // 写回 .env：provider 决定 DEFAULT_PROVIDER，pickedModel 决定 *_MODEL
        await saveConfigToBackend(
          pickedModel
            ? { provider: providerId, model: pickedModel }
            : { provider: providerId },
        );
        // Also sync to localStorage for api.js
        const model = {
          id: 'current',
          name: providerConfig.name || providerId,
          provider: providerId,
          baseUrl: providerConfig.baseUrl || '',
          modelName,
          apiKey: providerConfig.apiKey || '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        localStorage.setItem('models', JSON.stringify([model]));
        localStorage.setItem('activeModelId', 'current');
      }
      saveActiveId('current');
      await updateModelUI();
      this._renderModelList();
      return;
    }

    const models = loadModels();
    const model = models.find((m) => m.id === id);
    if (!model) return;

    saveActiveId(id);
    updateModelUI();

    const items = this._modalEl.querySelectorAll('.model-item');
    items.forEach((item) => {
      item.classList.toggle('active', item.dataset.modelId === id);
    });
  }

  _editModel(id) {
    if (id.startsWith('__provider__')) {
      const raw = id.slice('__provider__'.length);
      const sep = raw.indexOf('::');
      const providerId = sep === -1 ? raw : raw.slice(0, sep);
      const pickedModel = sep === -1 ? '' : raw.slice(sep + 2);
      const config = this._currentConfig;
      if (config && config[providerId]) {
        const providerConfig = config[providerId];
        this._editingId = id;
        this._showForm({
          name: providerConfig.name || '',
          provider: providerId,
          baseUrl: providerConfig.baseUrl || '',
          modelName: pickedModel || providerConfig.model || '',
          apiKey: providerConfig.apiKey || '',
          thinkLevel: config.thinkLevel || 'off',
        });
      }
      return;
    }

    const models = loadModels();
    const model = models.find((m) => m.id === id);
    if (!model) return;

    this._editingId = id;
    this._showForm(model);
  }

  _addModel() {
    this._editingId = null;
    this._showForm(null);
  }

  _deleteModel(id) {
    if (!confirm('确定要删除此模型配置吗？')) return;

    let models = loadModels();
    const activeId = loadActiveId();
    models = models.filter((m) => m.id !== id);
    saveModels(models);

    // If deleted model was active, clear or pick first
    if (activeId === id) {
      const newActive = models[0] ? models[0].id : '';
      saveActiveId(newActive);
    }

    updateModelUI();
    this._renderModelList(); // Re-render the list
  }

  // ────────────────────────────────────────────────────────────────
  //  Form rendering
  // ────────────────────────────────────────────────────────────────

  _showForm(model) {
    const container = this._modalEl.querySelector('#modelFormContainer');
    if (!container) return;

    container.style.display = 'block';
    container.innerHTML = '';

    const isEdit = !!model;
    const form = document.createElement('div');
    form.className = 'model-form';

    // Get current provider's models
    const currentProvider = PROVIDERS.find((p) => p.id === (model?.provider || 'openai'));
    const currentModels = currentProvider?.models || [];
    const currentModelName = model?.modelName || '';

    // Helper to generate model select options
    const generateModelOptions = (models, selectedValue) => {
      const options = models.map(
        (m) =>
          `<option value="${m.value}" ${m.value === selectedValue ? 'selected' : ''}>${m.label}</option>`
      ).join('');
      const hasSelected = models.some(m => m.value === selectedValue);
      if (!hasSelected && selectedValue) {
        return `<option value="${selectedValue}" selected>${selectedValue}</option>${options}`;
      }
      return options;
    };

    form.innerHTML = `
      <label>模型名称</label>
      <input id="mfName" type="text" placeholder="例如: GPT-4o" value="${this._escapeHtml(model?.name || '')}" />

      <label>提供商</label>
      <select id="mfProvider">
        ${PROVIDERS.map(
          (p) =>
            `<option value="${p.id}" ${
              (model?.provider || 'openai') === p.id ? 'selected' : ''
            }>${p.label}</option>`,
        ).join('')}
      </select>

      <label>Base URL</label>
      <input id="mfBaseUrl" type="text" placeholder="https://api.openai.com/v1" value="${this._escapeHtml(model?.baseUrl || '')}" />

      <label>模型名称 (Model Name)</label>
      <div style="display:flex;gap:8px;align-items:center">
        <select id="mfModelSelect" style="flex:1">
          ${generateModelOptions(currentModels, currentModelName)}
          ${currentModels.length === 0 ? `<option value="__custom__" selected>自定义...</option>` : ''}
        </select>
      </div>
      <input id="mfModelName" type="text" placeholder="输入自定义模型名" value="${this._escapeHtml(currentModelName)}" style="display:${currentModels.length === 0 || !currentModels.some(m => m.value === currentModelName) ? 'block' : 'none'}" />

      <label>思考档位</label>
      <select id="mfThinkLevel">
        ${THINK_LEVEL_OPTIONS.map(o => `<option value="${o.value}" ${(model?.thinkLevel || this._currentConfig?.thinkLevel || 'off') === o.value ? 'selected' : ''}>${o.label}</option>`).join('')}
      </select>

      <label>API Key</label>
      <div style="position:relative">
        <input id="mfApiKey" type="password" placeholder="sk-..." value="${this._escapeHtml(model?.apiKey || '')}" style="width:100%;padding-right:36px;box-sizing:border-box" />
        <button type="button" id="mfToggleKey" aria-label="切换显示" style="position:absolute;right:4px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;padding:4px;line-height:1;display:flex;align-items:center;color:var(--text-muted)" data-visible="false">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
      </div>

      <div style="display:flex;gap:8px;margin-top:8px">
        <button id="mfSave" style="flex:1;padding:6px;background:var(--primary);color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px">
          ${isEdit ? '💾 更新模型' : '💾 添加模型'}
        </button>
        <button id="mfCancel" style="padding:6px 12px;background:none;border:1px solid var(--border);border-radius:4px;cursor:pointer;font-size:13px">
          取消
        </button>
      </div>
    `;

    container.appendChild(form);

    // Auto-fill base URL and update model list when provider changes
    const providerSelect = form.querySelector('#mfProvider');
    const baseUrlInput = form.querySelector('#mfBaseUrl');
    const modelSelect = form.querySelector('#mfModelSelect');
    const modelNameInput = form.querySelector('#mfModelName');

    const updateModelList = (providerId) => {
      const provider = PROVIDERS.find((p) => p.id === providerId);
      if (provider && provider.defaultBaseUrl) {
        baseUrlInput.value = provider.defaultBaseUrl;
      }
      // Update model select options
      const models = provider?.models || [];
      modelSelect.innerHTML = generateModelOptions(models, provider?.defaultModel || '');
      if (models.length === 0) {
        modelSelect.innerHTML = '<option value="__custom__" selected>自定义...</option>';
        modelNameInput.value = '';
        modelNameInput.style.display = 'block';
      } else {
        modelNameInput.value = provider?.defaultModel || '';
        modelNameInput.style.display = 'none';
      }
    };

    modelSelect.addEventListener('change', () => {
      if (modelSelect.value === '__custom__') {
        modelNameInput.value = '';
        modelNameInput.style.display = 'block';
      } else {
        modelNameInput.value = modelSelect.value;
        modelNameInput.style.display = 'none';
      }
    });

    providerSelect.addEventListener('change', () => {
      updateModelList(providerSelect.value);
    });

    // Toggle API Key visibility
    const keyInput = form.querySelector('#mfApiKey');
    const toggleBtn = form.querySelector('#mfToggleKey');
    toggleBtn.addEventListener('click', () => {
      const isPassword = keyInput.type === 'password';
      keyInput.type = isPassword ? 'text' : 'password';
      toggleBtn.dataset.visible = isPassword ? 'true' : 'false';
      toggleBtn.innerHTML = isPassword
        ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/></svg>'
        : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
    });

    // Save
    form.querySelector('#mfSave').addEventListener('click', () => this._saveForm(form));
    form.querySelector('#mfCancel').addEventListener('click', () => {
      container.style.display = 'none';
      container.innerHTML = '';
      this._editingId = null;
    });
  }

  async _saveForm(form) {
    const displayName = form.querySelector('#mfName').value.trim();
    const provider = form.querySelector('#mfProvider').value;
    const baseUrl = form.querySelector('#mfBaseUrl').value.trim();
    const modelName = form.querySelector('#mfModelName').value.trim();
    const thinkLevel = form.querySelector('#mfThinkLevel')?.value || 'off';
    const apiKey = form.querySelector('#mfApiKey').value.trim();

    if (!baseUrl) {
      alert('请输入 Base URL');
      return;
    }
    if (!modelName) {
      alert('请输入模型名称 (Model Name)');
      return;
    }
    if (!apiKey && provider !== 'ollama' && provider !== 'custom' && !this._editingId) {
      alert('请输入 API Key');
      return;
    }

    // 保存到 .env 文件并实时同步 process.env
    const savePayload = { provider, name: displayName, baseUrl, model: modelName, thinkLevel };
    if (apiKey) savePayload.apiKey = apiKey;

    const saveRes = await saveConfigToBackend(savePayload);

    if (saveRes.success) {
      // 双写：同时写入 localStorage（供 api.js 使用）
      const model = {
        id: 'current',
        name: displayName || provider,
        provider,
        baseUrl,
        modelName,
        thinkLevel,
        apiKey: apiKey || '(已配置)',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      localStorage.setItem('models', JSON.stringify([model]));
      localStorage.setItem('activeModelId', 'current');

      store.toast?.('success', '模型配置已保存并立即生效！');
      await updateModelUI();
    } else {
      alert(`保存失败：${saveRes.error || '请重试。'}`);
    }

    // 隐藏表单
    const container = this._modalEl.querySelector('#modelFormContainer');
    if (container) {
      container.style.display = 'none';
      container.innerHTML = '';
    }
    this._editingId = null;
    this._renderModelList();
  }

  // ────────────────────────────────────────────────────────────────
  //  Backend Sync (silent)
  // ────────────────────────────────────────────────────────────────

  async _syncToBackend(config) {
    try {
      // Sync to .env 文件
      await fetch('/api/settings/env', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
    } catch (err) {
      console.warn('[SettingsPanel] Failed to sync to backend:', err);
    }
  }

  // ────────────────────────────────────────────────────────────────
  //  Events
  // ────────────────────────────────────────────────────────────────

  _bindEvents() {
    // Close on overlay click
    this._overlayEl.addEventListener('click', (e) => {
      if (e.target === this._overlayEl) this.close();
    });

    // Close buttons (header ✕ and footer 关闭) — outside modal body
    this._modalEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="close"]');
      if (btn) this.close();
    });

    // Close on Escape
    this._boundKeydown = (e) => {
      if (e.key === 'Escape') this.close();
    };
    document.addEventListener('keydown', this._boundKeydown);
  }

  // ────────────────────────────────────────────────────────────────
  //  Helpers
  // ────────────────────────────────────────────────────────────────

  _escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  destroy() {
    this.close();
  }
}

// Auto-initialize model badge on first import
updateModelUI();
