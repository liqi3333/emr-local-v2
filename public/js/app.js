/**
 * EMR Local v2 — Main Application Entry
 * Initializes all components and wires them together.
 */
import { store } from './store.js';
import { db } from './db.js';
import { DiseaseTree } from './components/DiseaseTree.js';
import { ChatArea } from './components/ChatArea.js';
import { EmrPreview } from './components/EmrPreview.js';
import { SettingsPanel } from './components/SettingsPanel.js';
import { PatientManager } from './components/PatientManager.js';
import { recordTypeApi } from './services/recordTypeApi.js';
import { loadDiseaseCategories } from './data/diseases.js';

// ─── Global references for cleanup ───
let components = [];

// ─── Toast Renderer ───
function renderToast() {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const msg = store.state.toastMessage;
  container.innerHTML = '';
  if (msg) {
    const el = document.createElement('div');
    el.className = `toast toast-${msg.type}`;
    el.textContent = msg.text;
    container.appendChild(el);
  }
}

// ─── Top Breadcrumb ───
function updateBreadcrumb() {
  const el = document.getElementById('topBreadcrumb');
  if (!el) return;
  const p = store.state.currentPatient;
  const typeCfg = store.getTypeConfig(store.state.activeType);
  const pName = p?.name || '未选择患者';
  const docLabel = typeCfg?.label || '';
  el.textContent = docLabel ? `${pName} / ${docLabel}` : pName;
}

