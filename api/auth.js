// api/auth.js
// ============================================================
//  تسجيل الدخول من جهة السيرفر مع قفل المحاولات الفاشلة
//
//  POST { action: 'login', username, password }
//    - 5 محاولات فاشلة لنفس اسم المستخدم  → إيقاف 45 دقيقة كاملة
//    - عدد كبير من الفشل من نفس الجهاز     → إيقاف 45 دقيقة أيضاً
//    - عند النجاح يرجع توكن دخول (custom token) يستعمله المتصفح
//
//  الرسالة واحدة سواء كان اسم المستخدم غير موجود أو كلمة المرور خاطئة،
//  حتى لا يستطيع أحد معرفة الحسابات الموجودة.
// ============================================================
import admin from 'firebase-admin';
import {
  applyCors, bearerToken, clientIp, hashKey, httpError, isCronAuthorized, rateLimit, sendError, toLatinDigits
} from '../lib/security.js';

if (!admin.apps.length) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
    if (serviceAccount.project_id) {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
  } catch (e) {
    console.error('Firebase Admin init failed');
  }
}

// ============ الإعدادات ============
const MAX_FAILS = 5;                       // عدد المحاولات الفاشلة المسموحة
const LOCK_MS = 45 * 60 * 1000;            // مدة الإيقاف: 45 دقيقة
const FAIL_WINDOW_MS = 30 * 60 * 1000;     // الفشل يُحتسب خلال هذه المدة
const IP_MAX_FAILS = 40;                   // حد أعلى للجهاز الواحد (لأن عدة طلاب قد يشتركون بنفس الشبكة)
const USERNAME_RE = /^[a-z0-9@._-]{1,64}$/;
const EMAIL_DOMAIN = '@readandrise.com';
// ===================================

const INVISIBLE = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

const guardRef = (db, kind, key) =>
  db.collection('rateLimits').doc(`login_${kind}_${hashKey(key)}`);

const readLockedUntil = async (db, refs) => {
  const snaps = await db.getAll(...refs);
  let until = 0;
  for (const s of snaps) {
    if (s.exists) {
      const u = Number(s.data().lockedUntil) || 0;
      if (u > until) until = u;
    }
  }
  return until;
};

// يسجّل محاولة فاشلة ويقفل عند بلوغ الحد
const registerFailure = async (db, userRef, ipRef) => {
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const refs = ipRef ? [userRef, ipRef] : [userRef];
    const snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));
    let remaining = MAX_FAILS;
    let lockedUntil = 0;
    snaps.forEach((s, i) => {
      const isUser = i === 0;
      const max = isUser ? MAX_FAILS : IP_MAX_FAILS;
      const d = s.exists ? s.data() : {};
      let fails = Number(d.fails) || 0;
      let first = Number(d.firstFailAt) || 0;
      let locked = Number(d.lockedUntil) || 0;
      if (!first || now - first > FAIL_WINDOW_MS) { fails = 0; first = now; }
      fails += 1;
      if (fails >= max) { locked = now + LOCK_MS; fails = 0; first = 0; }
      tx.set(refs[i], {
        fails,
        firstFailAt: first,
        lockedUntil: locked,
        updatedAt: now,
        expireAt: new Date(Math.max(locked, now + FAIL_WINDOW_MS) + 60 * 60 * 1000)
      });
      if (isUser) { remaining = locked > now ? 0 : max - fails; lockedUntil = locked; }
    });
    return { remaining, lockedUntil };
  });
};

