// lib/muqria.js
// مساعدات المقرئات المشتركة بين api/jitsi-token.js و api/push.js
// الحضور: كل مشارك له مستند صغير في muqriat/{id}/p/{pid} فيه آخر ظهور له.
export const PARTICIPANT_FRESH_MS = 150 * 1000;   // المشارك يُعتبر موجوداً إذا ظهر خلال آخر 150 ثانية
export const EMPTY_GRACE_MS = 4 * 60 * 1000;      // الحذف التلقائي للغرفة الفارغة بعد 4 دقائق من آخر ظهور

/** يحذف المقرئة وكل ما يخصها (مستندات الحضور ثم المقرئة نفسها) */
export const deleteMuqria = async (db, ref) => {
  for (let i = 0; i < 20; i++) {
    const snap = await ref.collection('p').limit(400).get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    if (snap.size < 400) break;
  }
  await ref.delete();
};

/** هل في أحد داخل الغرفة الآن؟ */
export const hasFreshParticipants = async (ref, now = Date.now()) => {
  const snap = await ref.collection('p').where('lastSeenMs', '>', now - PARTICIPANT_FRESH_MS).limit(1).get();
  return !snap.empty;
};

/**
 * إذا بدأت المقرئة وصارت الغرفة فارغة → تُحذف كل بياناتها.
 * (لا نحذف قبل الموعد حتى لو غادر المسؤول مبكراً)
 */
export const deleteMuqriaIfEmpty = async (db, ref, m, now = Date.now()) => {
  if (!m || now < (m.startAtMs || 0)) return false;
  if (await hasFreshParticipants(ref, now)) return false;
  await deleteMuqria(db, ref);
  return true;
};