// ─── Left Sidebar Quick Patient List ───
function renderSidePatients() {
  const listEl = document.getElementById('sidePatientList');
  const countEl = document.getElementById('sidePatientCount');
  const patients = store.state.patients || [];
  if (countEl) countEl.textContent = patients.length ? String(patients.length) : '';
  if (!listEl) return;

  const curId = store.state.currentPatient?.id;
  // Show up to 5 recent patients (always keeping active patient visible)
  const slice = patients.slice(0, 5);
  if (curId && !slice.some(p => p.id === curId)) {
    const cur = patients.find(p => p.id === curId);
    if (cur) slice.unshift(cur);
  }
  listEl.innerHTML = slice.map(p => {
    const active = p.id === curId;
    const meta = [p.gender, p.age ? `${p.age}岁` : '', p.inpatientNo ? `住院号 ${p.inpatientNo}` : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="side-pat-row${active ? ' active' : ''}" data-pid="${p.id}">
      <span class="side-pat-main">${(p.name || '未命名').replace(/</g, '&lt;')}${active && meta ? `<span class="side-pat-sub">${meta}</span>` : ''}</span>
      <span class="side-pat-bed">${p.bedNo ? `${String(p.bedNo).replace(/</g, '&lt;')}床` : ''}</span>
    </button>`;
  }).join('');

  listEl.querySelectorAll('.side-pat-row').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = (store.state.patients || []).find(p => p.id === btn.dataset.pid);
      if (!target || target.id === curId) return;
      const updates = {
        currentPatient: target,
        currentRecordId: null,
        chatMessages: [],
        lastGenerationStats: null,
        generationStatsByType: {},
      };
      // Clear residual record data so switching patients never leaks another patient's record
      const reg = store.state.recordRegistry;
      if (reg?.categories) {
        for (const cat of reg.categories) {
          for (const t of cat.types || []) {
            if (t.storeKey) updates[t.storeKey] = null;
          }
        }
      }
      store.setState(updates);
      store.toast('info', `已切换患者：${target.name}`);
    });
  });
}

// ─── Right Inspector Tabs (自由对话 | 字段检查器) ───
function setupInspectorTabs() {
  const tabChat = document.getElementById('inspTabChat');
  const tabField = document.getElementById('inspTabField');
  const paneChat = document.getElementById('inspChatPane');
  const paneField = document.getElementById('inspFieldPane');
  const clearBtn = document.getElementById('btnClearChat');
  const chatCount = document.getElementById('chatCount');
  if (!tabChat || !tabField || !paneChat || !paneField) return;

  const setTab = (tab) => {
    const isChat = tab === 'chat';
    tabChat.classList.toggle('active', isChat);
    tabField.classList.toggle('active', !isChat);
    tabChat.setAttribute('aria-selected', String(isChat));
    tabField.setAttribute('aria-selected', String(!isChat));
    paneChat.hidden = !isChat;
    paneField.hidden = isChat;
    if (clearBtn) clearBtn.hidden = !isChat;
    if (chatCount) chatCount.hidden = !isChat;
    if (!isChat) window._emrPreview?.renderFieldInspector?.();
  };

  window.switchInspectorTab = setTab;
  tabChat.addEventListener('click', () => setTab('chat'));
  tabField.addEventListener('click', () => setTab('field'));
  setTab('chat');
}

// ─── Global Command Palette (⌘K / Ctrl+K) ───
function setupCommandPalette() {
  const wrap = document.getElementById('cmdWrap');
  const input = document.getElementById('cmdInput');
  const pop = document.getElementById('cmdPop');
  if (!wrap || !input || !pop) return;

  let activeItems = [];
  let activeIdx = 0;

  const buildItems = (q) => {
    const query = (q || '').trim().toLowerCase();
    const list = [];

    // 1. Fields of active record
    const curType = store.getTypeConfig(store.state.activeType);
    for (const f of curType?.fields || []) {
      if (f.enabled === false) continue;
      list.push({
        label: `跳转到「${f.label}」`,
        hint: '字段',
        run: () => {
          window._emrPreview?.focusField?.(f.key);
        },
      });
    }

    // 2. Quick actions
    list.push(
      { label: '重新生成整份病历', hint: '操作', run: () => window._emrPreview?._regenerate?.() },
      { label: '保存当前病历', hint: '操作', run: () => window._emrPreview?._saveRecord?.() },
      { label: '另存为新记录', hint: '操作', run: () => window._emrPreview?._saveAsNew?.() },
      { label: '进入 / 退出逐项审核', hint: '视图', run: () => window._emrPreview?.toggleReviewMode?.() },
      { label: '打开模板管理', hint: '操作', run: () => window._emrPreview?._showTypeTemplateModal?.() },
      { label: '查看保存历史', hint: '操作', run: () => window._emrPreview?._showHistory?.() },
      { label: '打印 / 导出 PDF', hint: '导出', run: () => window.printEmrWithHeader?.() },
      { label: '导出 Markdown', hint: '导出', run: () => window._emrPreview?._exportMarkdown?.() },
    );

    // 3. All enabled record types
    const reg = store.state.recordRegistry;
    for (const cat of reg?.categories || []) {
      if (cat.enabled === false) continue;
      for (const t of cat.types || []) {
        if (t.enabled === false) continue;
        list.push({
          label: `打开「${t.label}」`,
          hint: cat.label,
          run: () => store.setActiveType(t.id),
        });
      }
    }

    // 4. Patients
    for (const p of store.state.patients || []) {
      list.push({
        label: `切换患者：${p.name}`,
        hint: [p.bedNo ? `${p.bedNo}床` : '', p.inpatientNo ? `#${p.inpatientNo}` : ''].filter(Boolean).join(' ') || '患者',
        run: () => {
          const btn = document.querySelector(`.side-pat-row[data-pid="${CSS.escape(p.id)}"]`);
          if (btn) btn.click();
          else {
            store.setState({ currentPatient: p, currentRecordId: null, chatMessages: [], lastGenerationStats: null, generationStatsByType: {} });
          }
        },
      });
    }

    // 5. Diseases
    for (const cat of store.state.diseaseCategories || []) {
      for (const d of cat.diseases || []) {
        list.push({
          label: `切换病种：${d.name}`,
          hint: cat.name,
          run: () => store.setState({ currentDisease: d.name }),
        });
      }
    }

    return list.filter(it => !query || it.label.toLowerCase().includes(query) || it.hint.toLowerCase().includes(query)).slice(0, 10);
  };

  const render = () => {
    activeItems = buildItems(input.value);
    activeIdx = 0;
    if (activeItems.length === 0) {
      pop.innerHTML = '<div class="cmd-empty">没有匹配项</div>';
    } else {
      pop.innerHTML = activeItems.map((it, idx) =>
        `<button type="button" class="cmd-row${idx === activeIdx ? ' active' : ''}" data-idx="${idx}">
          <span>${it.label.replace(/</g, '&lt;')}</span>
          <span class="cmd-hint">${it.hint.replace(/</g, '&lt;')}</span>
        </button>`
      ).join('');
      pop.querySelectorAll('.cmd-row').forEach(btn => {
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        btn.addEventListener('click', () => {
          const item = activeItems[Number(btn.dataset.idx)];
          wrap.classList.remove('open');
          input.value = '';
          input.blur();
          item?.run();
        });
      });
    }
    wrap.classList.add('open');
  };

  const syncActiveRow = () => {
    pop.querySelectorAll('.cmd-row').forEach((btn, i) => btn.classList.toggle('active', i === activeIdx));
  };

  input.addEventListener('focus', render);
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (activeItems.length) { activeIdx = (activeIdx + 1) % activeItems.length; syncActiveRow(); }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (activeItems.length) { activeIdx = (activeIdx - 1 + activeItems.length) % activeItems.length; syncActiveRow(); }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = activeItems[activeIdx];
      if (item) {
        wrap.classList.remove('open');
        input.value = '';
        input.blur();
        item.run();
      }
    } else if (e.key === 'Escape') {
      wrap.classList.remove('open');
      input.blur();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      input.focus();
      input.select();
    }
  });
}

