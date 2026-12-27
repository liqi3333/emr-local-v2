/**
 * Central state management — lightweight observable store.
 * Usage: import { store } from './store.js'
 */
class Store {
  constructor() {
    this._listeners = new Map();
    this._state = {
      currentPatient: null,   // Patient object or null
      currentDisease: null,   // string or null
      emrData: null,          // { chief, hpi, past, exam, lab, diag, diff, plan } or null
      attendingData: null,    // { summary, diagnosis, analysis, treatment, signed } or null
      chiefData: null,        // { chiefSummary, chiefDiagnosis, chiefAnalysis, chiefTreatment, chiefSigned } or null
      dailyCourseData: null,  // { dailyRecord } or null
      preopData: null,        // { preopDiagnosis, preopIndication, preopPlan, preopPreparation, preopRisk, preopSigned } or null
      discussionData: null,   // { discussionParticipants, discussionCaseSummary, discussionDiagnosis, discussionContent, discussionConclusion, discussionSigned } or null
      surgeryData: null,      // { surgeryName, surgerySurgeon, surgeryAssistant, surgeryAnesthesia, surgeryProcess, surgeryFindings, surgerySigned } or null
      postopFirstCourseData: null, // { postopSurgeryDate, postopSurgeryName, postopSteps, postopManagement, postopPrecautions } or null
      postopDailyCourseData: null, // { postopDailyRecord } or null
      dischargeData: null,    // { dischargeAdmissionDate, dischargeDate, dischargeDiagnosis, dischargeTreatment, dischargeOutcome, dischargeAdvice, dischargeSigned } or null
      deathSummaryData: null, // { deathAdmissionDate, deathTime, deathAdmissionStatus, deathTreatmentCourse, deathCause, deathDiagnosis } or null
      deathDiscussionData: null, // { deathDiscussionModerator, deathDiscussionParticipants, deathDiscussionSummary, deathDiscussionContent, deathDiscussionConclusion } or null
      difficultDiscussionData: null, // { difficultModerator, difficultParticipants, difficultSummary, difficultContent, difficultConclusion } or null
      chatMessages: [],       // [{ role, content, timestamp }]
      loading: false,         // boolean
      loadingLabel: '',       // e.g. "生成病历中..."
      error: null,            // string or null
      patients: [],           // Patient[] (loaded from DB)
      records: [],            // EMRRecord[] (loaded from DB)
      searchQuery: '',        // disease search filter
      sidebarCollapsed: false,
      chatCollapsed: false,
      activeTab: 'firstCourse', // DEPRECATED: kept for backward compat, use activeType instead
      toastMessage: null,     // { type: 'success'|'error'|'info', text }

      // ─── Registry-driven state (Phase 4) ───
      recordRegistry: null,   // { categories: [...] } from API, null until loaded
      activeCategory: 'clinicalRecords', // current category ID
      activeType: 'firstCourse',         // current type ID within active category
      currentRecordId: null,             // ID of the record being edited (null = new)
      lastGenerationStats: null,         // { typeId, ...stats } for the last generation
      generationStatsByType: {},         // { [typeId]: stats } persistent per record type
      contextSelection: {},              // { [typeId]: string[] } checked field keys for prompt context
      recordDates: {},                   // { [typeId]: string } custom date/time per record type

      // ─── Disease catalog state ───
      diseaseCategories: null, // Array of category objects from /api/diseases, null until loaded
    };
  }

  get state() {
    return this._state;
  }

  /**
   * Partial state update — merges and notifies.
   * @param {Partial<import('./store').State>} partial
   */
  setState(partial) {
    const prevState = { ...this._state };
    const changedKeys = [];

    for (const [key, value] of Object.entries(partial)) {
      if (!Object.is(this._state[key], value)) {
        this._state[key] = value;
        changedKeys.push(key);
      }
    }

    if (changedKeys.length > 0) {
      this._notify(changedKeys, prevState);
    }
  }

