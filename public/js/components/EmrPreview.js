/**
 * EmrPreview — registry-driven preview panel.
 * Renders content into #dynamicPreview based on active type from store.
 *
 * Usage:
 *   import { EmrPreview } from './components/EmrPreview.js';
 *   const preview = new EmrPreview(document.getElementById('dynamicPreview'));
 *   preview.render();
 */
import { store } from '../store.js';
import { db } from '../db.js';
import * as api from '../services/api.js';
import { formatGenerationStats } from '../utils/stats.js';
import { getPatientInfo } from '../utils/patient.js';

function _normalizeValue(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    return v.map(item => {
      if (typeof item === 'string') return item;
      if (typeof item === 'object' && item !== null) return Object.values(item).join('：');
      return String(item);
    }).join('\n');
  }
  if (typeof v === 'object') return JSON.stringify(v, null, 2);
  return String(v);
}

function _createCopyBtn(value) {
  const COPY_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>';
  const CHECK_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6L9 17l-5-5"/></svg>';
  const btn = document.createElement('button');
  btn.className = 'copy-btn';
  btn.innerHTML = COPY_SVG;
  btn.title = '复制';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    navigator.clipboard.writeText(value).then(() => {
      btn.innerHTML = CHECK_SVG;
      btn.classList.add('copied');
      setTimeout(() => { btn.innerHTML = COPY_SVG; btn.classList.remove('copied'); }, 2000);
    }).catch(() => {
      store.toast('error', '复制失败');
    });
  });
  return btn;
}

export class EmrPreview {
  constructor(containerEl) {
    this.el = containerEl;
    this._unsub = [];
    this._dataUnsub = null;  // subscription for the active type's storeKey
    this._progressEl = null; // toolbar progress pill, updated in place
  }

  render() {
    this._subscribe();
    this._renderActiveType();
  }

  destroy() {
    this._unsub.forEach(fn => fn());
    this._unsub = [];
    if (this._dataUnsub) { this._dataUnsub(); this._dataUnsub = null; }
  }

  _subscribe() {
    // A5: instead of hardcoding 13 storeKeys, subscribe to activeType changes
    // and dynamically (re)subscribe to the current active type's storeKey.
    // This covers custom types added via RecordTypeManager whose storeKey
    // would never be in a hardcoded list.
    this._unsub.push(store.subscribe('activeType', () => this._resubscribeDataKey()));
    this._unsub.push(store.subscribe('currentDisease', () => this._renderActiveType()));
    // Deliberately NOT subscribed to `loading`: swapping the whole panel for
    // an overlay (and back) re-created every field on each state change and
    // restarted .emr-content's fadeIn animation — perceived as flicker.
    // Generation progress is shown by a small pill in the toolbar instead.
    // Re-render when registry changes (fields may have been toggled)
    this._unsub.push(store.subscribe('recordRegistry', () => {
      this._resubscribeDataKey();
      this._renderActiveType();
    }));
    // Initial subscription for whichever type is active at boot
    this._resubscribeDataKey();
  }

  /** (Re)subscribe to the active type's storeKey so editing its fields
   *  triggers a re-render. Called on activeType/registry changes. */
  _resubscribeDataKey() {
    if (this._dataUnsub) { this._dataUnsub(); this._dataUnsub = null; }
    const activeType = store.state.activeType;
    const typeConfig = store.getTypeConfig(activeType);
    if (typeConfig && typeConfig.storeKey) {
      this._dataUnsub = store.subscribe(typeConfig.storeKey, () => this._renderActiveType());
    }
    this._renderActiveType();
  }