// ─── Model Badge Updater ───
async function updateModelBadge() {
  const badge = document.getElementById('modelBadge');
  if (!badge) return;
  const activeId = localStorage.getItem('activeModelId') || '';
  if (activeId === '__offline__') {
    badge.textContent = '📴 离线模式';
    return;
  }
  try {
    const res = await fetch('/api/settings/env');
    const config = await res.json();
    if (config && config.defaultProvider) {
      const providerLabel = { openai: 'OpenAI', claude: 'Claude', gemini: 'Gemini', deepseek: 'DeepSeek', openrouter: 'OpenRouter', ollama: 'Ollama', custom: '自定义 OpenAI 兼容' };
      const providerConfig = config[config.defaultProvider];
      if (providerConfig && providerConfig.model) {
        const displayLabel = providerConfig.name || providerLabel[config.defaultProvider] || config.defaultProvider;
        const thinkMap = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max', true: 'Think', default: '默认' };
        const thinkTag = thinkMap[String(config.thinkLevel || '').toLowerCase()] || '';
        badge.textContent = `🧠 ${displayLabel} - ${providerConfig.model}${thinkTag ? ` · ${thinkTag}` : ''}`;
        return;
      }
    }
    badge.textContent = '⚙️ 未配置模型';
  } catch {
    badge.textContent = '⚙️ 未配置模型';
  }
}

// ─── Loading Overlay ───
let loadingTimer = null;
let loadingStartedAt = 0;

function stopLoadingTimer() {
  if (loadingTimer) {
    clearInterval(loadingTimer);
    loadingTimer = null;
  }
}

function renderLoading() {
  const chatArea = document.getElementById('chatMessages');
  if (!chatArea) return;

  // 结束：移除覆盖层
  if (!store.state.loading || !store.state.loadingLabel) {
    chatArea.querySelectorAll('.loading-overlay').forEach((el) => el.remove());
    stopLoadingTimer();
    loadingStartedAt = 0;
    return;
  }

  // 复用同一个覆盖层，避免进度更新时计时器被重置
  let overlay = chatArea.querySelector('.loading-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'loading-overlay';
    overlay.innerHTML = `
      <div class="spinner"></div>
      <span class="loading-label"></span>
      <span class="loading-elapsed"></span>
    `;
    chatArea.appendChild(overlay);
    loadingStartedAt = Date.now();
  }

  overlay.querySelector('.loading-label').textContent = store.state.loadingLabel;
  chatArea.scrollTop = chatArea.scrollHeight;

  // 本地模型（CPU 推理）较慢，显示已等待时长，避免看起来像卡死
  const elapsedEl = overlay.querySelector('.loading-elapsed');
  const tick = () => {
    const sec = Math.floor((Date.now() - loadingStartedAt) / 1000);
    elapsedEl.textContent =
      sec < 20
        ? ` · 已等待 ${sec} 秒`
        : ` · 已等待 ${sec} 秒（本地模型推理较慢，请耐心等待）`;
  };
  tick();
  if (!loadingTimer) loadingTimer = setInterval(tick, 1000);
}

// ─── Chat Count ───
function updateChatCount() {
  const el = document.getElementById('chatCount');
  if (el) {
    const count = store.state.chatMessages.length;
    el.textContent = `${count} 条`;
  }
}

// ─── Keyboard Shortcuts ───
function setupKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    // Ctrl+B: toggle sidebar
    if ((e.ctrlKey || e.metaKey) && e.key === 'b') {
      e.preventDefault();
      store.setState({ sidebarCollapsed: !store.state.sidebarCollapsed });
    }
    // Ctrl+M: open model settings
    if ((e.ctrlKey || e.metaKey) && e.key === 'm') {
      e.preventDefault();
      const btn = document.getElementById('btnModels');
      btn?.click();
    }
    // Ctrl+P: print (already browser default, but we ensure it works)
    // Escape: already handled by modals
  });
}