  /** Reset state to defaults (except patients/records from DB and registry) */
  reset() {
    const prevState = { ...this._state };
    const keep = {
      patients: this._state.patients,
      records: this._state.records,
      recordRegistry: this._state.recordRegistry,
      diseaseCategories: this._state.diseaseCategories,
    };

    // A6 fix: dynamically clear ALL type storeKeys from registry.
    // Previously only emrData was reset, leaving attendingData/chiefData/
    // preopData/discussionData/surgeryData/dischargeData + 6 consent/nursing
    // slots residual → wrong-patient documentation risk on patient switch.
    const dataSlots = {};
    const reg = this._state.recordRegistry;
    if (reg && Array.isArray(reg.categories)) {
      for (const cat of reg.categories) {
        for (const t of cat.types) {
          if (t.storeKey) dataSlots[t.storeKey] = null;
        }
      }
    }
    // Fallback: if registry not loaded yet, clear known legacy slots
    if (Object.keys(dataSlots).length === 0) {
      [
        'emrData', 'attendingData', 'chiefData', 'dailyCourseData', 'preopData',
        'discussionData', 'surgeryData', 'postopFirstCourseData', 'postopDailyCourseData', 'dischargeData', 'difficultDiscussionData', 'deathSummaryData', 'deathDiscussionData',
        'surgeryConsentData', 'bloodTransfusionConsentData', 'anesthesiaConsentData',
        'nursingAssessmentData', 'nursingPlanData', 'nursingRecordSheetData',
      ].forEach(k => { dataSlots[k] = null; });
    }

    this._state = {
      currentPatient: null,
      currentDisease: null,
      ...dataSlots,
      chatMessages: [],
      loading: false,
      loadingLabel: '',
      error: null,
      searchQuery: '',
      sidebarCollapsed: false,
      chatCollapsed: false,
      toastMessage: null,
      activeCategory: 'clinicalRecords',
      activeType: 'firstCourse',
      currentRecordId: null,
      lastGenerationStats: null,
      generationStatsByType: {},
      contextSelection: {},
      recordDates: {},
      ...keep,
    };
    this._notify(Object.keys(this._state), prevState);
  }

  /**
   * Clear ALL type data slots (emrData, attendingData, ...) while keeping
   * currentPatient, registry, patients list, etc.
   * Used when switching patients to prevent wrong-patient residual data (A6).
   */
  clearAllTypeData() {
    const prevState = { ...this._state };
    const slots = {};
    const reg = this._state.recordRegistry;
    if (reg && Array.isArray(reg.categories)) {
      for (const cat of reg.categories) {
        for (const t of cat.types) {
          if (t.storeKey) slots[t.storeKey] = null;
        }
      }
    }
    if (Object.keys(slots).length === 0) {
      [
        'emrData', 'attendingData', 'chiefData', 'dailyCourseData', 'preopData',
        'discussionData', 'surgeryData', 'postopFirstCourseData', 'postopDailyCourseData', 'dischargeData', 'difficultDiscussionData', 'deathSummaryData', 'deathDiscussionData',
        'surgeryConsentData', 'bloodTransfusionConsentData', 'anesthesiaConsentData',
        'nursingAssessmentData', 'nursingPlanData', 'nursingRecordSheetData',
      ].forEach(k => { slots[k] = null; });
    }
    this._state = { ...this._state, ...slots, currentRecordId: null, lastGenerationStats: null, generationStatsByType: {}, contextSelection: {}, recordDates: {} };
    this._notify([...Object.keys(slots), 'currentRecordId', 'lastGenerationStats', 'generationStatsByType', 'contextSelection', 'recordDates'], prevState);
  }

  /**
   * Subscribe to state changes.
   * @param {string} key   - State key to watch, or '*' for all
   * @param {Function} fn  - Callback(newValue, oldValue)
   * @returns {Function} unsubscribe
   */
  subscribe(key, fn) {
    if (!this._listeners.has(key)) {
      this._listeners.set(key, new Set());
    }
    this._listeners.get(key).add(fn);
    return () => this._listeners.get(key)?.delete(fn);
  }

