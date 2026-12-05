// api/delete-user.js
// ============================================================
//  حذف حساب مستخدم (يستدعيه المشرف أو مدير النظام)
//
//  قواعد الأمان:
//   - لا يُؤخذ أي uid أو رقم هاتف من الطلب؛ كلها تُقرأ من ملف المستخدم نفسه
//   - مدير النظام لا يُحذف عبر هذه النقطة، ولا يحذف أحد حسابه بنفسه
//   - المشرف يحذف الطلاب والمعلمين فقط (لا يحذف مشرفاً آخر)
//   - كل عملية حذف تُسجَّل في auditLog
// ============================================================
import admin from 'firebase-admin';
import {
  applyCors, getCaller, rateLimit, sendError, httpError, isSafeDocId, cleanDisplayText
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

const MAX_DELETES_PER_HOUR = 60;

export default async function handler(req, res) {
  if (applyCors(req, res)) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    if (!admin.apps.length) throw httpError(500, 'config', 'الخادم غير مهيأ');
    const db = admin.firestore();

    const { decoded, profileDoc, profile: me } = await getCaller(req, db, { checkRevoked: true });
    if (!['supervisor', 'system_manager'].includes(me.role)) {
      throw httpError(403, 'forbidden', 'ليس لديك صلاحية حذف الحسابات');
    }
    if (await rateLimit(db, `del_${decoded.uid}`, MAX_DELETES_PER_HOUR, 3600)) {
      throw httpError(429, 'rate-limited', 'عدد كبير من عمليات الحذف. حاول لاحقاً.');
    }

    const { userId, blacklistReason } = req.body || {};
    if (!isSafeDocId(userId)) throw httpError(400, 'bad-request', 'userId مطلوب');

    const targetRef = db.collection('profiles').doc(userId);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) throw httpError(404, 'not-found', 'المستخدم غير موجود');
    const target = targetSnap.data();

    // ---- صلاحيات الحذف ----
    if (targetRef.id === profileDoc.id || (target.uid && target.uid === decoded.uid)) {
      throw httpError(403, 'forbidden', 'لا يمكنك حذف حسابك بنفسك');
    }
    if (target.role === 'system_manager') {
      throw httpError(403, 'forbidden', 'لا يمكن حذف حساب مدير النظام من هنا');
    }
    if (me.role === 'supervisor' && !['student', 'teacher'].includes(target.role)) {
      throw httpError(403, 'forbidden', 'ليس لديك صلاحية حذف هذا النوع من الحسابات');
    }

    // القيم تُؤخذ من ملف المستخدم فقط (لا من الطلب)
    const uid = target.uid || null;
    const phone = target.phone || '';

    // 1. حذف الإشعارات
    const notifSnap = await targetRef.collection('userNotifications').get();
    if (!notifSnap.empty) {
      const batch = db.batch();
      notifSnap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    // 2. حذف الملف الشخصي
    await targetRef.delete();

    // 3. حذف من Authentication + سجل الدور
    if (uid) {
      try { await admin.auth().deleteUser(uid); } catch (e) { console.warn('Auth delete warning'); }
      try { await db.collection('userRoles').doc(uid).delete(); } catch (e) { /* ignore */ }
    }

    // 4. القائمة السوداء — حظر دائم (بدون expiresAt) ولا يُرفع إلا يدوياً من لوحة المدير
    const reason = cleanDisplayText(blacklistReason, 300);
    if (reason && phone) {
      await db.collection('blacklist').add({
        phone: String(phone).replace(/[^\d]/g, ''),
        reason,
        addedBy: decoded.uid,
        addedByName: me.name || '',
        addedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    // 5. سجل تدقيق
    try {
      await db.collection('auditLog').add({
        action: 'delete-user',
        by: decoded.uid,
        byName: me.name || me.username || '',
        byRole: me.role,
        targetId: userId,
        targetRole: target.role || '',
        blacklisted: !!(reason && phone),
        at: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (e) { /* لا نوقف العملية */ }

    return res.status(200).json({ success: true, message: 'تم الحذف بنجاح' });
  } catch (err) {
    return sendError(res, err, 'تعذر تنفيذ الحذف. حاول مرة أخرى.');
  }
}
