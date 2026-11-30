// lib/push.js
// ============================================================
//  مرسِل الإشعارات الموحّد (FCM) — مكان واحد لكل أنواع الإشعارات.
//  الرسالة تُرسل كـ "data فقط" ويعرضها الـ Service Worker بنفسه،
//  هكذا يتحكم الموقع بالعنوان والنص والأيقونة ولا يظهر أي نص عام.
//  (هذا الملف ليس دالة سيرفر؛ يُستورد من api/push.js و api/registration.js)
// ============================================================
import admin from 'firebase-admin';

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

const AUDIENCE_ROLES = {
  students: ['student'],
  teachers: ['teacher'],
  supervisors: ['supervisor'],
  managers: ['system_manager'],
  all: ['student', 'teacher', 'supervisor', 'system_manager']
};

/** يجمع التوكنات المطلوبة: [{ uid, token }] */
export const collectTokens = async (db, target) => {
  const docs = [];

  if (Array.isArray(target.userIds) && target.userIds.length) {
    const ids = [...new Set(target.userIds.map(String))].slice(0, 500);
    for (const part of chunk(ids, 300)) {
      const snaps = await db.getAll(...part.map(id => db.collection('profiles').doc(id)));
      snaps.forEach(s => { if (s.exists) docs.push(s); });
    }
  } else if (Array.isArray(target.classIds) && target.classIds.length) {
    const seen = new Set();
    for (const part of chunk([...new Set(target.classIds.map(String))].slice(0, 120), 30)) {
      const snap = await db.collection('profiles').where('classIds', 'array-contains-any', part).get();
      snap.docs.forEach(d => {
        if (seen.has(d.id)) return;
        seen.add(d.id);
        if (d.data().role === 'student') docs.push(d);
      });
    }
  } else if (target.audience && AUDIENCE_ROLES[target.audience]) {
    const roles = AUDIENCE_ROLES[target.audience];
    let q = roles.length === 1
      ? db.collection('profiles').where('role', '==', roles[0])
      : db.collection('profiles').where('role', 'in', roles);
    if (target.gender && roles.length === 1) q = q.where('gender', '==', target.gender);
    const snap = await q.get();
    snap.docs.forEach(d => docs.push(d));
  }

  const out = [];
  const seenTokens = new Set();
  docs.forEach(d => {
    const data = d.data();
    if (data.isFrozen) return;
    (data.fcmTokens || []).forEach(t => {
      if (t && !seenTokens.has(t)) { seenTokens.add(t); out.push({ uid: d.id, token: t }); }
    });
  });
  return out;
};

/**
 * إرسال إشعار.
 * target: { userIds: [] } | { classIds: [] } | { audience: 'students'|'teachers'|'supervisors'|'managers'|'all', gender?: 'ذكر'|'أنثى' }
 * message: { title, body, url, type, tag }
 */
export const sendPush = async (db, target, message) => {
  const entries = await collectTokens(db, target);
  if (entries.length === 0) return { sent: 0, failed: 0, tokens: 0 };

  const title = String(message.title || '').trim().slice(0, 100);
  const body = String(message.body || '').trim().slice(0, 300);
  let url = String(message.url || '/');
  if (!url.startsWith('/')) url = '/';

  const data = {
    title,
    body,
    url,
    type: String(message.type || 'general'),
    tag: String(message.tag || message.type || 'general')
  };

  let sent = 0;
  let failed = 0;
  const dead = []; // توكنات منتهية

  for (const part of chunk(entries, 500)) {
    const res = await admin.messaging().sendEachForMulticast({
      tokens: part.map(e => e.token),
      data,
      webpush: { headers: { Urgency: 'high', TTL: '86400' } },
      android: { priority: 'high' }
    });
    sent += res.successCount;
    failed += res.failureCount;
    res.responses.forEach((r, i) => {
      if (!r.success) {
        const code = r.error?.code || '';
        if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token') || code.includes('invalid-argument')) {
          dead.push(part[i]);
        }
      }
    });
  }

  // تنظيف التوكنات المنتهية من ملفات أصحابها
  for (const e of dead) {
    try {
      await db.collection('profiles').doc(e.uid).update({ fcmTokens: admin.firestore.FieldValue.arrayRemove(e.token) });
    } catch (_) { /* ignore */ }
  }

  return { sent, failed, tokens: entries.length };
};