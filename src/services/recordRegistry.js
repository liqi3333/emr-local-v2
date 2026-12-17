/**
 * Record Registry Service Layer
 * Manages the record type registry in SQLite settings table.
 * Provides load/save/lookup/validation/migration functions.
 */

const db = require('./database');
const { DEFAULT_REGISTRY } = require('../data/recordRegistry');

const REGISTRY_KEY = 'record_registry';

// A2: in-memory cache to avoid repeated DB + JSON.parse on every request
let _cache = null;

function getDefaultRegistry() {
  return JSON.parse(JSON.stringify(DEFAULT_REGISTRY));
}

function getRegistry() {
  if (_cache) return _cache;
  const raw = db.getSetting(REGISTRY_KEY);
  if (!raw) return null;
  try {
    _cache = JSON.parse(raw);
    return _cache;
  } catch (err) {
    // S4-1: corrupted registry JSON — log the first 200 chars so the
    // operator can diagnose (power loss during write, manual edit, etc.)
    console.error('[recordRegistry] Corrupted registry JSON, data:', JSON.stringify(raw.slice(0, 200)));
    console.error('[recordRegistry] Parse error:', err.message);
    _cache = null;
    return null;
  }
}

function saveRegistry(registry) {
  _cache = null; // invalidate cache
  db.setSetting(REGISTRY_KEY, JSON.stringify(registry));
}

function ensureDefaultRegistry() {
  const existing = getRegistry();
  if (!existing) {
    // S4-1: preserve corrupted data before restoring defaults
    const raw = db.getSetting(REGISTRY_KEY);
    if (raw) {
      console.warn('[recordRegistry] Registry is corrupted — backing up before restoring defaults');
      db.setSetting(REGISTRY_KEY + '_corrupted_' + Date.now(), raw);
      console.warn('[recordRegistry] Corrupted data saved to key: record_registry_corrupted_' + Date.now());
    }
    saveRegistry(getDefaultRegistry());
  }
}

function findCategory(categoryId) {
  const registry = getRegistry() || getDefaultRegistry();
  return registry.categories.find(c => c.id === categoryId) || null;
}

function findType(typeId) {
  const registry = getRegistry() || getDefaultRegistry();
  for (const cat of registry.categories) {
    const found = cat.types.find(t => t.id === typeId);
    if (found) return { category: cat, type: found };
  }
  return null;
}

function findTypeByTemplateKey(templateKey) {
  const registry = getRegistry() || getDefaultRegistry();
  for (const cat of registry.categories) {
    const found = cat.types.find(t => t.templateKey === templateKey);
    if (found) return { category: cat, type: found };
  }
  return null;
}

function validateRegistry(registry) {
  if (!registry || !Array.isArray(registry.categories)) {
    return { valid: false, error: 'registry.categories must be an array' };
  }
  const typeIds = new Set();
  const storeKeys = new Set();
  const templateKeys = new Set();

  for (const cat of registry.categories) {
    if (!cat.id || !cat.label) {
      return { valid: false, error: `Category missing id or label` };
    }
    if (!Array.isArray(cat.types)) {
      return { valid: false, error: `Category ${cat.id} types must be an array` };
    }
    for (const type of cat.types) {
      if (!type.id || !type.label || !type.storeKey || !type.templateKey) {
        return { valid: false, error: `Type in ${cat.id} missing required fields` };
      }
      if (typeIds.has(type.id)) {
        return { valid: false, error: `Duplicate type id: ${type.id}` };
      }
      if (storeKeys.has(type.storeKey)) {
        return { valid: false, error: `Duplicate storeKey: ${type.storeKey}` };
      }
      if (templateKeys.has(type.templateKey)) {
        return { valid: false, error: `Duplicate templateKey: ${type.templateKey}` };
      }
      typeIds.add(type.id);
      storeKeys.add(type.storeKey);
      templateKeys.add(type.templateKey);

      if (!Array.isArray(type.fields)) {
        return { valid: false, error: `Type ${type.id} fields must be an array` };
      }
      for (const field of type.fields) {
        if (!field.key || !field.label) {
          return { valid: false, error: `Field in ${type.id} missing key or label` };
        }
      }
    }
  }
  return { valid: true };
}