// ─── Sidebar Toggle ───
function setupSidebarToggle() {
  const btn = document.getElementById('toggleSidebar');
  const sidebar = document.getElementById('sidebar');
  if (!btn || !sidebar) return;

  const update = () => {
    sidebar.classList.toggle('collapsed', store.state.sidebarCollapsed);
  };

  update();
  store.subscribe('sidebarCollapsed', update);

  btn.addEventListener('click', () => {
    store.setState({ sidebarCollapsed: !store.state.sidebarCollapsed });
  });
}

// ─── Right Chat Sidebar Toggle ───
function setupChatSidebarToggle() {
  const headerBtn = document.getElementById('toggleChatSidebar');
  const collapseBtn = document.getElementById('btnCollapseChat');
  const chatPane = document.getElementById('chatPane');
  const divider = document.getElementById('paneDivider');
  if (!chatPane) return;

  const update = () => {
    const collapsed = !!store.state.chatCollapsed;
    chatPane.classList.toggle('collapsed', collapsed);
    if (divider) divider.hidden = collapsed;
    if (headerBtn) {
      headerBtn.classList.toggle('active', !collapsed);
      headerBtn.title = collapsed ? '展开 AI 对话' : '收起 AI 对话';
    }
  };

  update();
  store.subscribe('chatCollapsed', update);

  const toggle = () => store.setState({ chatCollapsed: !store.state.chatCollapsed });
  headerBtn?.addEventListener('click', toggle);
  collapseBtn?.addEventListener('click', toggle);
}

function setupSettingsDropdown() {
  const dd = document.getElementById('settingsDropdown');
  const btn = document.getElementById('btnSettingsMenu');
  if (!dd || !btn) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    document.querySelectorAll('.dropdown.open, .date-popover-wrap.open').forEach(el => {
      if (el !== dd) el.classList.remove('open');
    });
    dd.classList.toggle('open');
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.dropdown') && !e.target.closest('.date-popover-wrap')) {
      document.querySelectorAll('.dropdown.open, .date-popover-wrap.open').forEach(el => el.classList.remove('open'));
    }
    if (!e.target.closest('#cmdWrap')) {
      document.getElementById('cmdWrap')?.classList.remove('open');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.dropdown.open, .date-popover-wrap.open').forEach(el => el.classList.remove('open'));
    document.getElementById('cmdWrap')?.classList.remove('open');
    // Close top-most modal overlay on Escape
    const overlays = document.querySelectorAll('#modalContainer .pm-modal-overlay, #modalContainer .modal-overlay');
    if (overlays.length > 0) {
      overlays[overlays.length - 1].remove();
    }
  });
}

function updateDiseasePill() {
  const pill = document.getElementById('activeDiseasePill');
  if (!pill) return;
  const disease = store.state.currentDisease;
  if (disease) {
    pill.textContent = disease;
    pill.hidden = false;
  } else {
    pill.textContent = '';
    pill.hidden = true;
  }
}

function updatePrintHeader() {
  const el = document.getElementById('printHeader');
  if (!el) return;
  const p = store.state.currentPatient || {};
  const disease = store.state.currentDisease || '';
  const activeType = store.state.activeType;
  const typeCfg = store.getTypeConfig(activeType);
  const dt = store.getRecordDateTime(activeType);
  const metaParts = [
    p.name ? `姓名：${p.name}` : '',
    p.gender ? `性别：${p.gender}` : '',
    p.age ? `年龄：${p.age}岁` : '',
    p.bedNo ? `床号：${p.bedNo}` : '',
    p.inpatientNo ? `住院号：${p.inpatientNo}` : '',
    disease ? `诊断/病种：${disease}` : '',
    dt ? `记录时间：${dt}` : '',
  ].filter(Boolean);
  el.innerHTML = `
    <h2>${typeCfg?.label || '电子病历'}</h2>
    <div class="print-meta">${metaParts.join('　|　')}</div>
  `;
}

// ─── Export / Print ───
function setupExport() {
  window.printEmrWithHeader = () => {
    const hasData = store.state.emrData || store.getActiveTypeData();
    if (hasData) {
      updatePrintHeader();
      window.print();
    } else {
      store.toast('info', '请先生成病历');
    }
  };
  const btn = document.getElementById('btnExport');
  btn?.addEventListener('click', window.printEmrWithHeader);
}



