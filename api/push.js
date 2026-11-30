// api/push.js
// ============================================================
//  نقطة إرسال الإشعارات للهواتف — يستدعيها المعلم/المشرف/المدير من الموقع.
//  الطلاب لا يستطيعون الإرسال (حماية من السبام).
//  POST { target: {...}, title, body, type?, url? }  +  Authorization: Bearer <idToken>
// ============================================================
import admin from 'firebase-admin';
import { sendPush } from '../lib/push.js';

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
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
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
    if (!target || typeof target !== 'object') return res.status(400).json({ error: 'target مطلوب' });
    if (!title && !body) return res.status(400).json({ error: 'العنوان أو النص مطلوب' });

    const result = await sendPush(db, target, { title, body, type, url });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error('push error:', err);
    return res.status(500).json({ error: err.message || 'خطأ غير معروف' });
  }
}