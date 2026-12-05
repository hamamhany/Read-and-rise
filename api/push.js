// api/push.js
// ============================================================
//  نقطة إرسال الإشعارات للهواتف — يستدعيها المعلم/المشرف/المدير من الموقع.
//  الطلاب لا يستطيعون الإرسال (حماية من السبام).
//  POST { target: {...}, title, body, type?, url? }  +  Authorization: Bearer <idToken>
// ============================================================
import admin from 'firebase-admin';
import { sendPush } from '../lib/push.js';
import { applyCors, sendError, httpError } from '../lib/security.js';

if (!admin.apps.length) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
    if (serviceAccount.project_id) {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
  } catch (e) {
    console.error('Firebase Admin init failed:', e.message);
  }
}

const ALLOWED_ROLES = ['teacher', 'supervisor', 'system_manager'];
const MAX_CALLS_PER_HOUR = 60;

export default async function handler(req, res) {
  if (applyCors(req, res)) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!admin.apps.length) return res.status(500).json({ error: 'الخادم غير مهيأ' });

  try {
    const idToken = String(req.headers.authorization || '').replace('Bearer ', '').trim();
    if (!idToken) return res.status(401).json({ error: 'غير مصرح' });
    const decoded = await admin.auth().verifyIdToken(idToken);

    const db = admin.firestore();
    const q = await db.collection('profiles').where('uid', '==', decoded.uid).limit(1).get();
    if (q.empty) return res.status(403).json({ error: 'غير مصرح' });
    const me = q.docs[0].data();
    if (!ALLOWED_ROLES.includes(me.role) || me.isFrozen) return res.status(403).json({ error: 'غير مصرح' });

    // حد الطلبات لكل مستخدم بالساعة
    const hourKey = Math.floor(Date.now() / 3600000);
    const rl = db.collection('rateLimits').doc(`push_${decoded.uid}_${hourKey}`);
    const limited = await db.runTransaction(async (tx) => {
      const s = await tx.get(rl);
      const n = s.exists ? (s.data().n || 0) : 0;
      if (n >= MAX_CALLS_PER_HOUR) return true;
      tx.set(rl, { n: n + 1, expireAt: new Date(Date.now() + 3 * 3600000) });
      return false;
    });
    if (limited) return res.status(429).json({ error: 'تجاوزت الحد المسموح من الإشعارات بالساعة' });

    const { target, title, body, type, url } = req.body || {};
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      return res.status(400).json({ error: 'target مطلوب' });
    }
    if (!title && !body) return res.status(400).json({ error: 'العنوان أو النص مطلوب' });

    // الإرسال لكل المستخدمين مسموح للمشرف ومدير النظام فقط
    if (target.audience === 'all' && !['supervisor', 'system_manager'].includes(me.role)) {
      throw httpError(403, 'forbidden', 'غير مصرح');
    }

    const safeTarget = {
      userIds: Array.isArray(target.userIds) ? target.userIds.filter((x) => typeof x === 'string').slice(0, 500) : undefined,
      classIds: Array.isArray(target.classIds) ? target.classIds.filter((x) => typeof x === 'string').slice(0, 120) : undefined,
      audience: typeof target.audience === 'string' ? target.audience : undefined,
      gender: target.gender === 'ذكر' || target.gender === 'أنثى' ? target.gender : undefined
    };
    const safeType = typeof type === 'string' && /^[a-z0-9_-]{1,40}$/i.test(type) ? type : 'general';

    const result = await sendPush(db, safeTarget, {
      title: String(title ?? ''),
      body: String(body ?? ''),
      type: safeType,
      url: typeof url === 'string' ? url : '/'
    });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    return sendError(res, err, 'تعذر إرسال الإشعار.');
  }
}