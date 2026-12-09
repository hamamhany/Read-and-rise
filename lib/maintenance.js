// lib/maintenance.js
// تنظيف دوري لقاعدة البيانات (يُستدعى من مجدول api/push.js)

const AMMAN_OFFSET = '+03:00'; // الأردن توقيت ثابت (UTC+3) منذ 2022
const EXAM_DELETE_GRACE_MS = 30 * 60 * 1000;           // نمهل 30 دقيقة بعد نهاية الاختبار (لمن يسلّم في آخر لحظة)
const PENDING_CORRECTION_MAX_MS = 14 * 24 * 3600 * 1000; // اختبار فيه إجابات بانتظار تصحيح المعلم لا نحذفه قبل 14 يوماً
const EXAM_CLEAN_EVERY_MS = 30 * 60 * 1000;            // نفحص الاختبارات كل 30 دقيقة (لتوفير القراءات)

// النص بدون منطقة زمنية يُفهم على أنه بتوقيت عمّان
export const parseExamTime = (value) => {
  if (!value) return NaN;
  if (typeof value.toMillis === 'function') return value.toMillis();
  const s = String(value).trim();
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  const t = new Date(hasZone ? s : `${s}${s.length <= 10 ? 'T23:59' : ''}${AMMAN_OFFSET}`).getTime();
  return t;
};

const deleteInBatches = async (db, docs) => {
  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
};

/**
 * يحذف كل الاختبارات المنتهية مع كل نتائج الطلاب وإجاباتهم.
 * يعمل مرة كل 30 دقيقة فقط. يرجع { checked, deleted, skippedPending }.
 */
export const cleanupEndedExams = async (db, { force = false } = {}) => {
  const out = { ran: false, checked: 0, deleted: 0, skippedPending: 0 };
  const now = Date.now();

  const stateRef = db.collection('systemSettings').doc('maintenance');
  const state = await stateRef.get();
  const last = state.exists ? (state.data().lastExamCleanupMs || 0) : 0;
  if (!force && now - last < EXAM_CLEAN_EVERY_MS) return out;
  await stateRef.set({ lastExamCleanupMs: now }, { merge: true });
  out.ran = true;

  const snap = await db.collection('exams').get();
  for (const d of snap.docs) {
    const exam = d.data();
    if (!exam.endTime) continue; // اختبار بلا موعد انتهاء لا يُحذف تلقائياً
    const end = parseExamTime(exam.endTime);
    if (isNaN(end)) continue;
    out.checked++;
    if (now < end + EXAM_DELETE_GRACE_MS) continue;

    const resSnap = await db.collection('examResults').where('examId', '==', d.id).get();
    const hasPending = resSnap.docs.some((r) => r.data().correctionStatus === 'pending_correction');
    if (hasPending && now < end + PENDING_CORRECTION_MAX_MS) { out.skippedPending++; continue; }

    await deleteInBatches(db, resSnap.docs);
    await d.ref.delete();
    out.deleted++;
  }
  return out;
};