  /** Show a toast notification (auto-dismiss after 3s) */
  toast(type, text) {
    this.setState({ toastMessage: { type, text } });
    setTimeout(() => {
      if (this._state.toastMessage?.text === text) {
        this.setState({ toastMessage: null });
      }
    }, 3000);
  }

  // ─── Registry-driven helpers ───

  /** Get the type config object for a typeId from the registry */
  getTypeConfig(typeId) {
    const reg = this._state.recordRegistry;
    if (!reg) return null;
    for (const cat of reg.categories) {
      const found = cat.types.find(t => t.id === typeId);
      if (found) return found;
    }
    return null;
  }

  /** Get the category config object for a categoryId from the registry */
  getCategoryConfig(categoryId) {
    const reg = this._state.recordRegistry;
    if (!reg) return null;
    return reg.categories.find(c => c.id === categoryId) || null;
  }

  /** Get data for the currently active type (reads from the appropriate store key) */
  getActiveTypeData() {
    const typeConfig = this.getTypeConfig(this._state.activeType);
    if (!typeConfig) return null;
    return this._state[typeConfig.storeKey] || null;
  }

  /**
   * Collect data for a type's contextDependencies (and optionally the type
   * itself), keyed by storeKey. Used by generation and AI chat so dependent
   * records (e.g. firstCourse for attendingRound) are always included.
   */
  buildContextData(typeId = this._state.activeType, { includeCurrent = false } = {}) {
    const typeConfig = this.getTypeConfig(typeId);
    const context = {};
    if (!typeConfig) return context;

    const add = (id) => {
      const cfg = this.getTypeConfig(id);
      if (!cfg || !cfg.storeKey) return;
      const data = this._sanitizeContextData(this._state[cfg.storeKey]);
      if (data) context[cfg.storeKey] = data;
    };

    const deps = Array.isArray(typeConfig.contextDependencies)
      ? typeConfig.contextDependencies
      : [];
    for (const depId of deps) add(depId);
    if (includeCurrent) add(typeConfig.id);

    return context;
  }