// التحقق من كلمة المرور عبر خدمة Firebase نفسها (من السيرفر)
const verifyPassword = async (req, email, password) => {
  const apiKey = process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY;
  if (!apiKey) throw httpError(500, 'auth-not-configured', 'إعدادات الدخول غير مكتملة في السيرفر');

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const headers = { 'Content-Type': 'application/json' };
  // إذا كان مفتاح Firebase مقيّداً بنطاق الموقع نرسل نطاق الموقع كمرجع
  if (host) headers.Referer = `https://${host}/`;

  let r;
  try {
    r = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
      { method: 'POST', headers, body: JSON.stringify({ email, password, returnSecureToken: false }) }
    );
  } catch {
    throw httpError(502, 'upstream', 'تعذر الاتصال بخدمة الدخول. حاول مرة أخرى.');
  }
  const data = await r.json().catch(() => ({}));
  if (r.ok && data.localId) return { ok: true, uid: data.localId };

  const msg = String(data?.error?.message || '');
  if (/INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_LOGIN_CREDENTIALS|INVALID_EMAIL|MISSING_PASSWORD/.test(msg)) {
    return { ok: false, reason: 'credentials' };
  }
  if (/TOO_MANY_ATTEMPTS_TRY_LATER/.test(msg)) return { ok: false, reason: 'throttled' };
  if (/USER_DISABLED/.test(msg)) return { ok: false, reason: 'disabled' };
  if (/API_KEY|REFERER|PERMISSION|BLOCKED|not valid/i.test(msg) || r.status === 403) {
    throw httpError(500, 'auth-not-configured', 'مفتاح Firebase لا يسمح بالدخول من السيرفر');
  }
  throw httpError(502, 'upstream', 'تعذر التحقق الآن. حاول مرة أخرى.');
};

async function actionLogin(db, req, body) {
  const username = toLatinDigits(String(body.username ?? ''))
    .replace(INVISIBLE, '').trim().toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  if (!USERNAME_RE.test(username)) {
    throw httpError(401, 'bad-credentials', 'اسم المستخدم أو كلمة المرور غير صحيحة.');
  }
  if (!password || password.length > 128) {
    throw httpError(401, 'bad-credentials', 'اسم المستخدم أو كلمة المرور غير صحيحة.');
  }

  const ip = clientIp(req);
  const userRef = guardRef(db, 'u', username);
  const ipRef = ip && ip !== 'unknown' ? guardRef(db, 'ip', ip) : null;

  // 1) هل الحساب أو الجهاز موقوف الآن؟
  const lockedUntil = await readLockedUntil(db, ipRef ? [userRef, ipRef] : [userRef]);
  if (lockedUntil > Date.now()) {
    const e = httpError(429, 'locked', 'تم إيقاف المحاولات مؤقتاً لحمايتك.');
    e.retryAfterSec = Math.ceil((lockedUntil - Date.now()) / 1000);
    throw e;
  }

  // 2) التحقق من كلمة المرور
  const email = `${username}${EMAIL_DOMAIN}`;
  const result = await verifyPassword(req, email, password);

  if (!result.ok) {
    if (result.reason === 'throttled') {
      throw httpError(429, 'throttled', 'تم حظر الحساب مؤقتاً بسبب كثرة المحاولات. يرجى المحاولة بعد قليل.');
    }
    if (result.reason === 'disabled') {
      throw httpError(403, 'disabled', 'هذا الحساب معطّل. تواصل مع الإدارة.');
    }
    const st = await registerFailure(db, userRef, ipRef);
    const e = httpError(401, 'bad-credentials', 'اسم المستخدم أو كلمة المرور غير صحيحة.');
    e.remaining = st.remaining;
    if (st.lockedUntil > Date.now()) {
      const l = httpError(429, 'locked', 'تم إيقاف المحاولات مؤقتاً لحمايتك.');
      l.retryAfterSec = Math.ceil((st.lockedUntil - Date.now()) / 1000);
      throw l;
    }
    throw e;
  }

  // 3) نجاح: نصفّر العدّاد ونبحث عن الملف الشخصي
  await userRef.delete().catch(() => {});

  const q = await db.collection('profiles').where('username', '==', username).limit(1).get();
  if (q.empty) {
    throw httpError(403, 'no-profile', 'بيانات الحساب غير موجودة في قاعدة البيانات. يرجى التواصل مع المعلم.');
  }
  const profileDoc = q.docs[0];
  const profile = profileDoc.data();

  // الملف الشخصي يجب أن يخص هذا الحساب
  if (profile.uid && profile.uid !== result.uid) {
    throw httpError(403, 'no-profile', 'بيانات الحساب غير موجودة في قاعدة البيانات. يرجى التواصل مع المعلم.');
  }
  if (!profile.uid) {
    await profileDoc.ref.update({ uid: result.uid });
  }

  // 4) سجل الدور (يُستخدم لاحقاً في قواعد قاعدة البيانات) + توكن الدخول
  const role = profile.role || 'student';
  try {
    await db.collection('userRoles').doc(result.uid).set(
      { role, pid: profileDoc.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true }
    );
  } catch (e) {
    console.warn('userRoles upsert failed');
  }

  const token = await admin.auth().createCustomToken(result.uid, { role, pid: profileDoc.id });
  return { ok: true, token, email };
}

