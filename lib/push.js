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

/** يجمع ملفات المستخدمين المستهدفين (بدون تكرار) */
export const collectProfileDocs = async (db, target) => {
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
  return docs;
};

/** يجمع التوكنات المطلوبة: [{ uid, token }] */
export const collectTokens = async (db, target) => {
  const docs = await collectProfileDocs(db, target);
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


// ============================================================
//  المحرّك الجديد: إشعار داخل التطبيق (الجرس) + إشعار الهاتف، على دفعات
//  - العدد الصغير يُرسل فوراً.
//  - العدد الكبير يدخل طابوراً (pushQueue) ويُرسل على دفعات صغيرة مع فاصل،
//    ما لم يكتمل في هذا الطلب يكمله المجدوِل (api/push?tick=1).
// ============================================================
const QUEUE = 'pushQueue';
const SLICE = 150;               // عدد المستلمين في كل دفعة
const IMMEDIATE_LIMIT = 400;     // أقل من هذا العدد يُرسل مباشرة بدون طابور
const SLICE_PAUSE_MS = 120;      // فاصل بين الدفعات حتى لا نضغط السيرفر
const LEASE_MS = 25 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cleanMessage = (message = {}) => {
  let url = String(message.url || '/');
  if (!url.startsWith('/')) url = '/';
  const type = String(message.type || 'general');
  return {
    title: String(message.title || '').trim().slice(0, 100),
    body: String(message.body || '').trim().slice(0, 1500),
    url,
    type,
    // علامة فريدة لكل إشعار حتى لا يستبدل إشعارٌ آخر من نفس النوع (إلا إذا حددنا علامة عمداً)
    tag: String(message.tag || `${type}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`).slice(0, 100),
    relatedId: message.relatedId ? String(message.relatedId).slice(0, 200) : null
  };
};

/** يرسل لمجموعة ملفات (snapshots) : جرس + هاتف. يرجع { sent, failed } */
const deliverToProfiles = async (db, snaps, msg, inApp) => {
  let sent = 0;
  let failed = 0;

  // 1) الجرس داخل التطبيق (دفعة كتابة واحدة)
  if (inApp && snaps.length) {
    const batch = db.batch();
    snaps.forEach((s) => {
      const ref = db.collection('notifications').doc(s.id).collection('userNotifications').doc();
      batch.set(ref, {
        title: msg.title,
        body: msg.body,
        type: msg.type,
        relatedId: msg.relatedId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        read: false,
        readAt: null
      });
    });
    try { await batch.commit(); } catch (e) { console.warn('in-app batch failed:', e.message); }
  }

  // 2) إشعار الهاتف
  const entries = [];
  const seen = new Set();
  snaps.forEach((s) => {
    const d = s.data() || {};
    if (d.isFrozen) return;
    (d.fcmTokens || []).forEach((t) => {
      if (t && !seen.has(t)) { seen.add(t); entries.push({ uid: s.id, token: t }); }
    });
  });

  const data = { title: msg.title, body: msg.body, url: msg.url, type: msg.type, tag: msg.tag };
  const dead = [];
  for (const part of chunk(entries, 500)) {
    try {
      const res = await admin.messaging().sendEachForMulticast({
        tokens: part.map((e) => e.token),
        data,
        webpush: { headers: { Urgency: 'high', TTL: '86400' } },
        android: { priority: 'high' }
      });
      sent += res.successCount;
      failed += res.failureCount;
      res.responses.forEach((r, i) => {
        if (!r.success) {
          const code = (r.error && r.error.code) || '';
          if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token') || code.includes('invalid-argument')) {
            dead.push(part[i]);
          }
        }
      });
    } catch (e) {
      failed += part.length;
      console.warn('multicast failed:', e.message);
    }
  }

  if (dead.length) {
    const byUid = {};
    dead.forEach((e) => { (byUid[e.uid] = byUid[e.uid] || []).push(e.token); });
    await Promise.all(Object.keys(byUid).map((uid) =>
      db.collection('profiles').doc(uid)
        .update({ fcmTokens: admin.firestore.FieldValue.arrayRemove(...byUid[uid]) })
        .catch(() => {})
    ));
  }
  return { sent, failed };
};

