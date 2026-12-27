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
import { createStatsElement } from '../utils/stats.js';
import { getPatientInfo } from '../utils/patient.js';
import { icon } from '../utils/icons.js';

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
  const COPY_SVG = icon('copy', 13);
  const CHECK_SVG = icon('check', 13);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copy-btn';
  btn.innerHTML = `${COPY_SVG}<span>复制</span>`;
  btn.title = '复制';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    navigator.clipboard.writeText(value).then(() => {
      btn.innerHTML = `${CHECK_SVG}<span>已复制</span>`;
      btn.classList.add('copied');
      setTimeout(() => { btn.innerHTML = `${COPY_SVG}<span>复制</span>`; btn.classList.remove('copied'); }, 2000);
    }).catch(() => {
      store.toast('error', '复制失败');
    });
  });
  return btn;
}

const STAFF_TITLES = [
  '住院医师',
  '主治医师',
  '副主任医师',
  '主任医师',
  '护士',
  '护士长',
];
const STAFF_TITLE_MATCH_ORDER = ['副主任医师', '主任医师', '主治医师', '住院医师', '护士长', '护士'];
const FIELD_MAX_CHARS = {
  chief: 20,
  dailyRecord: 100,
  postopDailyRecord: 100,
};
const STAFF_TITLE_RANK = {
  '主任医师': 0,
  '副主任医师': 1,
  '主治医师': 2,
  '住院医师': 3,
  '护士长': 4,
  '护士': 5,
};
const STAFF_MODERATOR_KEYS = new Set([
  'discussionModerator',
  'difficultModerator',
  'deathDiscussionModerator',
]);
const STAFF_MULTI_KEYS = new Set([
  'discussionParticipants',
  'difficultParticipants',
  'deathDiscussionParticipants',
]);
const STAFF_FIELD_KEYS = new Set([
  ...STAFF_MODERATOR_KEYS,
  ...STAFF_MULTI_KEYS,
]);

function _parseStaffItem(raw) {
  let s = String(raw || '').trim();
  if (!s) return { name: '', title: '' };
  s = s.replace(/^主持人[：:]\s*/, '').trim();

  // Match "姓名（职称）" or "姓名(职称)"
  const parenMatch = s.match(/^(.*?)\s*[（(]([^）)]+)[）)]\s*$/);
  if (parenMatch) {
    const possibleTitle = parenMatch[2].trim();
    if (STAFF_TITLES.includes(possibleTitle)) {
      return { name: parenMatch[1].trim(), title: possibleTitle };
    }
  }

  // Match trailing title like "张三副主任医师" or "张三 副主任医师"
  for (const t of STAFF_TITLE_MATCH_ORDER) {
    if (s.endsWith(t)) {
      const name = s.slice(0, s.length - t.length).replace(/[\s(（]+$/, '').trim();
      return { name, title: t };
    }
  }

  return { name: s, title: '' };
}

function _parseStaffList(rawText, isMultiple) {
  const text = String(rawText || '').trim();
  if (!text) return [{ name: '', title: '' }];
  const parts = isMultiple
    ? text.split(/[、，,\n;；]+/).map(s => s.trim()).filter(Boolean)
    : [text];
  if (parts.length === 0) return [{ name: '', title: '' }];
  return parts.map(_parseStaffItem);
}

function _serializeStaffList(rows) {
  return rows
    .map(({ name, title }) => {
      const n = (name || '').trim();
      const t = (title || '').trim();
      if (!n && !t) return '';
      if (n && t) return `${n}（${t}）`;
      return n || t;
    })
    .filter(Boolean)
    .join('、');
}

function _escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _confirmDelete(title, messageHtml) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'pm-modal-overlay';
    overlay.innerHTML = `
      <div class="pm-confirm-dialog">
        <div class="pm-confirm-title">${_escapeHtml(title)}</div>
        <div class="pm-confirm-text">${messageHtml}</div>
        <div class="pm-confirm-actions">
          <button type="button" class="pm-btn pm-btn-cancel" id="confirmCancel">取消</button>
          <button type="button" class="pm-btn pm-btn-danger" id="confirmDelete">删除</button>
        </div>
      </div>
    `;
    const finish = (ok) => {
      overlay.remove();
      resolve(ok);
    };
    overlay.querySelector('#confirmCancel').addEventListener('click', () => finish(false));
    overlay.querySelector('#confirmDelete').addEventListener('click', () => finish(true));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish(false);
    });
    document.getElementById('modalContainer').appendChild(overlay);
  });
}

function _formatDateTimeCN(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}年${pad(d.getMonth() + 1)}月${pad(d.getDate())}日 ${pad(d.getHours())}时${pad(d.getMinutes())}分`;
}

function _toDatetimeLocalValue(str) {
  if (!str) return '';
  const m = String(str).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!m) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${m[1]}-${pad(m[2])}-${pad(m[3])}T${pad(m[4])}:${pad(m[5])}`;
}

export class EmrPreview {
  constructor(containerEl) {
    this.el = containerEl;
    this._unsub = [];
    this._dataUnsub = null;  // subscription for the active type's storeKey
    this._progressEl = null; // toolbar progress pill, updated in place
    this._refBarEl = null;   // dynamic summary bar of checked reference fields
    this._dateTextEl = null;
    this._datePickerEl = null;
    this._staffEditMode = new Set();
    this._staffConfirmedEmpty = new Set();
    this._dirtyTypes = new Set();
    this._saveSplitEl = null;
    this._dateLabelEl = null;
    this._viewMode = 'doc';       // 'doc' | 'review'
    this._reviewIdx = 0;
    this._selectedFieldKey = '';
    this._fieldStatus = new Map(); // `${typeId}:${fieldKey}` -> 'ai' | 'me' | 'done'
    this._inspAccOpen = { ref: true };
  }

  _getFieldStatus(typeId, key, val) {
    const hasVal = !!(val && String(val).trim());
    if (!hasVal) return { k: 'empty', text: '未填写', cls: '' };
    const st = this._fieldStatus.get(`${typeId}:${key}`);
    if (st === 'done') return { k: 'done', text: '已确认', cls: 'done' };
    if (st === 'ai') return { k: 'ai', text: 'AI 草稿 · 待审核', cls: 'ai' };
    return { k: 'me', text: '已编辑 · 待确认', cls: 'me' };
  }

  _setFieldStatus(typeId, key, status) {
    this._fieldStatus.set(`${typeId}:${key}`, status);
  }

  toggleReviewMode() {
    this._viewMode = this._viewMode === 'doc' ? 'review' : 'doc';
    this._reviewIdx = 0;
    this._renderActiveType();
  }