  _renderActiveType() {
    const container = this.el;
    if (!container) return;

    const activeType = store.state.activeType;
    const typeConfig = store.getTypeConfig(activeType);
    if (!typeConfig) {
      container.innerHTML = `<div class="emr-placeholder"><div class="icon">📋</div><div>未知病历类型</div></div>`;
      return;
    }
    if (typeConfig.enabled === false) {
      container.innerHTML = `<div class="emr-placeholder"><div class="icon">🚫</div><div>此病历类型已禁用</div><div style="font-size:12px;color:var(--text-muted)">请在配置页面启用</div></div>`;
      return;
    }

    const data = store.getActiveTypeData();
    const disease = store.state.currentDisease;

    container.innerHTML = '';

    // Toolbar
    const toolbar = document.createElement('div');
    toolbar.className = 'emr-toolbar';
    toolbar.innerHTML = `
      <button class="btn-primary" data-action="regenerate">🔄 重新生成</button>
      <button data-action="save">💾 保存病史</button>
      <button data-action="saveAs">📋 另存为新病史</button>
      <button data-action="history">📋 查看历史</button>
      <button data-action="export">📄 导出 MD</button>
      <span class="emr-generating" hidden></span>
    `;
    this._progressEl = toolbar.querySelector('.emr-generating');
    container.appendChild(toolbar);

    toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'regenerate') this._regenerate();
      else if (action === 'save') this._saveRecord();
      else if (action === 'saveAs') this._saveAsNew();
      else if (action === 'history') this._showHistory();
      else if (action === 'export') this._exportMarkdown();
    });

    // Keep the existing fields on screen while generating — no overlay swap.
    // `loading` is intentionally unused here (see _subscribe).

    // Render fields from registry
    const content = document.createElement('div');
    content.className = 'emr-content';

    // Show hint banner when no data
    if (!data && disease) {
      const hint = document.createElement('div');
      hint.className = 'emr-hint';
      hint.innerHTML = `📋 点击上方「🔄 重新生成」按钮生成${typeConfig.label}内容`;
      content.appendChild(hint);
    }

    const fields = typeConfig.fields || [];
    for (const field of fields) {
      if (field.enabled === false) continue;
      const value = data ? _normalizeValue(data[field.key]) : '';

      const section = document.createElement('div');
      section.className = 'emr-section';
      section.dataset.field = field.key;

      const labelDiv = document.createElement('div');
      labelDiv.className = 'label';
      labelDiv.textContent = field.label;
      labelDiv.appendChild(_createCopyBtn(value));
      section.appendChild(labelDiv);

      const valueDiv = document.createElement('div');
      valueDiv.className = 'value';
      valueDiv.contentEditable = 'true';
      valueDiv.textContent = value;
      if (!data) {
        valueDiv.classList.add('value-empty');
      }
      valueDiv.addEventListener('blur', () => {
        const newValue = valueDiv.textContent || '';
        const current = store.getActiveTypeData() || {};
        if (current[field.key] !== newValue) {
          store.setTypeData(activeType, { ...current, [field.key]: newValue });
        }
      });
      valueDiv.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          valueDiv.blur();
        }
      });

      section.appendChild(valueDiv);
      content.appendChild(section);
    }

    // Generation stats (Ollama only; cleared on history load/type switch)
    const lastStats = store.state.lastGenerationStats;
    if (lastStats && lastStats.typeId === activeType) {
      const statsText = formatGenerationStats(lastStats);
      if (statsText) {
        const statsEl = document.createElement('div');
        statsEl.className = 'emr-stats';
        statsEl.textContent = `本次生成：${statsText}`;
        content.appendChild(statsEl);
      }
    }

    container.appendChild(content);
  }

  // ──────────────────────────────────────────────
  //  Actions (use unified generateRecord)
  // ──────────────────────────────────────────────

  /** Small toolbar pill — updated in place, never re-renders the panel. */
  _setGenerationProgress(text) {
    if (!this._progressEl) return;
    this._progressEl.hidden = false;
    this._progressEl.textContent = text;
  }

  _clearGenerationProgress() {
    if (!this._progressEl) return;
    this._progressEl.hidden = true;
    this._progressEl.textContent = '';
  }

  async _regenerate() {
    if (!store.state.currentDisease) {
      store.toast('info', '请先选择疾病');
      return;
    }
    store.setState({ loading: true, loadingLabel: '重新生成中...', lastGenerationStats: null });
    this._setGenerationProgress('重新生成中…');
    try {
      const activeType = store.state.activeType;
      const disease = store.state.currentDisease;
      const patientInfo = getPatientInfo();

      // Build context from contextDependencies (e.g. firstCourse for attending)
      const contextData = store.buildContextData(activeType);

      // 流式生成：本地小模型边生成边反馈进度，避免长时间“无反应”
      let lastUpdate = 0;
      const result = await api.generateRecordStream(
        activeType,
        { disease, patientInfo, contextData },
        ({ received }) => {
          const now = Date.now();
          if (now - lastUpdate < 400) return;
          lastUpdate = now;
          // Only this tiny span changes — the fields stay mounted.
          this._setGenerationProgress(`生成中… 已输出 ${received} 字`);
          // Keeps the chat-area status label in sync (it does not re-render
          // this panel).
          store.setState({ loadingLabel: `生成中… 已输出 ${received} 字` });
        },
      );

      if (result.emr) {
        // Set stats BEFORE the data: only setTypeData triggers a render now,
        // so the panel is rebuilt once with the final content and stats
        // together (no double fade-in flash at the end).
        store.setState({
          loading: false,
          loadingLabel: '',
          error: null,
          currentRecordId: null,
          lastGenerationStats: result.stats
            ? { ...result.stats, typeId: activeType }
            : null,
        });
        this._clearGenerationProgress();
        store.setTypeData(activeType, result.emr);
        store.toast('success', '病历已更新');
      } else {
        this._clearGenerationProgress();
        store.setState({
          loading: false,
          loadingLabel: '',
          error: 'AI 返回空数据，请重试',
          lastGenerationStats: null,
        });
        store.toast('error', '生成失败，请重试');
      }
    } catch (err) {
      this._clearGenerationProgress();
      store.setState({
        loading: false,
        loadingLabel: '',
        error: err.message,
        lastGenerationStats: null,
      });
      store.toast('error', err.message);
    }
  }

  async _saveRecord() {
    let patient = store.state.currentPatient;
    const disease = store.state.currentDisease;

    if (!disease) {
      store.toast('error', '请先选择疾病');
      return;
    }

    // Auto-create patient if none exists
    if (!patient || !patient.id) {
      const g = (id) => document.getElementById(id);
      patient = {
        name: g('patientName')?.value || '示例患者',
        gender: g('patientGender')?.value || '男',
        age: parseInt(g('patientAge')?.value) || 0,
        bedNo: g('patientBed')?.value || '',
      };
      const id = await db.savePatient(patient);
      patient.id = id;
      store.setState({ currentPatient: patient });
      const patients = await db.getPatients();
      store.setState({ patients });
    }

    try {
      const activeType = store.state.activeType;
      const typeConfig = store.getTypeConfig(activeType);
      const data = store.getActiveTypeData();

      if (!data) {
        store.toast('error', '没有可保存的病历数据');
        return;
      }

      // A6: block saving data that belongs to a different patient.
      // _patientId is stamped by store.setTypeData(); if residual data from
      // a previous patient somehow survives, this prevents wrong-patient
      // documentation (a serious medical-legal adverse event).
      if (data._patientId && patient?.id && data._patientId !== patient.id) {
        store.toast('error', '数据与当前患者不匹配，请重新选择患者后再保存');
        return;
      }

      // Build record with type-specific fields
      const record = {
        id: store.state.currentRecordId || undefined,
        patientId: patient.id,
        disease,
        type: activeType,
      };
      if (typeConfig?.fields) {
        for (const field of typeConfig.fields) {
          if (field.enabled === false) continue;
          record[field.key] = data[field.key] || '';
        }
      }

      const savedId = await db.saveRecord(record);
      store.setState({ currentRecordId: savedId });
      store.toast('success', '病历已保存');
    } catch (err) {
      store.toast('error', '保存失败: ' + err.message);
    }
  }

  async _saveAsNew() {
    store.setState({ currentRecordId: null });
    await this._saveRecord();
  }

  /**
   * Load a saved record into the store. Also restores the disease — otherwise
   * after a page refresh the user has to click a disease (which clears all
   * type data) before generating, wiping the record they just loaded.
   */
  _applyLoadedRecord(record) {
    if (!record || !record.type) return;

    const typeConfig = store.getTypeConfig(record.type);
    const enabledKeys = new Set(
      (typeConfig?.fields || []).filter(f => f.enabled !== false).map(f => f.key)
    );

    let content = record.content;
    if (typeof content === 'string') {
      try { content = JSON.parse(content); } catch { content = {}; }
    }
    if (!content || typeof content !== 'object' || Object.keys(content).length === 0) {
      content = record; // fallback for legacy rows without content JSON
    }

    const filtered = {};
    for (const [k, v] of Object.entries(content)) {
      if (enabledKeys.size === 0 || enabledKeys.has(k)) filtered[k] = v;
    }

    if (record.disease && record.disease !== store.state.currentDisease) {
      // Loading a record for another disease starts a fresh context, just
      // like clicking that disease in the sidebar — otherwise stale data from
      // the previous disease could leak into the next generation.
      store.clearAllTypeData();
      store.setState({ currentDisease: record.disease });
    }
    store.setState({ currentRecordId: record.id, lastGenerationStats: null });
    store.setTypeData(record.type, filtered);
  }

  async _showHistory() {
    const patient = store.state.currentPatient;
    if (!patient) {
      store.toast('info', '请先选择患者');
      return;
    }

    try {
      const allRecords = await db.getRecords(patient.id);
      const currentType = store.state.activeType;
      const records = allRecords.filter(r => r.type === currentType);
      const typeConfig = store.getTypeConfig(currentType);
      const typeLabel = typeConfig?.label || currentType;

      const overlay = document.createElement('div');
      overlay.className = 'pm-modal-overlay';
      overlay.innerHTML = `
        <div class="pm-modal" style="max-width: 520px">
          <div class="pm-modal-header">
            <h3>${patient.name} - ${typeLabel} <span class="pm-count">${records.length}</span></h3>
            <button class="pm-modal-close">&times;</button>
          </div>
          <div class="pm-modal-body">
            <div class="pm-history-list">
              ${records.length === 0 ? `
                <div class="pm-empty-state">
                  <div class="pm-empty-icon">📋</div>
                  <div class="pm-empty-text">暂无病历记录</div>
                  <div class="pm-empty-hint">选择疾病后生成病历</div>
                </div>
              ` : records.map(r => {
                const content = typeof r.content === 'string' ? (() => { try { return JSON.parse(r.content); } catch { return {}; } })() : (r.content || {});
                const firstField = typeConfig?.fields?.[0];
                const preview = firstField ? (content[firstField.key] || '').substring(0, 20) : '';
                return `
                  <div class="pm-history-card" data-id="${r.id}">
                    <div class="pm-history-header">
                      <span class="pm-history-disease">${r.disease}</span>
                      <span class="pm-history-date">${new Date(r.createdAt).toLocaleDateString('zh-CN')}</span>
                    </div>
                    <div class="pm-history-chief">${preview || '无内容'}</div>
                    <div class="pm-history-actions">
                      <button class="pm-btn pm-btn-sm pm-btn-load" data-id="${r.id}">加载</button>
                      <button class="pm-btn pm-btn-sm pm-btn-delete-record" data-id="${r.id}">删除</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        </div>
      `;

      document.body.appendChild(overlay);

      const close = () => {
        overlay.classList.add('pm-modal-closing');
        setTimeout(() => overlay.remove(), 200);
      };

      overlay.querySelector('.pm-modal-close').addEventListener('click', close);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

      if (records.length === 0) return;

      overlay.querySelectorAll('.pm-btn-load').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const recordId = btn.dataset.id;
          const record = await db.getRecordById(recordId);
          if (record) {
            this._applyLoadedRecord(record);
            close();
            store.toast('success', '已加载病历');
          }
        });
      });

      overlay.querySelectorAll('.pm-btn-delete-record').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const recordId = btn.dataset.id;
          const confirmOverlay = document.createElement('div');
          confirmOverlay.className = 'pm-modal-overlay';
          confirmOverlay.innerHTML = `
            <div class="pm-modal pm-confirm-modal">
              <div class="pm-confirm-icon">⚠️</div>
              <div class="pm-confirm-title">确认删除</div>
              <div class="pm-confirm-text">确定要删除此病历记录吗？<br/>此操作无法恢复。</div>
              <div class="pm-confirm-actions">
                <button class="pm-btn pm-btn-secondary" id="confirmCancel">取消</button>
                <button class="pm-btn pm-btn-danger" id="confirmDelete">删除</button>
              </div>
            </div>
          `;
          document.body.appendChild(confirmOverlay);
          confirmOverlay.querySelector('#confirmCancel').addEventListener('click', () => confirmOverlay.remove());
          confirmOverlay.querySelector('#confirmDelete').addEventListener('click', async () => {
            try {
              await db.deleteRecord(recordId);
              confirmOverlay.remove();
              close();
              this._showHistory();
              store.toast('success', '已删除病历');
            } catch (err) {
              store.toast('error', '删除失败: ' + err.message);
              confirmOverlay.remove();
            }
          });
        });
      });

      overlay.querySelectorAll('.pm-history-card').forEach(card => {
        card.addEventListener('click', async (e) => {
          if (e.target.closest('.pm-btn')) return;
          const recordId = card.dataset.id;
          // Fetch the full row so legacy records whose `content` JSON is empty
          // can still be rebuilt from the data columns.
          const record = await db.getRecordById(recordId);
          if (record) {
            this._applyLoadedRecord(record);
            close();
            store.toast('success', '已加载病历');
          }
        });
      });
    } catch (err) {
      store.toast('error', '加载历史失败: ' + err.message);
    }
  }

  _exportMarkdown() {
    const data = store.getActiveTypeData();
    if (!data || Object.keys(data).length === 0) {
      store.toast('info', '没有可导出的内容');
      return;
    }

    const patient = store.state.currentPatient || {};
    const disease = store.state.currentDisease || '';
    const activeType = store.state.activeType;
    const typeConfig = store.getTypeConfig(activeType);
    const typeLabel = typeConfig?.label || activeType;
    const fields = typeConfig?.fields || [];
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    let md = `# ${patient.name || '未知'} - ${disease} - ${typeLabel}\n\n`;
    md += `**生成日期**：${date}\n\n`;

    for (const field of fields) {
      if (field.enabled === false) continue;
      const value = (data[field.key] || '').trim();
      if (!value) continue;
      md += `## ${field.label}\n\n${value}\n\n`;
    }

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${patient.name || '未知'}_${disease}_${typeLabel}_${date}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    store.toast('success', '已导出 Markdown 文件');
  }
}