// ─── Prompts Button ───
function setupPromptsButton() {
  const btn = document.getElementById('btnPrompts');
  btn?.addEventListener('click', () => {
    window.open('/prompts', '_blank');
  });
}

// ─── Record Types Button ───
function setupRecordTypesButton() {
  const btn = document.getElementById('btnRecordTypes');
  btn?.addEventListener('click', () => {
    window.open('/record-types', '_blank');
  });
}

// ─── Diseases Button ───
function setupDiseasesButton() {
  const btn = document.getElementById('btnDiseases');
  btn?.addEventListener('click', () => {
    window.open('/diseases', '_blank');
  });
}

// ─── Load Registry from API ───
async function loadRegistry() {
  try {
    const registry = await recordTypeApi.getRegistry();
    store.setState({ recordRegistry: registry });
    console.log('[EMR v2] Registry loaded:', registry.categories.length, 'categories');
  } catch (err) {
    console.error('[EMR v2] Failed to load registry:', err);
    store.toast('error', '加载病历类型配置失败');
  }
}

// ─── Render category tabs + type tabs from registry ───
function renderCategoryTabs() {
  const categoryTabs = document.getElementById('categoryTabs');
  const typeTabs = document.getElementById('typeTabs');
  if (!categoryTabs || !typeTabs) return;

  const reg = store.state.recordRegistry;
  if (!reg) return;

  const activeCategory = store.state.activeCategory;
  const activeType = store.state.activeType;

  // Render only enabled categories
  categoryTabs.innerHTML = reg.categories
    .filter(cat => cat.enabled !== false)
    .map(cat => {
      const isActive = cat.id === activeCategory;
      return `<button class="cat-tab ${isActive ? 'active' : ''}" data-category="${cat.id}">${cat.label}</button>`;
    }).join('');

  // Bind category tab clicks
  categoryTabs.querySelectorAll('.cat-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const catId = tab.dataset.category;
      const cat = store.state.recordRegistry?.categories.find(c => c.id === catId);
      if (cat && cat.types.length > 0) {
        const firstEnabledType = cat.types.find(t => t.enabled !== false);
        if (firstEnabledType) {
          // Let setActiveType resolve the category and reset currentRecordId —
          // pre-setting activeType would bypass that protection.
          store.setActiveType(firstEnabledType.id);
          renderCategoryTabs();
          renderTypeTabs();
        }
      }
    });
  });

  // Render type tabs for active category
  renderTypeTabs();
}

function renderTypeTabs() {
  const typeTabs = document.getElementById('typeTabs');
  if (!typeTabs) return;

  const reg = store.state.recordRegistry;
  if (!reg) return;

  const activeCategory = store.state.activeCategory;
  const activeType = store.state.activeType;
  const cat = reg.categories.find(c => c.id === activeCategory);
  if (!cat) {
    typeTabs.innerHTML = '';
    return;
  }

  typeTabs.innerHTML = cat.types
    .filter(t => t.enabled !== false)
    .map(t => {
      const isActive = t.id === activeType;
      const fields = (t.fields || []).filter(f => f.enabled !== false && !/(signed|signature)$/i.test(f.key));
      const data = t.storeKey ? store.state[t.storeKey] : null;
      const filled = data ? fields.filter(f => data[f.key] && String(data[f.key]).trim()).length : 0;
      const total = fields.length;
      const ratio = total > 0 ? `<span class="type-ratio">${filled}/${total}</span>` : '';
      const dot = filled > 0 ? '<span class="filled-dot" title="已有内容"></span>' : '';
      return `<button class="type-tab ${isActive ? 'active' : ''}" data-type="${t.id}">${dot}<span class="type-label">${t.label}</span>${ratio}</button>`;
    }).join('');

  // Bind type tab clicks
  typeTabs.querySelectorAll('.type-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const typeId = tab.dataset.type;
      store.setActiveType(typeId);
      renderTypeTabs();
    });
  });
}