  focusField(fieldKey) {
    this._viewMode = 'doc';
    this._selectedFieldKey = fieldKey;
    this._renderActiveType();
    requestAnimationFrame(() => {
      const el = this.el?.querySelector(`.emr-section[data-field="${CSS.escape(fieldKey)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('is-targeted');
        setTimeout(() => el.classList.remove('is-targeted'), 1600);
      }
      this.renderFieldInspector();
    });
  }

  _selectField(fieldKey, syncDomOnly = false) {
    if (this._selectedFieldKey === fieldKey) return;
    this._selectedFieldKey = fieldKey;
    if (syncDomOnly && this.el) {
      this.el.querySelectorAll('.emr-section.is-selected').forEach(el => el.classList.remove('is-selected'));
      const cur = this.el.querySelector(`.emr-section[data-field="${CSS.escape(fieldKey)}"]`);
      cur?.classList.add('is-selected');
    }
    this.renderFieldInspector();
  }

  _markDirty(typeId = store.state.activeType) {
    if (!typeId) return;
    this._dirtyTypes.add(typeId);
    if (this._saveSplitEl && typeId === store.state.activeType) {
      this._saveSplitEl.classList.add('is-dirty');
    }
    const hint = document.getElementById('v3SaveHint');
    if (hint && typeId === store.state.activeType) {
      hint.classList.add('is-dirty');
      hint.textContent = '● 待保存';
    }
  }

  _clearDirty(typeId = store.state.activeType) {
    if (!typeId) return;
    this._dirtyTypes.delete(typeId);
    if (this._saveSplitEl && typeId === store.state.activeType) {
      this._saveSplitEl.classList.remove('is-dirty');
    }
    const hint = document.getElementById('v3SaveHint');
    if (hint && typeId === store.state.activeType) {
      hint.classList.remove('is-dirty');
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      hint.textContent = `● 已保存 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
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
    this._unsub.push(store.subscribe('contextSelection', () => this._syncRefCheckboxes()));
    this._unsub.push(store.subscribe('recordDates', () => this._syncDateBar()));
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

    // Sticky header (toolbar + inline date/time + dynamic selected-reference bar)
    const stickyHeader = document.createElement('div');
    stickyHeader.className = 'emr-sticky-header';

    // Toolbar (clean single-line with split save button & date capsule popover)
    const toolbar = document.createElement('div');
    toolbar.className = 'emr-toolbar';
    const currentDTInit = store.getRecordDateTime(activeType);
    const isDirty = this._dirtyTypes.has(activeType);
    toolbar.innerHTML = `
      <div class="v3-mode-seg" role="tablist">
        <button type="button" class="${this._viewMode === 'doc' ? 'active' : ''}" data-action="modeDoc">文档</button>
        <button type="button" class="${this._viewMode === 'review' ? 'active' : ''}" data-action="modeReview">逐项审核</button>
      </div>
      <span class="v3-save-hint${isDirty ? ' is-dirty' : ''}" id="v3SaveHint">${isDirty ? '● 待保存' : '● 已就绪'}</span>
      <div class="toolbar-spacer"></div>
      <div class="date-popover-wrap" id="emrDatePopover">
        <button type="button" class="date-capsule" data-dt-action="toggle" title="设置记录日期时间">
          ${icon('calendar', 13)}
          <span id="emrDateLabel">${_escapeHtml(currentDTInit || '设置时间')}</span>
        </button>
        <div class="date-popover">
          <label class="date-popover-label" for="emrDateText">记录日期时间（可手输）</label>
          <input type="text" id="emrDateText" class="emr-date-text" placeholder="如：2026年12月20日 15时55分" />
          <label class="date-popover-label" for="emrDatePicker">快速选择</label>
          <input type="datetime-local" id="emrDatePicker" class="emr-date-picker" title="选择精确到年月日几时几分" />
          <div class="date-popover-actions">
            <button type="button" class="emr-date-btn" data-dt-action="clear">清空</button>
            <button type="button" class="emr-date-btn" data-dt-action="now">此刻</button>
            <button type="button" class="emr-date-btn is-primary" data-dt-action="done">完成</button>
          </div>
        </div>
      </div>
      <div class="split-btn dropdown${isDirty ? ' is-dirty' : ''}" id="emrSaveSplit">
        <button type="button" class="btn-main" data-action="save"><span class="dirty-dot"></span>${icon('save', 14)}<span>保存</span></button>
        <button type="button" class="btn-caret" data-action="toggleSave" title="更多保存选项">${icon('chevronDown', 12)}</button>
        <div class="dropdown-menu">
          <button type="button" class="dropdown-item" data-action="save">保存当前记录</button>
          <button type="button" class="dropdown-item" data-action="saveAs">另存为新记录</button>
        </div>
      </div>
      <button data-action="templates" title="另存整份为模板或套用已保存模板">${icon('bookmark', 14)}<span>模板</span></button>
      <button class="btn-primary" data-action="regenerate">${icon('refresh', 14)}<span>重新生成</span></button>
      <div class="dropdown" id="emrExportDropdown">
        <button type="button" data-action="toggleExport">${icon('download', 14)}<span>导出</span>${icon('chevronDown', 12)}</button>
        <div class="dropdown-menu">
          <button type="button" class="dropdown-item" data-action="printPdf">打印 / 导出 PDF</button>
          <button type="button" class="dropdown-item" data-action="export">导出 Markdown</button>
          <div class="dropdown-divider"></div>
          <button type="button" class="dropdown-item" data-action="history">查看保存历史</button>
        </div>
      </div>
      <span class="emr-generating" hidden></span>
    `;
    this._progressEl = toolbar.querySelector('.emr-generating');
    this._saveSplitEl = toolbar.querySelector('#emrSaveSplit');
    this._dateLabelEl = toolbar.querySelector('#emrDateLabel');
    stickyHeader.appendChild(toolbar);

    // Dynamic selected-reference bar (shows checked items across all tabs)
    const refBar = document.createElement('div');
    refBar.className = 'emr-ref-bar';
    refBar.id = 'emrRefBar';
    this._refBarEl = refBar;
    stickyHeader.appendChild(refBar);

    const currentDT = store.getRecordDateTime(activeType);
    const dateTextEl = toolbar.querySelector('#emrDateText');
    const datePickerEl = toolbar.querySelector('#emrDatePicker');
    const datePopWrap = toolbar.querySelector('#emrDatePopover');
    const syncDateLabel = (val) => {
      if (this._dateLabelEl) this._dateLabelEl.textContent = (val || '').trim() || '设置时间';
    };
    this._dateTextEl = dateTextEl;
    this._datePickerEl = datePickerEl;
    dateTextEl.value = currentDT;
    datePickerEl.value = _toDatetimeLocalValue(currentDT);

    toolbar.querySelector('[data-dt-action="toggle"]').addEventListener('click', (e) => {
      e.stopPropagation();
      const wasOpen = datePopWrap.classList.contains('open');
      toolbar.querySelectorAll('.dropdown.open').forEach(d => d.classList.remove('open'));
      datePopWrap.classList.toggle('open', !wasOpen);
    });
    toolbar.querySelector('[data-dt-action="done"]').addEventListener('click', () => {
      datePopWrap.classList.remove('open');
    });
    dateTextEl.addEventListener('input', () => {
      store.setRecordDateTime(activeType, dateTextEl.value);
      datePickerEl.value = _toDatetimeLocalValue(dateTextEl.value);
      syncDateLabel(dateTextEl.value);
      this._markDirty(activeType);
    });
    datePickerEl.addEventListener('change', () => {
      if (!datePickerEl.value) return;
      const d = new Date(datePickerEl.value);
      if (!Number.isNaN(d.getTime())) {
        const formatted = _formatDateTimeCN(d);
        dateTextEl.value = formatted;
        store.setRecordDateTime(activeType, formatted);
        syncDateLabel(formatted);
        this._markDirty(activeType);
      }
    });
    toolbar.querySelector('[data-dt-action="now"]').addEventListener('click', () => {
      const now = new Date();
      const formatted = _formatDateTimeCN(now);
      dateTextEl.value = formatted;
      datePickerEl.value = _toDatetimeLocalValue(formatted);
      store.setRecordDateTime(activeType, formatted);
      syncDateLabel(formatted);
      this._markDirty(activeType);
    });
    toolbar.querySelector('[data-dt-action="clear"]').addEventListener('click', () => {
      dateTextEl.value = '';
      datePickerEl.value = '';
      store.setRecordDateTime(activeType, '');
      syncDateLabel('');
      this._markDirty(activeType);
    });

    container.appendChild(stickyHeader);
    this._renderRefBar();

    toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'toggleExport') {
        e.stopPropagation();
        datePopWrap.classList.remove('open');
        toolbar.querySelector('#emrSaveSplit')?.classList.remove('open');
        toolbar.querySelector('#emrExportDropdown')?.classList.toggle('open');
        return;
      }
      if (action === 'toggleSave') {
        e.stopPropagation();
        datePopWrap.classList.remove('open');
        toolbar.querySelector('#emrExportDropdown')?.classList.remove('open');
        toolbar.querySelector('#emrSaveSplit')?.classList.toggle('open');
        return;
      }
      toolbar.querySelector('#emrExportDropdown')?.classList.remove('open');
      toolbar.querySelector('#emrSaveSplit')?.classList.remove('open');
      datePopWrap.classList.remove('open');
      if (action === 'modeDoc') {
        this._viewMode = 'doc';
        this._renderActiveType();
      } else if (action === 'modeReview') {
        this._viewMode = 'review';
        this._reviewIdx = 0;
        this._renderActiveType();
      } else if (action === 'regenerate') this._regenerate();
      else if (action === 'save') this._saveRecord();
      else if (action === 'saveAs') this._saveAsNew();
      else if (action === 'history') this._showHistory();
      else if (action === 'templates') this._showTypeTemplateModal();
      else if (action === 'printPdf') window.printEmrWithHeader?.();
      else if (action === 'export') this._exportMarkdown();
    });

    // Ensure a valid selected field for the inspector
    const enabledFields = (typeConfig.fields || []).filter(f => f.enabled !== false);
    if (!this._selectedFieldKey || !enabledFields.some(f => f.key === this._selectedFieldKey)) {
      this._selectedFieldKey = enabledFields[0]?.key || '';
    }

    // Paper scroll area + centered white sheet
    const paperScroll = document.createElement('div');
    paperScroll.className = 'emr-paper-scroll';

    // Focused Review Mode
    if (this._viewMode === 'review' && enabledFields.length > 0) {
      const idx = Math.max(0, Math.min(this._reviewIdx, enabledFields.length - 1));
      this._reviewIdx = idx;
      const rf = enabledFields[idx];
      this._selectedFieldKey = rf.key;
      const rVal = data ? _normalizeValue(data[rf.key]) : '';
      const rSt = this._getFieldStatus(activeType, rf.key, rVal);
      const pct = ((idx + 1) / enabledFields.length) * 100;

      const wrap = document.createElement('div');
      wrap.className = 'v3-review-sheet';
      wrap.innerHTML = `
        <div class="v3-review-meta">
          <span>${_escapeHtml(typeConfig.label)} · 逐项审核</span>
          <span>第 ${idx + 1} / ${enabledFields.length} 项</span>
        </div>
        <div class="v3-review-bar"><div style="width:${pct}%"></div></div>
        <div class="v3-review-card">
          <div class="v3-review-head">
            <span class="v3-review-title">${_escapeHtml(rf.label)}</span>
            <span class="v3-status-pill ${rSt.cls}">${_escapeHtml(rSt.text)}</span>
          </div>
          <textarea class="v3-review-textarea" rows="8" placeholder="这一项还没有内容，可点击下方「单独生成」或直接输入…"></textarea>
          <div class="v3-review-foot">
            <button type="button" class="v3-rbtn" data-rv="prev" ${idx === 0 ? 'disabled' : ''}>上一项</button>
            <button type="button" class="v3-rbtn ghost" data-rv="gen">单独生成</button>
            <button type="button" class="v3-rbtn ghost" data-rv="skip">跳过</button>
            <button type="button" class="v3-rbtn primary" data-rv="ok">${idx + 1 >= enabledFields.length ? '确认并完成' : '确认并继续'}</button>
          </div>
        </div>
      `;
      const ta = wrap.querySelector('.v3-review-textarea');
      ta.value = rVal;
      ta.addEventListener('input', () => {
        this._markDirty(activeType);
        this._setFieldStatus(activeType, rf.key, 'me');
      });
      ta.addEventListener('blur', () => {
        const cur = store.getActiveTypeData() || {};
        if ((cur[rf.key] || '') !== ta.value) {
          store.setTypeData(activeType, { ...cur, [rf.key]: ta.value });
        }
      });
      wrap.querySelector('[data-rv="prev"]')?.addEventListener('click', () => {
        const cur = store.getActiveTypeData() || {};
        if ((cur[rf.key] || '') !== ta.value) store.setTypeData(activeType, { ...cur, [rf.key]: ta.value });
        this._reviewIdx = Math.max(0, idx - 1);
        this._renderActiveType();
      });
      wrap.querySelector('[data-rv="gen"]')?.addEventListener('click', () => {
        this._regenerateField(rf.key, rf.label);
      });
      wrap.querySelector('[data-rv="skip"]')?.addEventListener('click', () => {
        if (idx + 1 >= enabledFields.length) {
          this._viewMode = 'doc';
          this._reviewIdx = 0;
        } else {
          this._reviewIdx = idx + 1;
        }
        this._renderActiveType();
      });
      wrap.querySelector('[data-rv="ok"]')?.addEventListener('click', () => {
        const cur = store.getActiveTypeData() || {};
        const nextVal = ta.value;
        if (nextVal.trim()) this._setFieldStatus(activeType, rf.key, 'done');
        if ((cur[rf.key] || '') !== nextVal) {
          this._markDirty(activeType);
          store.setTypeData(activeType, { ...cur, [rf.key]: nextVal });
        }
        if (idx + 1 >= enabledFields.length) {
          this._viewMode = 'doc';
          this._reviewIdx = 0;
          store.toast('success', '已完成全部逐项审核');
        } else {
          this._reviewIdx = idx + 1;
        }
        this._renderActiveType();
      });

      paperScroll.appendChild(wrap);
      container.appendChild(paperScroll);
      this.renderFieldInspector();
      return;
    }

    const paperSheet = document.createElement('div');
    paperSheet.className = 'emr-paper-sheet';

    const titleRow = document.createElement('div');
    titleRow.className = 'emr-paper-title-row';
    const titleEl = document.createElement('div');
    titleEl.className = 'emr-paper-title';
    titleEl.textContent = typeConfig.label;
    titleRow.appendChild(titleEl);

    paperSheet.appendChild(titleRow);

    // Persistent generation stats card (always shown when stats exist for this type)
    const typeStats = store.getGenerationStats(activeType);
    if (typeStats) {
      const statsEl = createStatsElement(typeStats, 'record', { defaultOpen: !!this._statsOpenByType?.[activeType] });
      if (statsEl) {
        statsEl.addEventListener('toggle', () => {
          if (!this._statsOpenByType) this._statsOpenByType = {};
          this._statsOpenByType[activeType] = statsEl.open;
        });
        paperSheet.appendChild(statsEl);
      }
    }

    // Patient metadata subtitle line (v3 editorial header)
    const pt = store.state.currentPatient || {};
    const metaParts = [
      pt.name || '',
      [pt.gender, pt.age ? `${pt.age}岁` : ''].filter(Boolean).join(' · '),
      pt.bedNo ? `${pt.bedNo}床` : '',
      pt.inpatientNo ? `住院号 ${pt.inpatientNo}` : '',
      disease ? `病种：${disease}` : '',
      currentDTInit || '',
    ].filter(Boolean);
    if (metaParts.length > 0) {
      const metaEl = document.createElement('div');
      metaEl.className = 'v3-doc-meta';
      metaEl.textContent = metaParts.join(' · ');
      paperSheet.appendChild(metaEl);
    }

    // Segmented completion progress bar (已确认 / AI 草稿 / 待确认 / 未填写)
    if (enabledFields.length > 0) {
      const statuses = enabledFields.map(f => this._getFieldStatus(activeType, f.key, data ? _normalizeValue(data[f.key]) : ''));
      const nDone = statuses.filter(s => s.k === 'done').length;
      const nAi = statuses.filter(s => s.k === 'ai').length;
      const nMe = statuses.filter(s => s.k === 'me').length;
      const nEmp = statuses.filter(s => s.k === 'empty').length;
      const tot = enabledFields.length || 1;
      const progRow = document.createElement('div');
      progRow.className = 'v3-prog-row';
      progRow.innerHTML = `
        <div class="v3-prog-track">
          <span class="s-done" style="width:${nDone / tot * 100}%"></span>
          <span class="s-ai" style="width:${nAi / tot * 100}%"></span>
          <span class="s-me" style="width:${nMe / tot * 100}%"></span>
        </div>
        <span class="v3-prog-label">${nDone} 项已确认 · ${nAi} 项 AI 草稿 · ${nMe} 项待确认 · ${nEmp} 项未填写</span>
      `;
      paperSheet.appendChild(progRow);
    }

    // Render fields from registry
    const content = document.createElement('div');
    content.className = 'emr-content';

    // Show hint banner when no data
    if (!data && disease) {
      const hint = document.createElement('div');
      hint.className = 'emr-hint';
      hint.textContent = `点击上方「重新生成」生成${typeConfig.label}，或点击任意字段右侧「单独生成」`;
      content.appendChild(hint);
    }

    const fields = typeConfig.fields || [];
    const selectedSet = new Set(store.getSelectedContextFields(activeType));
    for (const field of fields) {
      if (field.enabled === false) continue;
      const value = data ? _normalizeValue(data[field.key]) : '';
      const isChecked = selectedSet.has(field.key);
      const st = this._getFieldStatus(activeType, field.key, value);
      const isSelected = this._selectedFieldKey === field.key;

      const section = document.createElement('div');
      section.className = 'emr-section'
        + (isChecked ? ' is-checked' : '')
        + (st.k === 'ai' ? ' is-ai' : '')
        + (isSelected ? ' is-selected' : '');
      section.dataset.field = field.key;
      section.addEventListener('click', () => this._selectField(field.key, true));

      const labelDiv = document.createElement('div');
      labelDiv.className = 'label';
      const labelText = document.createElement('span');
      labelText.className = 'label-text';
      labelText.textContent = field.label;
      labelDiv.appendChild(labelText);

      const stBadge = document.createElement('span');
      stBadge.className = `v3-status-pill ${st.cls}`;
      stBadge.textContent = st.text;
      labelDiv.appendChild(stBadge);

      const maxChars = FIELD_MAX_CHARS[field.key];
      let charBadgeEl = null;
      if (maxChars) {
        charBadgeEl = document.createElement('span');
        charBadgeEl.className = 'char-badge' + (value.length > maxChars ? ' over' : '');
        charBadgeEl.textContent = `${value.length}/${maxChars}`;
        labelDiv.appendChild(charBadgeEl);
      }

      const toolsDiv = document.createElement('div');
      toolsDiv.className = 'field-tools';

      const refLabel = document.createElement('label');
      refLabel.className = 'field-ref-toggle';
      refLabel.title = '勾选后，单字段生成或AI对话时会将此项内容加入提示词';
      const refCb = document.createElement('input');
      refCb.type = 'checkbox';
      refCb.className = 'field-ref-checkbox';
      refCb.dataset.field = field.key;
      refCb.checked = isChecked;
      refCb.addEventListener('click', (e) => e.stopPropagation());
      refCb.addEventListener('change', () => {
        store.toggleContextField(activeType, field.key);
      });
      refLabel.appendChild(refCb);
      refLabel.appendChild(document.createTextNode(' 参考'));
      toolsDiv.appendChild(refLabel);

      const genBtn = document.createElement('button');
      genBtn.type = 'button';
      genBtn.className = 'field-gen-btn';
      genBtn.innerHTML = `${icon('sparkles', 12)}<span>单独生成</span>`;
      genBtn.title = `仅生成「${field.label}」`;
      genBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._regenerateField(field.key, field.label);
      });
      toolsDiv.appendChild(genBtn);