/** يعالج مستند طابور واحد ضمن الميزانية الزمنية. يرجع true إذا انتهى */
const processQueueDoc = async (db, ref, deadlineMs) => {
  // حجز المستند (حتى لا يعالجه طلبان معاً)
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const d = snap.data();
    if (d.status !== 'pending') return null;
    if ((d.leaseUntilMs || 0) > Date.now()) return null;
    tx.update(ref, { leaseUntilMs: Date.now() + LEASE_MS });
    return d;
  });
  if (!claimed) return false;

  const ids = claimed.recipientIds || [];
  let cursor = claimed.cursor || 0;
  let sent = claimed.sent || 0;
  let failed = claimed.failed || 0;
  const msg = claimed.message;

  while (cursor < ids.length && Date.now() < deadlineMs) {
    const part = ids.slice(cursor, cursor + SLICE);
    const snaps = (await db.getAll(...part.map((id) => db.collection('profiles').doc(id)))).filter((s) => s.exists);
    const r = await deliverToProfiles(db, snaps, msg, !!claimed.inApp);
    sent += r.sent;
    failed += r.failed;
    cursor += part.length;
    await ref.update({ cursor, sent, failed, leaseUntilMs: Date.now() + LEASE_MS });
    if (cursor < ids.length) await sleep(SLICE_PAUSE_MS);
  }

  const done = cursor >= ids.length;
  await ref.update(done
    ? { status: 'done', cursor, sent, failed, leaseUntilMs: 0, doneAtMs: Date.now() }
    : { cursor, sent, failed, leaseUntilMs: 0 });
  return done;
};

/** يعالج الطوابير المعلّقة (يستدعيه المجدوِل). */
export const processQueue = async (db, budgetMs = 5000) => {
  const deadline = Date.now() + budgetMs;
  let finished = 0;
  const snap = await db.collection(QUEUE).where('status', '==', 'pending').limit(10).get();
  for (const d of snap.docs) {
    if (Date.now() >= deadline) break;
    if (await processQueueDoc(db, d.ref, deadline)) finished++;
  }
  return { pending: snap.size, finished };
};

/** حذف مستندات الطابور المنتهية القديمة */
export const cleanQueue = async (db) => {
  const snap = await db.collection(QUEUE).where('status', '==', 'done').limit(100).get();
  const old = snap.docs.filter((d) => Date.now() - (d.data().doneAtMs || 0) > 24 * 3600 * 1000);
  for (let i = 0; i < old.length; i += 400) {
    const batch = db.batch();
    old.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  return old.length;
};

/**
 * الدالة الموحّدة لإرسال أي إشعار.
 * target: { userIds | classIds | audience, gender? }
 * message: { title, body, type, url?, tag?, relatedId? }
 * opts: { inApp?: boolean (الجرس داخل التطبيق), budgetMs?: number }
 */
export const dispatchNotification = async (db, target, message, opts = {}) => {
  const msg = cleanMessage(message);
  if (!msg.title && !msg.body) return { recipients: 0, sent: 0, failed: 0, queued: false };
  const inApp = !!opts.inApp;
  const budgetMs = opts.budgetMs || 5000;
  const deadline = Date.now() + budgetMs;

  const docs = await collectProfileDocs(db, target);
  if (docs.length === 0) return { recipients: 0, sent: 0, failed: 0, queued: false };

  // عدد صغير: نرسل مباشرة على دفعات
  if (docs.length <= IMMEDIATE_LIMIT) {
    let sent = 0;
    let failed = 0;
    const parts = chunk(docs, SLICE);
    for (let i = 0; i < parts.length; i++) {
      const r = await deliverToProfiles(db, parts[i], msg, inApp);
      sent += r.sent;
      failed += r.failed;
      if (i < parts.length - 1) await sleep(SLICE_PAUSE_MS);
    }
    return { recipients: docs.length, sent, failed, queued: false };
  }

  // عدد كبير: طابور + معالجة أول الدفعات الآن، والباقي يكمله المجدوِل
  const ids = docs.slice(0, 30000).map((d) => d.id);
  const ref = db.collection(QUEUE).doc();
  await ref.set({
    status: 'pending',
    message: msg,
    inApp,
    recipientIds: ids,
    cursor: 0,
    sent: 0,
    failed: 0,
    leaseUntilMs: 0,
    createdAtMs: Date.now()
  });
  const finished = await processQueueDoc(db, ref, deadline);
  return { recipients: ids.length, queued: !finished, finished };
};

/** مساعد: ينفّذ شيئاً مرة واحدة فقط لكل مستند (يمنع تكرار الإشعار) */
export const claimOnce = async (db, ref, field) => {
  try {
    return await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return false;
      if (s.data()[field]) return false;
      tx.update(ref, { [field]: Date.now() });
      return true;
    });
  } catch (e) {
    return false;
  }
};