  /** Strip client-only markers (e.g. _patientId) from context data. */
  _sanitizeContextData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const clean = {};
    for (const [key, value] of Object.entries(data)) {
      if (key.startsWith('_')) continue;
      if (value === undefined || value === null || value === '') continue;
      clean[key] = value;
    }
    return Object.keys(clean).length > 0 ? clean : null;
  }

  /** Set data for a given typeId (writes to the appropriate store key) */
  setTypeData(typeId, data) {
    const typeConfig = this.getTypeConfig(typeId);
    if (typeConfig) {
      const storeKey = typeConfig.storeKey;
      // A6: stamp current patient id on data for cross-patient save guard.
      // _patientId is a client-only marker; it is never sent to the backend
      // (EmrPreview._saveRecord builds the record by iterating registry
      // fields only, so this key stays in memory).
      if (data && typeof data === 'object' && this._state.currentPatient?.id) {
        data = { ...data, _patientId: this._state.currentPatient.id };
      }
      this.setState({ [typeConfig.storeKey]: data });
    }
  }

  /** Get checked reference field keys for a record type. */
  getSelectedContextFields(typeId = this._state.activeType) {
    const map = this._state.contextSelection || {};
    return Array.isArray(map[typeId]) ? map[typeId] : [];
  }

  /** Toggle a field key in the type's reference context selection. */
  toggleContextField(typeId, fieldKey) {
    const map = this._state.contextSelection || {};
    const prev = Array.isArray(map[typeId]) ? map[typeId] : [];
    const next = prev.includes(fieldKey)
      ? prev.filter(k => k !== fieldKey)
      : [...prev, fieldKey];
    this.setState({ contextSelection: { ...map, [typeId]: next } });
  }

  /** Replace the checked reference field keys for a record type. */
  setSelectedContextFields(typeId, keys) {
    const map = this._state.contextSelection || {};
    this.setState({ contextSelection: { ...map, [typeId]: [...keys] } });
  }

  /**
   * Collect ONLY user-checked non-empty fields across all other record types,
   * keyed by each type's storeKey. Replaces fixed contextDependencies chains.
   */
  buildSelectedContextData(excludeTypeId = this._state.activeType) {
    const context = {};
    const reg = this._state.recordRegistry;
    if (!reg || !Array.isArray(reg.categories)) return context;

    for (const cat of reg.categories) {
      for (const t of cat.types || []) {
        if (!t.storeKey || t.id === excludeTypeId) continue;
        const selectedKeys = this.getSelectedContextFields(t.id);
        if (selectedKeys.length === 0) continue;
        const raw = this._state[t.storeKey];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const picked = {};
        for (const key of selectedKeys) {
          if (key.startsWith('_')) continue;
          const val = raw[key];
          if (val !== undefined && val !== null && val !== '') {
            picked[key] = val;
          }
        }
        if (Object.keys(picked).length > 0) {
          context[t.storeKey] = picked;
        }
      }
    }
    return context;
  }

  /** Count checked fields in other tabs (excluding excludeTypeId). */
  getCrossTabSelectedCount(excludeTypeId = this._state.activeType) {
    const map = this._state.contextSelection || {};
    let total = 0;
    for (const [tid, keys] of Object.entries(map)) {
      if (tid === excludeTypeId || !Array.isArray(keys)) continue;
      total += keys.length;
    }
    return total;
  }

  /** Get persisted generation stats for a record type. */
  getGenerationStats(typeId = this._state.activeType) {
    const map = this._state.generationStatsByType || {};
    if (map[typeId]) return map[typeId];
    const last = this._state.lastGenerationStats;
    return last && last.typeId === typeId ? last : null;
  }

  /** Persist generation stats for a record type (kept across tab switches/edits). */
  setGenerationStats(typeId, stats) {
    const map = { ...(this._state.generationStatsByType || {}) };
    if (stats && typeof stats === 'object') {
      const normalized = { ...stats, typeId };
      map[typeId] = normalized;
      this.setState({ generationStatsByType: map, lastGenerationStats: normalized });
    } else {
      delete map[typeId];
      const nextLast = this._state.lastGenerationStats?.typeId === typeId ? null : this._state.lastGenerationStats;
      this.setState({ generationStatsByType: map, lastGenerationStats: nextLast });
    }
  }

  /** Get custom record date/time string for a record type. */
  getRecordDateTime(typeId = this._state.activeType) {
    const map = this._state.recordDates || {};
    return map[typeId] || '';
  }

  /** Set custom record date/time string for a record type. */
  setRecordDateTime(typeId, value) {
    const map = this._state.recordDates || {};
    this.setState({ recordDates: { ...map, [typeId]: value || '' } });
  }

  /**
   * Set active type and sync backward-compat activeTab.
   * Call this when user clicks a type tab.
   */
  setActiveType(typeId) {
    const typeConfig = this.getTypeConfig(typeId);
    const categoryId = typeConfig
      ? this._findCategoryForType(typeId)
      : this._state.activeCategory;
    const patch = {
      activeType: typeId,
      activeCategory: categoryId || this._state.activeCategory,
      activeTab: typeId, // backward compat for old EmrPreview.js
    };
    // Switching types must not keep a record id from another type — otherwise
    // saving the new type would overwrite the record that was just loaded.
    if (typeId !== this._state.activeType) {
      patch.currentRecordId = null;
    }
    this.setState(patch);
  }

  /** Find which category contains the given typeId */
  _findCategoryForType(typeId) {
    const reg = this._state.recordRegistry;
    if (!reg) return null;
    for (const cat of reg.categories) {
      if (cat.types.some(t => t.id === typeId)) return cat.id;
    }
    return null;
  }

  _notify(changedKeys, prevState) {
    const allListeners = this._listeners.get('*');
    if (allListeners) {
      [...allListeners].forEach((fn) => fn(this._state, prevState));
    }

    for (const key of changedKeys) {
      const fns = this._listeners.get(key);
      if (fns && fns.size > 0) {
        [...fns].forEach((fn) => fn(this._state[key], prevState[key]));
      }
    }
  }
}

export const store = new Store();