      const tplBtn = document.createElement('button');
      tplBtn.type = 'button';
      tplBtn.className = 'field-gen-btn field-tpl-btn';
      tplBtn.innerHTML = `${icon('bookmark', 12)}<span>模板</span>`;
      tplBtn.title = `将「${field.label}」存为模板或套用已有模板`;
      tplBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showFieldTemplateModal(field.key, field.label);
      });
      toolsDiv.appendChild(tplBtn);

      if (st.k === 'ai' || st.k === 'me') {
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'field-gen-btn field-ok-btn';
        okBtn.textContent = '确认';
        okBtn.title = `标记「${field.label}」为已确认`;
        okBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this._setFieldStatus(activeType, field.key, 'done');
          this._renderActiveType();
          store.toast('success', `已确认「${field.label}」`);
        });
        toolsDiv.appendChild(okBtn);
      }

      const isStaffField = STAFF_FIELD_KEYS.has(field.key);
      const showStaffEditor = isStaffField && (
        this._staffEditMode.has(field.key) || (!value && !this._staffConfirmedEmpty.has(field.key))
      );

      if (isStaffField && !showStaffEditor) {
        const staffEditBtn = document.createElement('button');
        staffEditBtn.type = 'button';
        staffEditBtn.className = 'field-gen-btn field-staff-edit-btn';
        staffEditBtn.textContent = '编辑人员';
        staffEditBtn.title = '打开姓名与职称选择框';
        staffEditBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this._staffConfirmedEmpty.delete(field.key);
          this._staffEditMode.add(field.key);
          this._renderActiveType();
        });
        toolsDiv.appendChild(staffEditBtn);
      }

      toolsDiv.appendChild(_createCopyBtn(value));
      labelDiv.appendChild(toolsDiv);
      section.appendChild(labelDiv);

      if (showStaffEditor) {
        section.appendChild(this._createStaffEditor(field, value, activeType));
      } else {
        const valueDiv = document.createElement('div');
        valueDiv.className = 'value';
        valueDiv.contentEditable = 'true';
        valueDiv.dataset.placeholder = `点击直接编辑「${field.label}」，或悬停点击「单独生成」…`;
        valueDiv.textContent = value;
        if (!data) {
          valueDiv.classList.add('value-empty');
        }
        valueDiv.addEventListener('focus', () => {
          this._selectField(field.key, true);
        });
        valueDiv.addEventListener('input', () => {
          this._markDirty(activeType);
          this._setFieldStatus(activeType, field.key, 'me');
          if (charBadgeEl && maxChars) {
            const len = (valueDiv.textContent || '').length;
            charBadgeEl.textContent = `${len}/${maxChars}`;
            charBadgeEl.classList.toggle('over', len > maxChars);
          }
        });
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
      }
      content.appendChild(section);
    }

    paperSheet.appendChild(content);
    paperScroll.appendChild(paperSheet);
    container.appendChild(paperScroll);
    this.renderFieldInspector();
  }

  /** Render the right-side Field Inspector panel for the active/selected field. */
  renderFieldInspector() {
    const body = document.getElementById('fieldInspectorBody');
    if (!body) return;
    const activeType = store.state.activeType;
    const typeConfig = store.getTypeConfig(activeType);
    const fields = (typeConfig?.fields || []).filter(f => f.enabled !== false);
    if (!typeConfig || fields.length === 0) {
      body.innerHTML = '<p class="insp-empty">当前病历类型没有可检查的字段。</p>';
      return;
    }
    const selField = fields.find(f => f.key === this._selectedFieldKey) || fields[0];
    this._selectedFieldKey = selField.key;
    const data = store.getActiveTypeData() || {};
    const val = _normalizeValue(data[selField.key]);
    const st = this._getFieldStatus(activeType, selField.key, val);
    const selectedCtx = new Set(store.getSelectedContextFields(activeType));
    const otherFields = fields.filter(f => f.key !== selField.key);

    body.innerHTML = `
      <div class="insp-card-head">
        <div class="insp-eyebrow">${_escapeHtml(typeConfig.label)} · 字段检查器</div>
        <div class="insp-title-row">
          <span class="insp-title">${_escapeHtml(selField.label)}</span>
          <span class="v3-status-pill ${st.cls}">${_escapeHtml(st.text)}</span>
        </div>
      </div>

      <div class="insp-sec-label">AI 快捷操作</div>
      <div class="insp-chip-row">
        <button type="button" class="v3-ai-chip" data-insp="gen">重新生成</button>
        <button type="button" class="v3-ai-chip" data-insp="concise">更简洁</button>
        <button type="button" class="v3-ai-chip" data-insp="detail">补充细节</button>
        <button type="button" class="v3-ai-chip" data-insp="formal">规范术语</button>
      </div>
      <div class="insp-quick-row">
        <button type="button" class="insp-btn${st.k === 'done' ? '' : ' primary'}" data-insp="confirm" ${!val.trim() ? 'disabled' : ''}>${st.k === 'done' ? '已确认' : '确认此项'}</button>
        <button type="button" class="insp-btn" data-insp="tpl">单项模板</button>
      </div>

      <div class="insp-acc">
        <button type="button" class="insp-acc-head" data-insp="toggleRef">
          ${icon('chevronRight', 11, this._inspAccOpen.ref ? 'open' : '')}
          <span>本页参考资料</span>
          <span class="insp-acc-count">${otherFields.filter(f => selectedCtx.has(f.key)).length}/${otherFields.length}</span>
        </button>
        ${this._inspAccOpen.ref ? `<div class="insp-acc-body">
          ${otherFields.map(f => {
            const on = selectedCtx.has(f.key);
            return `<div class="insp-ref-row">
              <span class="insp-ref-name">${_escapeHtml(f.label)}<span class="insp-ref-sub">${on ? '已纳入 AI 上下文' : '未纳入'}</span></span>
              <button type="button" class="insp-ref-btn${on ? ' active' : ''}" data-ref-key="${_escapeHtml(f.key)}">${on ? '移除' : '纳入'}</button>
            </div>`;
          }).join('') || '<div class="insp-empty">无其他字段</div>'}
        </div>` : ''}
      </div>
    `;

    const sendChatDirective = (instruction) => {
      window.switchInspectorTab?.('chat');
      const sel = document.getElementById('chatTargetField');
      if (sel) {
        sel.value = selField.key;
        sel.dispatchEvent(new Event('change'));
      }
      const inp = document.getElementById('chatInput');
      if (inp) {
        inp.value = `请将「${selField.label}」${instruction}`;
        inp.focus();
      }
    };

    body.querySelector('[data-insp="gen"]')?.addEventListener('click', () => this._regenerateField(selField.key, selField.label));
    body.querySelector('[data-insp="concise"]')?.addEventListener('click', () => sendChatDirective('改写得更简洁凝练，保留核心医学信息。'));
    body.querySelector('[data-insp="detail"]')?.addEventListener('click', () => sendChatDirective('结合已选参考资料适当补充关键临床细节，严禁编造。'));
    body.querySelector('[data-insp="formal"]')?.addEventListener('click', () => sendChatDirective('润色为更规范、标准的临床病历术语。'));
    body.querySelector('[data-insp="confirm"]')?.addEventListener('click', () => {
      this._setFieldStatus(activeType, selField.key, 'done');
      this._renderActiveType();
      store.toast('success', `已确认「${selField.label}」`);
    });
    body.querySelector('[data-insp="tpl"]')?.addEventListener('click', () => this._showFieldTemplateModal(selField.key, selField.label));
    body.querySelector('[data-insp="toggleRef"]')?.addEventListener('click', () => {
      this._inspAccOpen.ref = !this._inspAccOpen.ref;
      this.renderFieldInspector();
    });
    body.querySelectorAll('[data-ref-key]').forEach(btn => {
      btn.addEventListener('click', () => {
        store.toggleContextField(activeType, btn.dataset.refKey);
        this.renderFieldInspector();
      });
    });
  }

  /**
   * Render structured staff editor (custom name input + title dropdown)
   * for 主持人 (single) and 参加人员 (multi-row).
   */
  _createStaffEditor(field, value, activeType) {
    const isMultiple = STAFF_MULTI_KEYS.has(field.key);
    const wrapper = document.createElement('div');
    wrapper.className = 'staff-editor';

    const listEl = document.createElement('div');
    listEl.className = 'staff-list';
    wrapper.appendChild(listEl);

    const readSerialized = () => {
      const rows = Array.from(listEl.querySelectorAll('.staff-row')).map((row) => ({
        name: row.querySelector('.staff-name-input')?.value || '',
        title: row.querySelector('.staff-title-select')?.value || '',
      }));
      return _serializeStaffList(rows);
    };

    const commit = () => {
      this._staffEditMode.add(field.key);
      const serialized = readSerialized();
      const current = store.getActiveTypeData() || {};
      if ((current[field.key] || '') !== serialized) {
        store.setTypeData(activeType, { ...current, [field.key]: serialized });
      }
    };

    const appendRow = (item = { name: '', title: '' }) => {
      const row = document.createElement('div');
      row.className = 'staff-row';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'staff-name-input';
      nameInput.placeholder = isMultiple ? '输入姓名' : '输入主持人姓名';
      nameInput.value = item.name || '';
      nameInput.addEventListener('blur', commit);
      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          nameInput.blur();
        }
      });

      const titleSelect = document.createElement('select');
      titleSelect.className = 'staff-title-select';
      const placeholderOpt = document.createElement('option');
      placeholderOpt.value = '';
      placeholderOpt.textContent = '选择职称';
      titleSelect.appendChild(placeholderOpt);
      for (const title of STAFF_TITLES) {
        const opt = document.createElement('option');
        opt.value = title;
        opt.textContent = title;
        if (item.title === title) opt.selected = true;
        titleSelect.appendChild(opt);
      }
      titleSelect.addEventListener('change', commit);

      row.appendChild(nameInput);
      row.appendChild(titleSelect);

      if (isMultiple) {
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'staff-remove-btn';
        rmBtn.textContent = '×';
        rmBtn.title = '移除';
        rmBtn.addEventListener('click', async () => {
          const n = nameInput.value.trim();
          const t = titleSelect.value;
          if (n || t) {
            const label = n && t ? `${n}（${t}）` : (n || t);
            const ok = await _confirmDelete('确认移除', `确定要移除参加人员「${_escapeHtml(label)}」吗？`);
            if (!ok) return;
          }
          row.remove();
          if (listEl.children.length === 0) {
            appendRow({ name: '', title: '' });
          }
          commit();
        });
        row.appendChild(rmBtn);
      }

      listEl.appendChild(row);
    };

    const initialRows = _parseStaffList(value, isMultiple);
    for (const item of initialRows) {
      appendRow(item);
    }

    const actionsBar = document.createElement('div');
    actionsBar.className = 'staff-actions';

    if (isMultiple) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'staff-add-btn';
      addBtn.textContent = '+ 添加人员';
      addBtn.addEventListener('click', () => {
        this._staffEditMode.add(field.key);
        appendRow({ name: '', title: '' });
        const lastInput = listEl.lastElementChild?.querySelector('.staff-name-input');
        lastInput?.focus();
      });
      actionsBar.appendChild(addBtn);

      const sortBtn = document.createElement('button');
      sortBtn.type = 'button';
      sortBtn.className = 'staff-sort-btn';
      sortBtn.textContent = '按职称排序';
      sortBtn.title = '按 主任→副主任→主治→住院→护士长→护士 自动排序';
      sortBtn.addEventListener('click', () => {
        const rows = Array.from(listEl.querySelectorAll('.staff-row')).map((row) => ({
          name: row.querySelector('.staff-name-input')?.value || '',
          title: row.querySelector('.staff-title-select')?.value || '',
        }));
        rows.sort((a, b) => (STAFF_TITLE_RANK[a.title] ?? 99) - (STAFF_TITLE_RANK[b.title] ?? 99));
        listEl.innerHTML = '';
        rows.forEach((item) => appendRow(item));
        commit();
        this._markDirty(activeType);
        store.toast('success', '已按职称由高到低排序');
      });
      actionsBar.appendChild(sortBtn);
    }

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'staff-confirm-btn';
    confirmBtn.textContent = '确认';
    confirmBtn.title = '确认后以正常病历文字显示';
    confirmBtn.addEventListener('click', () => {
      const serialized = readSerialized();
      this._staffEditMode.delete(field.key);
      if (serialized) {
        this._staffConfirmedEmpty.delete(field.key);
      } else {
        this._staffConfirmedEmpty.add(field.key);
      }
      const current = store.getActiveTypeData() || {};
      if ((current[field.key] || '') !== serialized) {
        this._markDirty(activeType);
        store.setTypeData(activeType, { ...current, [field.key]: serialized });
      } else {
        this._renderActiveType();
      }
    });
    actionsBar.appendChild(confirmBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'staff-cancel-btn';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => {
      this._staffEditMode.delete(field.key);
      if (!value) this._staffConfirmedEmpty.add(field.key);
      this._renderActiveType();
    });
    actionsBar.appendChild(cancelBtn);
    wrapper.appendChild(actionsBar);

    return wrapper;
  }

  // ──────────────────────────────────────────────
  //  Actions (use unified generateRecord)
  // ──────────────────────────────────────────────

  /** Sync record date/time inputs in place without re-rendering fields. */
  _syncDateBar() {
    if (!this._dateTextEl || !this._datePickerEl) return;
    const currentDT = store.getRecordDateTime(store.state.activeType);
    if (this._dateTextEl.value !== currentDT) {
      this._dateTextEl.value = currentDT;
    }
    if (this._dateLabelEl) {
      this._dateLabelEl.textContent = (currentDT || '').trim() || '设置时间';
    }
    const pickerVal = _toDatetimeLocalValue(currentDT);
    if (this._datePickerEl.value !== pickerVal) {
      this._datePickerEl.value = pickerVal;
    }
  }

  /** Sync reference checkbox states and the dynamic reference bar in place. */
  _syncRefCheckboxes() {
    if (!this.el) return;
    const activeType = store.state.activeType;
    const selectedSet = new Set(store.getSelectedContextFields(activeType));
    for (const cb of this.el.querySelectorAll('.field-ref-checkbox')) {
      const checked = selectedSet.has(cb.dataset.field);
      cb.checked = checked;
      cb.closest('.emr-section')?.classList.toggle('is-checked', checked);
    }
    this._renderRefBar();
  }

  /** Render the dynamic summary bar of all checked reference fields across tabs. */
  _renderRefBar() {
    const bar = this._refBarEl;
    if (!bar) return;

    const map = store.state.contextSelection || {};
    const activeType = store.state.activeType;
    const reg = store.state.recordRegistry;
    const items = [];

    if (reg && Array.isArray(reg.categories)) {
      for (const cat of reg.categories) {
        for (const t of cat.types || []) {
          const keys = Array.isArray(map[t.id]) ? map[t.id] : [];
          if (keys.length === 0) continue;
          const fieldMap = new Map((t.fields || []).map(f => [f.key, f.label]));
          const data = t.storeKey ? (store.state[t.storeKey] || {}) : {};
          for (const key of keys) {
            const label = fieldMap.get(key) || key;
            const hasVal = !!(data[key] && String(data[key]).trim());
            items.push({
              typeId: t.id,
              typeLabel: t.label || t.id,
              fieldKey: key,
              fieldLabel: label,
              isCurrent: t.id === activeType,
              hasVal,
            });
          }
        }
      }
    }

    bar.innerHTML = '';
    bar.classList.toggle('is-empty', items.length === 0);
    const title = document.createElement('span');
    title.className = 'emr-ref-title';

    const selectAllBtn = document.createElement('button');
    selectAllBtn.type = 'button';
    selectAllBtn.className = 'emr-ref-clear-all';
    selectAllBtn.textContent = '全选本页';
    selectAllBtn.addEventListener('click', () => {
      const typeConfig = store.getTypeConfig(activeType);
      const keys = (typeConfig?.fields || []).filter(f => f.enabled !== false).map(f => f.key);
      store.setSelectedContextFields(activeType, keys);
    });

    if (items.length === 0) {
      title.textContent = '已选参考：无（勾选任意字段“参考”后可跨标签注入）';
      bar.appendChild(title);
      selectAllBtn.style.marginLeft = 'auto';
      bar.appendChild(selectAllBtn);
      return;
    }

    title.textContent = `已选参考 (${items.length})：`;
    bar.appendChild(title);

    for (const item of items) {
      const chip = document.createElement('span');
      chip.className = 'emr-ref-chip' + (item.isCurrent ? ' is-current' : '') + (!item.hasVal ? ' is-empty' : '');
      chip.title = item.hasVal ? `点击定位到 ${item.typeLabel} · ${item.fieldLabel}` : `${item.typeLabel} · ${item.fieldLabel}（当前为空）`;
      chip.style.cursor = 'pointer';
      chip.appendChild(document.createTextNode(`${item.typeLabel} · ${item.fieldLabel}${item.hasVal ? '' : '(空)'}`));
      chip.addEventListener('click', () => {
        if (store.state.activeType !== item.typeId) {
          store.setActiveType(item.typeId);
        }
        requestAnimationFrame(() => {
          const targetEl = this.el.querySelector(`.emr-section[data-field="${CSS.escape(item.fieldKey)}"]`);
          if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            targetEl.classList.add('is-targeted');
            setTimeout(() => targetEl.classList.remove('is-targeted'), 1600);
          }
        });
      });

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'emr-ref-chip-rm';
      rmBtn.textContent = '×';
      rmBtn.title = '取消勾选此项';
      rmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        store.toggleContextField(item.typeId, item.fieldKey);
      });
      chip.appendChild(rmBtn);
      bar.appendChild(chip);
    }

    const actionsWrap = document.createElement('span');
    actionsWrap.className = 'emr-ref-actions';
    actionsWrap.appendChild(selectAllBtn);

    const clearAllBtn = document.createElement('button');
    clearAllBtn.type = 'button';
    clearAllBtn.className = 'emr-ref-clear-all';
    clearAllBtn.textContent = '清空全部';
    clearAllBtn.addEventListener('click', () => {
      store.setState({ contextSelection: {} });
    });
    actionsWrap.appendChild(clearAllBtn);
    bar.appendChild(actionsWrap);
  }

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
    store.setState({ loading: true, loadingLabel: '重新生成中...' });
    this._setGenerationProgress('重新生成中…');
    try {
      const activeType = store.state.activeType;
      const disease = store.state.currentDisease;
      const patientInfo = getPatientInfo();

      // Build cross-tab context strictly from user-checked reference fields,
      // plus any checked fields on the active tab itself.
      const contextData = store.buildSelectedContextData(activeType);
      const allData = store.getActiveTypeData() || {};
      const currentData = {};
      for (const k of store.getSelectedContextFields(activeType)) {
        if (allData[k]) currentData[k] = allData[k];
      }

      // 流式生成：本地小模型边生成边反馈进度，避免长时间“无反应”
      let lastUpdate = 0;
      const recordDateTime = store.getRecordDateTime(activeType);
      const result = await api.generateRecordStream(
        activeType,
        { disease, patientInfo, contextData, currentData, recordDateTime },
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
        if (result.stats) {
          store.setGenerationStats(activeType, {
            ...result.stats,
            scopeLabel: '整份生成',
          });
        }
        store.setState({
          loading: false,
          loadingLabel: '',
          error: null,
          currentRecordId: null,
        });
        this._clearGenerationProgress();
        for (const k of Object.keys(result.emr || {})) {
          if (result.emr[k] && String(result.emr[k]).trim()) {
            this._setFieldStatus(activeType, k, 'ai');
          }
        }
        store.setTypeData(activeType, result.emr);
        store.toast('success', '病历已更新');
      } else {
        this._clearGenerationProgress();
        store.setState({
          loading: false,
          loadingLabel: '',
          error: 'AI 返回空数据，请重试',
        });
        store.toast('error', '生成失败，请重试');
      }
    } catch (err) {
      this._clearGenerationProgress();
      store.setState({
        loading: false,
        loadingLabel: '',
        error: err.message,
      });
      store.toast('error', err.message);
    }
  }

  async _regenerateField(fieldKey, fieldLabel) {
    if (!store.state.currentDisease) {
      store.toast('info', '请先选择疾病');
      return;
    }
    if (store.state.loading) {
      store.toast('info', '正在生成中，请稍候');
      return;
    }

    const activeType = store.state.activeType;
    const disease = store.state.currentDisease;
    const patientInfo = getPatientInfo();
    const contextData = store.buildSelectedContextData(activeType);
    const allData = store.getActiveTypeData() || {};
    const selectedKeys = store.getSelectedContextFields(activeType);
    const currentData = {};
    for (const k of selectedKeys) {
      if (allData[k]) currentData[k] = allData[k];
    }

    store.setState({ loading: true, loadingLabel: `生成「${fieldLabel}」中...` });
    this._setGenerationProgress(`生成「${fieldLabel}」中…`);

    try {
      let lastUpdate = 0;
      const recordDateTime = store.getRecordDateTime(activeType);
      const result = await api.generateRecordStream(
        activeType,
        { disease, patientInfo, contextData, fieldKey, currentData, recordDateTime },
        ({ received }) => {
          const now = Date.now();
          if (now - lastUpdate < 400) return;
          lastUpdate = now;
          this._setGenerationProgress(`生成「${fieldLabel}」… 已输出 ${received} 字`);
          store.setState({ loadingLabel: `生成「${fieldLabel}」… 已输出 ${received} 字` });
        },
      );

      if (result.emr && Object.prototype.hasOwnProperty.call(result.emr, fieldKey)) {
        const latest = store.getActiveTypeData() || {};
        if (result.stats) {
          store.setGenerationStats(activeType, {
            ...result.stats,
            scopeLabel: `单字段·${fieldLabel}`,
          });
        }
        store.setState({
          loading: false,
          loadingLabel: '',
          error: null,
        });
        this._clearGenerationProgress();
        this._setFieldStatus(activeType, fieldKey, 'ai');
        store.setTypeData(activeType, { ...latest, [fieldKey]: result.emr[fieldKey] ?? '' });
        store.toast('success', `已生成「${fieldLabel}」`);
      } else {
        this._clearGenerationProgress();
        store.setState({
          loading: false,
          loadingLabel: '',
          error: `生成「${fieldLabel}」失败，请重试`,
        });
        store.toast('error', `生成「${fieldLabel}」失败，请重试`);
      }
    } catch (err) {
      this._clearGenerationProgress();
      store.setState({
        loading: false,
        loadingLabel: '',
        error: err.message,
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
      const recordDateTime = (this._dateTextEl ? this._dateTextEl.value : store.getRecordDateTime(activeType)).trim();
      if (recordDateTime !== store.getRecordDateTime(activeType)) {
        store.setRecordDateTime(activeType, recordDateTime);
      }

      if (!data && !recordDateTime) {
        store.toast('error', '没有可保存的病历数据');
        return;
      }

      // A6: block saving data that belongs to a different patient.
      // _patientId is stamped by store.setTypeData(); if residual data from
      // a previous patient somehow survives, this prevents wrong-patient
      // documentation (a serious medical-legal adverse event).
      if (data?._patientId && patient?.id && data._patientId !== patient.id) {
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
      if (recordDateTime) {
        record.recordDateTime = recordDateTime;
      }
      const genStats = store.getGenerationStats(activeType);
      if (genStats && typeof genStats === 'object') {
        const { typeId: _dropTypeId, ...statsToSave } = genStats;
        record.generationStats = statsToSave;
      }
      if (typeConfig?.fields) {
        for (const field of typeConfig.fields) {
          if (field.enabled === false) continue;
          record[field.key] = (data && data[field.key]) || '';
        }
      }

      const savedId = await db.saveRecord(record);
      store.setState({ currentRecordId: savedId });
      this._clearDirty(activeType);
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
    store.setState({ currentRecordId: record.id });
    store.setGenerationStats(
      record.type,
      content._generationStats && typeof content._generationStats === 'object'
        ? content._generationStats
        : null,
    );
    store.setRecordDateTime(record.type, typeof content.recordDateTime === 'string' ? content.recordDateTime : '');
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
                const displayDate = content.recordDateTime || new Date(r.createdAt).toLocaleDateString('zh-CN');
                return `
                  <div class="pm-history-card" data-id="${r.id}">
                    <div class="pm-history-header">
                      <span class="pm-history-disease">${r.disease}</span>
                      <span class="pm-history-date">${_escapeHtml(displayDate)}</span>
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

    const recordDateTime = store.getRecordDateTime(activeType);
    let md = `# ${patient.name || '未知'} - ${disease} - ${typeLabel}\n\n`;
    md += `**生成日期**：${recordDateTime || date}\n\n`;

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

  /** Show modal to save or apply whole-tab templates for the active record type. */
  async _showTypeTemplateModal() {
    const activeType = store.state.activeType;
    const typeConfig = store.getTypeConfig(activeType);
    const typeLabel = typeConfig?.label || activeType;
    const fields = (typeConfig?.fields || []).filter(f => f.enabled !== false);
    const data = store.getActiveTypeData() || {};

    const snapshot = {};
    let nonEmptyCount = 0;
    for (const f of fields) {
      const val = _normalizeValue(data[f.key]);
      if (val.trim()) nonEmptyCount++;
      snapshot[f.key] = val;
    }

    const defaultName = store.state.currentDisease
      ? `${store.state.currentDisease} - ${typeLabel}`
      : `${typeLabel}模板`;

    this._openTemplateModal({
      title: `${typeLabel} — 整份模板`,
      scope: 'type',
      typeId: activeType,
      fieldKey: '',
      defaultName,
      previewHtml: nonEmptyCount > 0
        ? `<div class="tpl-preview-hint">当前已填写 <strong>${nonEmptyCount}</strong> / ${fields.length} 个项目</div>`
        : `<div class="tpl-preview-hint is-empty">当前页面尚无内容（仍可套用已有模板）</div>`,
      canSave: nonEmptyCount > 0,
      emptySaveMsg: '当前页面内容为空，无法另存为模板',
      getSaveContent: () => snapshot,
      renderItemMeta: (tpl) => {
        const obj = tpl.content && typeof tpl.content === 'object' ? tpl.content : {};
        const filled = Object.values(obj).filter(v => String(v || '').trim()).length;
        return `包含 ${filled} 个有内容项目`;
      },
      onApply: (tpl) => {
        const obj = tpl.content && typeof tpl.content === 'object' ? tpl.content : {};
        const current = store.getActiveTypeData() || {};
        const next = { ...current };
        for (const f of fields) {
          if (Object.prototype.hasOwnProperty.call(obj, f.key)) {
            next[f.key] = _normalizeValue(obj[f.key]);
          }
        }
        store.setTypeData(activeType, next);
        store.toast('success', `已套用整份模板「${tpl.name}」`);
      },
    });
  }

  /** Show modal to save or apply single-field reusable templates. */
  async _showFieldTemplateModal(fieldKey, fieldLabel) {
    const activeType = store.state.activeType;
    const typeLabel = store.getTypeConfig(activeType)?.label || activeType;
    const current = store.getActiveTypeData() || {};
    const currentVal = _normalizeValue(current[fieldKey]).trim();

    let tplTypeId = activeType;
    let tplFieldKey = fieldKey;
    let modalTitle = `${typeLabel} · ${fieldLabel} — 单项模板`;
    if (STAFF_MODERATOR_KEYS.has(fieldKey)) {
      tplTypeId = '_shared_staff';
      tplFieldKey = 'moderator';
      modalTitle = `通用 · 主持人 — 跨标签共享模板`;
    } else if (STAFF_MULTI_KEYS.has(fieldKey)) {
      tplTypeId = '_shared_staff';
      tplFieldKey = 'participants';
      modalTitle = `通用 · 参加人员 — 跨标签共享模板`;
    }

    this._openTemplateModal({
      title: modalTitle,
      scope: 'field',
      typeId: tplTypeId,
      fieldKey: tplFieldKey,
      defaultName: `${fieldLabel}模板`,
      previewHtml: currentVal
        ? `<div class="tpl-preview-box">${_escapeHtml(currentVal)}</div>`
        : `<div class="tpl-preview-hint is-empty">当前「${_escapeHtml(fieldLabel)}」内容为空（仍可套用已有模板）</div>`,
      canSave: Boolean(currentVal),
      emptySaveMsg: `当前「${fieldLabel}」为空，无法保存为模板`,
      getSaveContent: () => _normalizeValue((store.getActiveTypeData() || {})[fieldKey]),
      renderItemMeta: (tpl) => {
        const txt = String(tpl.content || '').trim();
        return txt.length > 90 ? `${txt.slice(0, 90)}…` : txt;
      },
      onApply: (tpl) => {
        const latest = store.getActiveTypeData() || {};
        store.setTypeData(activeType, { ...latest, [fieldKey]: String(tpl.content ?? '') });
        store.toast('success', `已套用「${tpl.name}」到 ${fieldLabel}`);
      },
    });
  }

  async _openTemplateModal(opts) {
    const modalContainer = document.getElementById('modalContainer');
    const overlay = document.createElement('div');
    overlay.className = 'pm-modal-overlay';
    overlay.innerHTML = `
      <div class="pm-modal tpl-modal">
        <div class="pm-modal-header">
          <h3>${_escapeHtml(opts.title)}</h3>
          <button class="pm-modal-close" aria-label="关闭">×</button>
        </div>
        <div class="pm-modal-body">
          <div class="tpl-save-card">
            <div class="tpl-save-title">另存当前内容为模板</div>
            ${opts.previewHtml}
            <div class="tpl-save-row">
              <input type="text" id="tplNameInput" class="tpl-name-input" placeholder="输入模板名称，例如：普外科常规" value="${_escapeHtml(opts.defaultName)}" />
              <button type="button" id="tplSaveBtn" class="btn-primary">保存为模板</button>
            </div>
          </div>
          <div class="tpl-list-header-row">
            <span class="tpl-list-header">已保存模板</span>
            <input type="text" id="tplSearchInput" class="tpl-search-input" placeholder="搜索模板…" />
          </div>
          <div id="tplListContainer" class="tpl-list-container">
            <div class="tpl-empty">加载中...</div>
          </div>
        </div>
        <div class="pm-modal-footer">
          <button type="button" class="pm-btn pm-btn-cancel">关闭</button>
        </div>
      </div>
    `;

    const close = () => overlay.remove();
    overlay.querySelector('.pm-modal-close').addEventListener('click', close);
    overlay.querySelector('.pm-btn-cancel').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    modalContainer.appendChild(overlay);

    const listEl = overlay.querySelector('#tplListContainer');
    const nameInput = overlay.querySelector('#tplNameInput');
    const searchInput = overlay.querySelector('#tplSearchInput');
    const saveBtn = overlay.querySelector('#tplSaveBtn');
    let cachedItems = [];

    const renderList = () => {
      const q = (searchInput?.value || '').trim().toLowerCase();
      const filtered = q
        ? cachedItems.filter((tpl) => {
            const meta = String(opts.renderItemMeta(tpl) || '').toLowerCase();
            return String(tpl.name || '').toLowerCase().includes(q) || meta.includes(q);
          })
        : cachedItems;
      if (filtered.length === 0) {
        listEl.innerHTML = `<div class="tpl-empty">${q ? '未找到匹配的模板' : '暂无已保存的模板'}</div>`;
        return;
      }
      listEl.innerHTML = filtered.map((tpl) => `
          <div class="tpl-item" data-id="${_escapeHtml(tpl.id)}">
            <div class="tpl-item-main">
              <div class="tpl-item-name">${_escapeHtml(tpl.name)}</div>
              <div class="tpl-item-meta">${_escapeHtml(opts.renderItemMeta(tpl))}</div>
            </div>
            <div class="tpl-item-actions">
              <button type="button" class="pm-btn pm-btn-primary tpl-apply-btn">套用</button>
              <button type="button" class="pm-btn pm-btn-danger tpl-del-btn">删除</button>
            </div>
          </div>
        `).join('');

      filtered.forEach((tpl) => {
        const rowEl = listEl.querySelector(`.tpl-item[data-id="${CSS.escape(tpl.id)}"]`);
        rowEl?.querySelector('.tpl-apply-btn')?.addEventListener('click', () => {
          opts.onApply(tpl);
          close();
        });
        rowEl?.querySelector('.tpl-del-btn')?.addEventListener('click', async () => {
          const ok = await _confirmDelete(
            '确认删除模板',
            `确定要删除模板「${_escapeHtml(tpl.name)}」吗？<br/>此操作无法恢复。`,
          );
          if (!ok) return;
          try {
            await api.deleteCustomTemplate(tpl.id);
            store.toast('success', `已删除模板「${tpl.name}」`);
            await loadList();
          } catch (err) {
            store.toast('error', '删除失败: ' + err.message);
          }
        });
      });
    };

    searchInput?.addEventListener('input', renderList);

    const loadList = async () => {
      try {
        const res = await api.listCustomTemplates({
          scope: opts.scope,
          typeId: opts.typeId,
          fieldKey: opts.fieldKey,
        });
        cachedItems = res.templates || [];
        renderList();
      } catch (err) {
        listEl.innerHTML = `<div class="tpl-empty">加载失败: ${_escapeHtml(err.message)}</div>`;
      }
    };

    saveBtn.addEventListener('click', async () => {
      if (!opts.canSave) {
        store.toast('info', opts.emptySaveMsg);
        return;
      }
      const name = nameInput.value.trim();
      if (!name) {
        store.toast('info', '请输入模板名称');
        nameInput.focus();
        return;
      }
      saveBtn.disabled = true;
      try {
        await api.saveCustomTemplate({
          scope: opts.scope,
          typeId: opts.typeId,
          fieldKey: opts.fieldKey,
          name,
          content: opts.getSaveContent(),
        });
        store.toast('success', `已保存模板「${name}」`);
        await loadList();
      } catch (err) {
        store.toast('error', '保存失败: ' + err.message);
      } finally {
        saveBtn.disabled = false;
      }
    });

    await loadList();
  }
}
