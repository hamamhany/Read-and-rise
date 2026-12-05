// lib/security.js
// ============================================================
//  أدوات الأمان المشتركة لكل ملفات api/
//  (هذا الملف ليس دالة سيرفر؛ يُستورد فقط، فلا يزيد عدد دوال Vercel)
// ============================================================
import admin from 'firebase-admin';
import crypto from 'crypto';

/* ---------- أخطاء موحّدة ---------- */
export const httpError = (status, code, message) => {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  e.isHttp = true;
  return e;
};

// يرسل الأخطاء المعروفة كما هي، وأي خطأ غير متوقع يُسجَّل في السيرفر فقط
// ويرجع للمستخدم رسالة عامة (حتى لا تتسرب تفاصيل داخلية)
export const sendError = (res, err, fallback = 'حدث خطأ غير متوقع. حاول مرة أخرى.') => {
  if (err && err.isHttp) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  console.error(err && err.stack ? err.stack : err);
  return res.status(500).json({ error: fallback, code: 'server-error' });
};

/* ---------- مقارنة آمنة زمنياً ---------- */
export const safeEqual = (a, b) => {
  const A = Buffer.from(String(a ?? ''));
  const B = Buffer.from(String(b ?? ''));
  if (A.length !== B.length) {
    crypto.timingSafeEqual(A, A);
    return false;
  }
  return crypto.timingSafeEqual(A, B);
};

export const hashKey = (s) =>
  crypto.createHash('sha256').update(String(s) + '|' + (process.env.CRON_SECRET || 'rr')).digest('hex').slice(0, 40);

/* ---------- CORS: يسمح فقط لموقعك نفسه ---------- */
const allowedOrigins = () =>
  String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

// يرجع true إذا انتهى التعامل مع الطلب (طلب OPTIONS أو أصل غير مسموح)
export const applyCors = (req, res, { methods = 'POST, OPTIONS', headers = 'Content-Type, Authorization' } = {}) => {
  res.setHeader('Vary', 'Origin');
  const origin = String(req.headers.origin || '');
  if (origin) {
    let ok = false;
    try {
      const host = new URL(origin).host;
      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      ok = host === reqHost || allowedOrigins().includes(origin);
      if (!ok && process.env.VERCEL_ENV !== 'production' && /^https?:\/\/localhost(:\d+)?$/.test(origin)) ok = true;
    } catch { ok = false; }
    if (!ok) {
      res.status(403).json({ error: 'أصل غير مسموح', code: 'bad-origin' });
      return true;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', headers);
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return true;
  }
  return false;
};

/* ---------- مهام cron ---------- */
// يقبل الترويسة x-cron-secret (للخدمة الخارجية) أو Authorization: Bearer (ما ترسله Vercel Cron)
export const isCronAuthorized = (req) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  return safeEqual(req.headers['x-cron-secret'], secret) || safeEqual(bearer, secret);
};

/* ---------- هوية المستدعي ---------- */
export const bearerToken = (req) => String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();

export const getCaller = async (req, db, { checkRevoked = false, allowFrozen = false } = {}) => {
  const token = bearerToken(req);
  if (!token) throw httpError(401, 'unauthorized', 'غير مصرح');
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(token, checkRevoked);
  } catch {
    throw httpError(401, 'unauthorized', 'انتهت صلاحية الجلسة، أعد تسجيل الدخول.');
  }
  const q = await db.collection('profiles').where('uid', '==', decoded.uid).limit(1).get();
  if (q.empty) throw httpError(403, 'no-profile', 'الملف الشخصي غير موجود');
  const profileDoc = q.docs[0];
  const profile = profileDoc.data();
  if (!allowFrozen && profile.isFrozen) throw httpError(403, 'frozen', 'الحساب مجمّد');
  return { decoded, profileDoc, profile };
};

/* ---------- عنوان العميل ---------- */
export const clientIp = (req) =>
  String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();

/* ---------- حد الطلبات (يُخزَّن في مجموعة rateLimits المغلقة على المتصفح) ---------- */
// يرجع true إذا تم تجاوز الحد
export const rateLimit = async (db, key, max, windowSec) => {
  try {
    const bucket = Math.floor(Date.now() / (windowSec * 1000));
    const ref = db.collection('rateLimits').doc(`rl_${hashKey(key)}_${bucket}`);
    return await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      const n = s.exists ? (s.data().n || 0) : 0;
      if (n >= max) return true;
      tx.set(ref, { n: n + 1, expireAt: new Date(Date.now() + windowSec * 2000) });
      return false;
    });
  } catch (e) {
    console.warn('rateLimit check failed:', e.message);
    return false; // لا نوقف الخدمة إذا تعطل العدّاد نفسه
  }
};

/* ---------- تنظيف النصوص ---------- */
const INVISIBLE = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
export const cleanDisplayText = (s, max = 60) =>
  String(s ?? '')
    .replace(INVISIBLE, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export const toLatinDigits = (s) =>
  String(s ?? '')
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));

export const isSafeDocId = (id) =>
  typeof id === 'string' && id.length > 0 && id.length <= 128 && !id.includes('/') && id !== '.' && id !== '..';