// يسجّل دور المستخدم الحالي في userRoles (للجلسات التي سبقت التحديث)
async function actionSync(db, req) {
  const token = bearerToken(req);
  if (!token) throw httpError(401, 'unauthorized', 'غير مصرح');
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(token);
  } catch {
    throw httpError(401, 'unauthorized', 'انتهت صلاحية الجلسة، أعد تسجيل الدخول.');
  }
  if (await rateLimit(db, `sync_${decoded.uid}`, 40, 3600)) {
    throw httpError(429, 'rate-limited', 'محاولات كثيرة. حاول لاحقاً.');
  }

  let q = await db.collection('profiles').where('uid', '==', decoded.uid).limit(1).get();
  if (q.empty && decoded.email) {
    // حسابات قديمة بلا uid: نربطها بالبريد الموثّق
    const byEmail = await db.collection('profiles').where('email', '==', decoded.email).limit(1).get();
    if (!byEmail.empty && !byEmail.docs[0].data().uid) {
      await byEmail.docs[0].ref.update({ uid: decoded.uid });
      q = byEmail;
    }
  }
  if (q.empty) throw httpError(403, 'no-profile', 'بيانات الحساب غير موجودة في قاعدة البيانات.');

  const profileDoc = q.docs[0];
  const role = profileDoc.data().role || 'student';
  await db.collection('userRoles').doc(decoded.uid).set(
    { role, pid: profileDoc.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() },
    { merge: true }
  );
  return { ok: true, role };
}

// مرة واحدة قبل نشر قواعد Firestore الجديدة: يسجّل دور كل مستخدم موجود حتى لا يُقفل أحد خارج النظام.
// محمي بكلمة CRON_SECRET (نفس مفتاح مهام cron).
async function actionBackfillRoles(db, req) {
  if (!isCronAuthorized(req)) throw httpError(401, 'unauthorized', 'غير مصرح');
  const snap = await db.collection('profiles').get();
  let written = 0;
  let batch = db.batch();
  let inBatch = 0;
  for (const d of snap.docs) {
    const p = d.data();
    if (!p.uid) continue; // لم يسجّل دخوله بعد: يُسجَّل دوره عند أول دخول
    batch.set(db.collection('userRoles').doc(p.uid), {
      role: p.role || 'student',
      pid: d.id,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    inBatch += 1; written += 1;
    if (inBatch >= 400) { await batch.commit(); batch = db.batch(); inBatch = 0; }
  }
  if (inBatch > 0) await batch.commit();
  return { ok: true, written, profiles: snap.size };
}

export default async function handler(req, res) {
  if (applyCors(req, res, { headers: 'Content-Type, Authorization, x-cron-secret' })) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    if (!admin.apps.length) {
      throw httpError(500, 'auth-not-configured', 'الخادم غير مهيأ');
    }
    const db = admin.firestore();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'login');

    if (action === 'backfill-roles') {
      return res.status(200).json(await actionBackfillRoles(db, req));
    }
    if (action === 'sync') {
      return res.status(200).json(await actionSync(db, req));
    }
    if (action !== 'login') throw httpError(400, 'bad-action', 'إجراء غير معروف');
    const result = await actionLogin(db, req, body);
    return res.status(200).json(result);
  } catch (err) {
    if (err && err.isHttp) {
      const payload = { error: err.message, code: err.code };
      if (err.retryAfterSec) payload.retryAfterSec = err.retryAfterSec;
      if (typeof err.remaining === 'number') payload.remaining = err.remaining;
      return res.status(err.status).json(payload);
    }
    return sendError(res, err);
  }
}