// ─── Pane Divider (draggable horizontal resize for right chat sidebar) ───
function setupPaneDivider() {
  const divider = document.getElementById('paneDivider');
  const chatPane = document.getElementById('chatPane');
  const container = document.getElementById('contentSplit');
  if (!divider || !chatPane || !container) return;

  let isDragging = false;

  divider.addEventListener('mousedown', (e) => {
    isDragging = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    const rect = container.getBoundingClientRect();
    const rawWidth = rect.right - e.clientX;
    const maxW = Math.min(720, Math.floor(rect.width * 0.65));
    const width = Math.max(280, Math.min(maxW, rawWidth));
    chatPane.style.width = `${width}px`;
  });

  document.addEventListener('mouseup', () => {
    if (isDragging) {
      isDragging = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
  });
}

// ─── Initialize ───
async function init() {
  try {
    // Wait for DB
    await db.ensureSamplePatient();

    // Load registry from API (must be before component init)
    await loadRegistry();

    // Setup basic UI
    setupKeyboardShortcuts();
    setupSidebarToggle();
    setupChatSidebarToggle();
    setupSettingsDropdown();
    setupInspectorTabs();
    setupCommandPalette();
    setupExport();
    setupPromptsButton();
    setupRecordTypesButton();
    setupDiseasesButton();
    setupPaneDivider();

    // Update model badge
    updateModelBadge();
    window.addEventListener('storage', (e) => {
      if (e.key === 'models' || e.key === 'activeModelId') updateModelBadge();
    });

    // Subscribe global renderers
    store.subscribe('toastMessage', renderToast);
    store.subscribe('loading', (val) => { renderLoading(); if (!val) renderTypeTabs(); });
    store.subscribe('loadingLabel', renderLoading);
    store.subscribe('chatMessages', updateChatCount);
    store.subscribe('currentDisease', () => { updateDiseasePill(); renderTypeTabs(); });
    store.subscribe('currentPatient', () => { updateBreadcrumb(); renderSidePatients(); });
    store.subscribe('patients', () => renderSidePatients());
    updateDiseasePill();
    updateBreadcrumb();
    renderSidePatients();

    // Render category/type tabs from registry
    renderCategoryTabs();
    store.subscribe('recordRegistry', () => renderCategoryTabs());
    store.subscribe('activeCategory', () => renderCategoryTabs());
    store.subscribe('activeType', () => { renderTypeTabs(); updateBreadcrumb(); });

  // Re-render when registry changes (fields may have been toggled)
  document.addEventListener('visibilitychange', async () => {
    if (!document.hidden) {
      await loadRegistry();
      // If active type is now disabled, switch to first enabled type
      const activeType = store.state.activeType;
      const typeConfig = store.getTypeConfig(activeType);
      if (typeConfig && typeConfig.enabled === false) {
        const reg = store.state.recordRegistry;
        for (const cat of reg.categories) {
          const firstEnabled = cat.types.find(t => t.enabled !== false);
          if (firstEnabled) {
            store.setActiveType(firstEnabled.id);
            break;
          }
        }
      }
      // Reload disease categories (may have been edited in /diseases page)
      const cats = await loadDiseaseCategories();
      store.setState({ diseaseCategories: cats });
    }
  });

    // Load disease categories from API (must be before DiseaseTree init)
    const diseaseCategories = await loadDiseaseCategories();
    store.setState({ diseaseCategories });
    console.log('[EMR v2] Disease categories loaded:', diseaseCategories.length, 'categories');

    // Initialize components
    const diseaseTree = new DiseaseTree(document.getElementById('diseaseTree'));
    await diseaseTree.render();
    components.push(diseaseTree);

    const chatArea = new ChatArea(
      document.getElementById('chatMessages'),
      document.getElementById('chatInput'),
      document.getElementById('btnSend')
    );
    await chatArea.render();
    components.push(chatArea);

    const emrPreview = new EmrPreview(document.getElementById('dynamicPreview'));
    await emrPreview.render();
    window._emrPreview = emrPreview;
    components.push(emrPreview);

    const settings = new SettingsPanel(document.getElementById('btnModels'));
    await settings.render();
    // SettingsPanel is singleton; no need to store for destroy
    components.push(settings);

    const patientManager = new PatientManager();
    await patientManager.render();
    components.push(patientManager);

    console.log('[EMR v2] All components initialized.');
  } catch (err) {
    console.error('[EMR v2] Initialization error:', err);
    store.toast('error', '应用初始化失败: ' + err.message);
  }
}

// ─── Error Boundary ───
window.addEventListener('unhandledrejection', (e) => {
  console.error('[EMR v2] Unhandled rejection:', e.reason);
  store.toast('error', e.reason?.message || '发生未知错误');
});

// ─── Startup ───
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

// ─── Hot-reload support (for development) ───
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    components.forEach((c) => c.destroy());
    components = [];
  });
}
