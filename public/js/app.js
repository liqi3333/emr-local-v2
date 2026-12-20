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
        badge.textContent = `🧠 ${providerLabel[config.defaultProvider] || config.defaultProvider} - ${providerConfig.model}`;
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
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.dropdown.open, .date-popover-wrap.open').forEach(el => el.classList.remove('open'));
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
      const data = t.storeKey ? store.state[t.storeKey] : null;
      const hasContent = !!(data && Object.entries(data).some(([k, v]) => !k.startsWith('_') && v && String(v).trim()));
      const dot = hasContent ? '<span class="filled-dot" title="已有内容"></span>' : '';
      return `<button class="type-tab ${isActive ? 'active' : ''}" data-type="${t.id}">${dot}<span>${t.label}</span></button>`;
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
    updateDiseasePill();

    // Render category/type tabs from registry
    renderCategoryTabs();
    store.subscribe('recordRegistry', () => renderCategoryTabs());
    store.subscribe('activeCategory', () => renderCategoryTabs());
    store.subscribe('activeType', () => renderTypeTabs());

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
