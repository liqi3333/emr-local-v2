/**
 * Record data column definitions — single source of truth.
 *
 * Shared by src/services/database.js (for SQL generation) and
 * scripts/verify-integrity.js (for schema verification) so both stay
 * in sync without one requiring the other's side effects.
 */
const RECORD_DATA_COLUMNS = [
  'chief', 'hpi', 'past', 'exam', 'lab', 'diag', 'workup', 'diff', 'plan',
  'summary', 'supplementHistory', 'diagnosis', 'analysis', 'treatment', 'attendingPrecautions', 'signed',
  'chiefSummary', 'chiefDiagnosis', 'chiefAnalysis', 'chiefTreatment', 'chiefPrecautions', 'chiefSigned',
  'dailyRecord',
  'preopDiagnosis', 'preopIndication', 'preopPlan', 'preopPreparation', 'preopRisk', 'preopSigned',
  'discussionModerator', 'discussionParticipants', 'discussionCaseSummary', 'discussionDiagnosis', 'discussionIndication', 'discussionSurgeryDate', 'discussionSurgeryName', 'discussionAnesthesia', 'discussionPreparation', 'discussionAccidents', 'discussionContent', 'discussionConclusion', 'discussionSigned',
  'surgeryDate', 'surgeryName', 'surgerySurgeon', 'surgeryAssistant', 'surgeryAnesthesia', 'surgeryProcess', 'surgeryFindings', 'surgerySigned',
  'postopSurgeryDate', 'postopSurgeryName', 'postopSteps', 'postopManagement', 'postopPrecautions',
  'postopDailyRecord',
  'dischargeAdmissionDate', 'dischargeDate', 'dischargeDiagnosis', 'dischargeTreatment', 'dischargeOutcome', 'dischargeAdvice', 'dischargeSigned',
  'difficultModerator', 'difficultParticipants', 'difficultSummary', 'difficultContent', 'difficultConclusion',
  'deathAdmissionDate', 'deathTime', 'deathAdmissionStatus', 'deathTreatmentCourse', 'deathCause', 'deathDiagnosis',
  'deathDiscussionModerator', 'deathDiscussionParticipants', 'deathDiscussionSummary', 'deathDiscussionContent', 'deathDiscussionConclusion',
  // Consent forms
  'surgeryIndication', 'surgeryRisks', 'alternatives', 'patientSignature', 'consentDate',
  'bloodType', 'transfusionReason', 'bloodProducts', 'transfusionRisks',
  'anesthesiaType', 'anesthesiaRisks', 'patientCondition',
  // Nursing records
  'admissionTime', 'vitalSigns', 'skinCondition', 'mobility', 'nutrition', 'mentalStatus',
  'riskAssessment', 'nursingDiagnosis', 'goals', 'interventions', 'evaluation',
  'healthEducation', 'dischargePlan', 'recordDate', 'recordTime', 'intakeOutput',
  'medication', 'nursingInterventions', 'nurseSignature',
];

module.exports = { RECORD_DATA_COLUMNS };