function migrateLegacyTypes() {
  try {
    db._db.exec("UPDATE records SET category = 'clinicalRecords' WHERE category IS NULL OR category = ''");
  } catch (e) {
    // category column may not exist yet — will be handled in database.js migration
  }
}

// ──────────────────────────────────────────────
//  One-time migration: strict linear dependency chain
//  attending → chief → discussion → preop → surgery
//  Each step only receives the immediately preceding record instead of all
//  earlier records being injected again. 术前讨论 also moves before 术前小结
//  in the type list so the tab order matches the chain.
// ──────────────────────────────────────────────

const DEPENDENCY_CHAIN_MIGRATION_KEY = 'migration_dependency_chain_v3';
const DEPENDENCY_CHAIN = {
  chiefRound: ['attendingRound'],
  discussion: ['chiefRound'],
  preop: ['discussion'],
  surgery: ['discussion'],
};
const CHIEF_SUMMARY_OLD = '综合首次病程录和主治查房内容';
const CHIEF_SUMMARY_NEW = '基于主治查房内容';

function migrateDependencyChain() {
  // Run only once so later edits made in the RecordTypeManager are preserved.
  if (db.getSetting(DEPENDENCY_CHAIN_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  let changed = false;
  for (const cat of registry.categories || []) {
    if (!Array.isArray(cat.types)) continue;

    for (const type of cat.types) {
      const nextDeps = DEPENDENCY_CHAIN[type.id];
      if (nextDeps) {
        if (JSON.stringify(type.contextDependencies || []) !== JSON.stringify(nextDeps)) {
          type.contextDependencies = nextDeps;
          changed = true;
        }
      }
      if (type.id === 'discussion' && type.sortOrder !== 3) {
        type.sortOrder = 3;
        changed = true;
      }
      if (type.id === 'preop' && type.sortOrder !== 4) {
        type.sortOrder = 4;
        changed = true;
      }
      if (type.id === 'chiefRound') {
        const summaryField = (type.fields || []).find(f => f.key === 'chiefSummary');
        if (summaryField
            && typeof summaryField.description === 'string'
            && summaryField.description.includes(CHIEF_SUMMARY_OLD)) {
          summaryField.description = summaryField.description.replace(CHIEF_SUMMARY_OLD, CHIEF_SUMMARY_NEW);
          changed = true;
        }
      }
    }

    // Keep the tab order consistent with the dependency chain:
    // 术前讨论 must render before 术前小结.
    const discussionIdx = cat.types.findIndex(t => t.id === 'discussion');
    const preopIdx = cat.types.findIndex(t => t.id === 'preop');
    if (discussionIdx !== -1 && preopIdx !== -1 && discussionIdx > preopIdx) {
      const [discussion] = cat.types.splice(discussionIdx, 1);
      const insertAt = cat.types.findIndex(t => t.id === 'preop');
      cat.types.splice(insertAt, 0, discussion);
      changed = true;
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(DEPENDENCY_CHAIN_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 日常病程录 (dailyCourse) after 主任查房 (chiefRound)
// ──────────────────────────────────────────────

const DAILY_COURSE_MIGRATION_KEY = 'migration_daily_course_v4';

function migrateDailyCourseType() {
  if (db.getSetting(DAILY_COURSE_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultDaily = defaultClinical?.types?.find(t => t.id === 'dailyCourse');
  if (!defaultDaily) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  if (clinical && Array.isArray(clinical.types)) {
    const existing = clinical.types.find(t => t.id === 'dailyCourse');
    if (!existing) {
      const chiefIdx = clinical.types.findIndex(t => t.id === 'chiefRound');
      const insertIdx = chiefIdx !== -1 ? chiefIdx + 1 : clinical.types.length;
      clinical.types.splice(insertIdx, 0, JSON.parse(JSON.stringify(defaultDaily)));
      clinical.types.forEach((t, idx) => { t.sortOrder = idx; });
      changed = true;
    } else {
      existing.fields = JSON.parse(JSON.stringify(defaultDaily.fields));
      changed = true;
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(DAILY_COURSE_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 术后首次病程录 (postopFirstCourse) after 手术记录 (surgery)
// ──────────────────────────────────────────────

const POSTOP_FIRST_COURSE_MIGRATION_KEY = 'migration_postop_first_course_v3';

function migratePostopFirstCourseType() {
  if (db.getSetting(POSTOP_FIRST_COURSE_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultPostop = defaultClinical?.types?.find(t => t.id === 'postopFirstCourse');
  if (!defaultPostop) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  if (clinical && Array.isArray(clinical.types)) {
    const existing = clinical.types.find(t => t.id === 'postopFirstCourse');
    if (!existing) {
      const surgeryIdx = clinical.types.findIndex(t => t.id === 'surgery');
      const insertIdx = surgeryIdx !== -1 ? surgeryIdx + 1 : clinical.types.length;
      clinical.types.splice(insertIdx, 0, JSON.parse(JSON.stringify(defaultPostop)));
      clinical.types.forEach((t, idx) => { t.sortOrder = idx; });
      changed = true;
    } else {
      existing.contextDependencies = [...defaultPostop.contextDependencies];
      existing.fields = JSON.parse(JSON.stringify(defaultPostop.fields));
      changed = true;
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(POSTOP_FIRST_COURSE_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 手术日期 (surgeryDate) to 手术记录 (surgery)
// ──────────────────────────────────────────────

const SURGERY_DATE_MIGRATION_KEY = 'migration_surgery_date_v1';

function migrateSurgeryDateField() {
  if (db.getSetting(SURGERY_DATE_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultSurgery = defaultClinical?.types?.find(t => t.id === 'surgery');
  const defaultDateField = defaultSurgery?.fields?.find(f => f.key === 'surgeryDate');
  if (!defaultDateField) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  const surgery = clinical?.types?.find(t => t.id === 'surgery');
  if (surgery && Array.isArray(surgery.fields) && !surgery.fields.some(f => f.key === 'surgeryDate')) {
    surgery.fields.unshift(JSON.parse(JSON.stringify(defaultDateField)));
    changed = true;
  }

  if (changed) saveRegistry(registry);
  db.setSetting(SURGERY_DATE_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 术后日常病程录 (postopDailyCourse) after 术后首次病程录 (postopFirstCourse)
// ──────────────────────────────────────────────

const POSTOP_DAILY_COURSE_MIGRATION_KEY = 'migration_postop_daily_course_v1';

function migratePostopDailyCourseType() {
  if (db.getSetting(POSTOP_DAILY_COURSE_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultPostopDaily = defaultClinical?.types?.find(t => t.id === 'postopDailyCourse');
  if (!defaultPostopDaily) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  if (clinical && Array.isArray(clinical.types)) {
    if (!clinical.types.some(t => t.id === 'postopDailyCourse')) {
      const postopFirstIdx = clinical.types.findIndex(t => t.id === 'postopFirstCourse');
      const insertIdx = postopFirstIdx !== -1 ? postopFirstIdx + 1 : clinical.types.length;
      clinical.types.splice(insertIdx, 0, JSON.parse(JSON.stringify(defaultPostopDaily)));
      clinical.types.forEach((t, idx) => { t.sortOrder = idx; });
      changed = true;
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(POSTOP_DAILY_COURSE_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: remove all signature fields from every record type
// ──────────────────────────────────────────────

const REMOVE_SIGNATURES_MIGRATION_KEY = 'migration_remove_signatures_v1';

function migrateRemoveSignatures() {
  if (db.getSetting(REMOVE_SIGNATURES_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  let changed = false;
  for (const cat of registry.categories || []) {
    for (const type of cat.types || []) {
      if (!Array.isArray(type.fields)) continue;
      const filtered = type.fields.filter(f => !/(signed|signature)$/i.test(f.key));
      if (filtered.length !== type.fields.length) {
        type.fields = filtered;
        changed = true;
      }
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(REMOVE_SIGNATURES_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 注意事项 to attendingRound & chiefRound
// ──────────────────────────────────────────────

const ROUND_PRECAUTIONS_MIGRATION_KEY = 'migration_round_precautions_v1';

function migrateRoundPrecautionsFields() {
  if (db.getSetting(ROUND_PRECAUTIONS_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const targets = [
    { typeId: 'attendingRound', fieldKey: 'attendingPrecautions' },
    { typeId: 'chiefRound', fieldKey: 'chiefPrecautions' },
  ];

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  if (clinical && Array.isArray(clinical.types)) {
    for (const { typeId, fieldKey } of targets) {
      const defField = defaultClinical?.types?.find(t => t.id === typeId)?.fields?.find(f => f.key === fieldKey);
      const dbType = clinical.types.find(t => t.id === typeId);
      if (defField && dbType && Array.isArray(dbType.fields) && !dbType.fields.some(f => f.key === fieldKey)) {
        dbType.fields.push(JSON.parse(JSON.stringify(defField)));
        changed = true;
      }
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(ROUND_PRECAUTIONS_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 主持人 (discussionModerator) & update 术前讨论 fields
// ──────────────────────────────────────────────

const DISCUSSION_MODERATOR_MIGRATION_KEY = 'migration_discussion_moderator_v1';

function migrateDiscussionModeratorField() {
  if (db.getSetting(DISCUSSION_MODERATOR_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultDiscussion = defaultClinical?.types?.find(t => t.id === 'discussion');
  if (!defaultDiscussion) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  const dbDiscussion = clinical?.types?.find(t => t.id === 'discussion');
  if (dbDiscussion && Array.isArray(dbDiscussion.fields)) {
    const defFieldMap = new Map(defaultDiscussion.fields.map(f => [f.key, f]));
    const modField = defFieldMap.get('discussionModerator');
    if (modField && !dbDiscussion.fields.some(f => f.key === 'discussionModerator')) {
      dbDiscussion.fields.unshift(JSON.parse(JSON.stringify(modField)));
      changed = true;
    }
    for (const field of dbDiscussion.fields) {
      if (['discussionParticipants', 'discussionContent', 'discussionConclusion'].includes(field.key)) {
        const def = defFieldMap.get(field.key);
        if (def && field.description !== def.description) {
          field.description = def.description;
          changed = true;
        }
      }
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(DISCUSSION_MODERATOR_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 死亡小结 (deathSummary) after 出院小结 (discharge)
// ──────────────────────────────────────────────

const DEATH_SUMMARY_MIGRATION_KEY = 'migration_death_summary_v1';

function migrateDeathSummaryType() {
  if (db.getSetting(DEATH_SUMMARY_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultDeath = defaultClinical?.types?.find(t => t.id === 'deathSummary');
  if (!defaultDeath) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  if (clinical && Array.isArray(clinical.types)) {
    if (!clinical.types.some(t => t.id === 'deathSummary')) {
      const dischargeIdx = clinical.types.findIndex(t => t.id === 'discharge');
      const insertIdx = dischargeIdx !== -1 ? dischargeIdx + 1 : clinical.types.length;
      clinical.types.splice(insertIdx, 0, JSON.parse(JSON.stringify(defaultDeath)));
      clinical.types.forEach((t, idx) => { t.sortOrder = idx; });
      changed = true;
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(DEATH_SUMMARY_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 死亡讨论 (deathDiscussion) after 死亡小结 (deathSummary)
// ──────────────────────────────────────────────

const DEATH_DISCUSSION_MIGRATION_KEY = 'migration_death_discussion_v1';

function migrateDeathDiscussionType() {
  if (db.getSetting(DEATH_DISCUSSION_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultDeathDisc = defaultClinical?.types?.find(t => t.id === 'deathDiscussion');
  if (!defaultDeathDisc) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  if (clinical && Array.isArray(clinical.types)) {
    if (!clinical.types.some(t => t.id === 'deathDiscussion')) {
      const deathIdx = clinical.types.findIndex(t => t.id === 'deathSummary');
      const insertIdx = deathIdx !== -1 ? deathIdx + 1 : clinical.types.length;
      clinical.types.splice(insertIdx, 0, JSON.parse(JSON.stringify(defaultDeathDisc)));
      clinical.types.forEach((t, idx) => { t.sortOrder = idx; });
      changed = true;
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(DEATH_DISCUSSION_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: add 疑难病历讨论 (difficultDiscussion) after 出院小结 (discharge)
// ──────────────────────────────────────────────

const DIFFICULT_DISCUSSION_MIGRATION_KEY = 'migration_difficult_discussion_v1';

function migrateDifficultDiscussionType() {
  if (db.getSetting(DIFFICULT_DISCUSSION_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultDifficult = defaultClinical?.types?.find(t => t.id === 'difficultDiscussion');
  if (!defaultDifficult) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  if (clinical && Array.isArray(clinical.types)) {
    if (!clinical.types.some(t => t.id === 'difficultDiscussion')) {
      const dischargeIdx = clinical.types.findIndex(t => t.id === 'discharge');
      const insertIdx = dischargeIdx !== -1 ? dischargeIdx + 1 : clinical.types.length;
      clinical.types.splice(insertIdx, 0, JSON.parse(JSON.stringify(defaultDifficult)));
      clinical.types.forEach((t, idx) => { t.sortOrder = idx; });
      changed = true;
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(DIFFICULT_DISCUSSION_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: clear fixed contextDependencies (replaced by user-checked cross-tab context)
// ──────────────────────────────────────────────

const CLEAR_CONTEXT_DEPS_MIGRATION_KEY = 'migration_clear_context_deps_v1';

function migrateClearContextDependencies() {
  if (db.getSetting(CLEAR_CONTEXT_DEPS_MIGRATION_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  let changed = false;
  for (const cat of registry.categories || []) {
    for (const type of cat.types || []) {
      if (Array.isArray(type.contextDependencies) && type.contextDependencies.length > 0) {
        type.contextDependencies = [];
        changed = true;
      }
    }
  }

  if (changed) saveRegistry(registry);
  db.setSetting(CLEAR_CONTEXT_DEPS_MIGRATION_KEY, 'done');
  return changed;
}

// ──────────────────────────────────────────────
//  One-time migration: update 术前讨论 fields (术前诊断 + 6 new fields)
// ──────────────────────────────────────────────

const DISCUSSION_FIELDS_V2_KEY = 'migration_discussion_fields_v2';

function migrateDiscussionFieldsV2() {
  if (db.getSetting(DISCUSSION_FIELDS_V2_KEY) === 'done') return false;

  const registry = getRegistry();
  if (!registry) return false;

  const defaultClinical = DEFAULT_REGISTRY.categories?.find(c => c.id === 'clinicalRecords');
  const defaultDiscussion = defaultClinical?.types?.find(t => t.id === 'discussion');
  if (!defaultDiscussion) return false;

  let changed = false;
  const clinical = (registry.categories || []).find(c => c.id === 'clinicalRecords');
  const dbDiscussion = clinical?.types?.find(t => t.id === 'discussion');
  if (dbDiscussion) {
    const existingEnabled = new Map(
      (dbDiscussion.fields || []).map(f => [f.key, f.enabled !== false])
    );
    const defaultKeys = new Set(defaultDiscussion.fields.map(f => f.key));
    const customExtras = (dbDiscussion.fields || []).filter(f => !defaultKeys.has(f.key));

    dbDiscussion.fields = [
      ...defaultDiscussion.fields.map(f => ({
        ...JSON.parse(JSON.stringify(f)),
        enabled: existingEnabled.has(f.key) ? existingEnabled.get(f.key) : (f.enabled !== false),
      })),
      ...customExtras,
    ];
    changed = true;
  }

  if (changed) saveRegistry(registry);
  db.setSetting(DISCUSSION_FIELDS_V2_KEY, 'done');
  return changed;
}

module.exports = {
  getDefaultRegistry,
  getRegistry,
  saveRegistry,
  ensureDefaultRegistry,
  findCategory,
  findType,
  findTypeByTemplateKey,
  validateRegistry,
  migrateLegacyTypes,
  migrateDependencyChain,
  migrateDailyCourseType,
  migratePostopFirstCourseType,
  migrateSurgeryDateField,
  migratePostopDailyCourseType,
  migrateRemoveSignatures,
  migrateRoundPrecautionsFields,
  migrateDiscussionModeratorField,
  migrateDeathSummaryType,
  migrateDeathDiscussionType,
  migrateDifficultDiscussionType,
  migrateClearContextDependencies,
  migrateDiscussionFieldsV2,
};
