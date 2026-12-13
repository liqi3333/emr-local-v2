/**
 * Patient info helper.
 *
 * The header inputs (#patientName/#patientGender/#patientAge/#patientBed) are
 * auto-saved on blur, but clicking "生成" can race the async save. Reading the
 * live inputs guarantees the AI receives exactly what the doctor typed.
 */
import { store } from '../store.js';

export function getPatientInfo() {
  const stored = store.state.currentPatient || {};
  const g = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);
  const pick = (el, fallback) => {
    const v = el?.value?.trim();
    return v || fallback;
  };

  const ageText = pick(g('patientAge'), '');
  const age = parseInt(ageText, 10);

  return {
    ...stored,
    name: pick(g('patientName'), stored.name || ''),
    gender: pick(g('patientGender'), stored.gender || '男'),
    age: Number.isFinite(age) && age > 0 ? age : (stored.age || 0),
    bedNo: pick(g('patientBed'), stored.bedNo || ''),
  };
}
