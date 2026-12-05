// api/reset-password.js
// ============================================================
//  تغيير بيانات الدخول (اسم المستخدم + كلمة المرور)
//
//  - action = 'complete_profile' : المستخدم يكمل ملفه بنفسه (مرة واحدة فقط، قبل اكتمال الملف)
//  - أي قيمة أخرى                 : إعادة تعيين من الإدارة
//        مدير النظام  → أي حساب
//        المشرف       → حسابات الطلاب فقط
// ============================================================
import admin from 'firebase-admin';
import { applyCors, getCaller, rateLimit, sendError, httpError, isSafeDocId } from '../lib/security.js';

if (!admin.apps.length) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
    if (serviceAccount.project_id) {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
  } catch (e) { console.error('Admin init failed'); }
}

const USERNAME_RE = /^[a-z0-9@._-]{3,64}$/;
const MAX_RESETS_PER_HOUR = 60;

export default async function handler(req, res) {
  if (applyCors(req, res)) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    if (!admin.apps.length) throw httpError(500, 'config', 'الخادم غير مهيأ');
    const db = admin.firestore();

    const { action, userId, newUsername, newPassword } = req.body || {};
    const isCompleteProfile = action === 'complete_profile';

    // المستخدم الذي يكمل ملفه قد يكون حسابه مجمّداً لسبب آخر؛ لا نمنعه هنا
    const { decoded, profile: requester } = await getCaller(req, db, {
      checkRevoked: true,
      allowFrozen: isCompleteProfile
    });

    if (!isSafeDocId(userId) || typeof newUsername !== 'string' || typeof newPassword !== 'string') {
      throw httpError(400, 'bad-request', 'بيانات ناقصة');
    }
    const username = newUsername.trim().toLowerCase();
    if (!USERNAME_RE.test(username)) {
      throw httpError(400, 'bad-username', 'اسم المستخدم غير صالح (أحرف إنجليزية وأرقام فقط)');
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      throw httpError(400, 'weak-password', 'كلمة المرور يجب أن تكون بين 6 و 128 حرفاً');
    }

    if (await rateLimit(db, `rp_${decoded.uid}`, MAX_RESETS_PER_HOUR, 3600)) {
      throw httpError(429, 'rate-limited', 'محاولات كثيرة. حاول لاحقاً.');
    }

    const targetRef = db.collection('profiles').doc(userId);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) throw httpError(404, 'not-found', 'المستخدم غير موجود');
    const target = targetSnap.data();
    if (!target.uid) throw httpError(400, 'no-uid', 'لا يوجد UID');

    const isSelf = target.uid === decoded.uid;

    if (isCompleteProfile) {
      // المستخدم يكمل ملفه بنفسه فقط، ولمرة واحدة (قبل اكتمال الملف)
      if (!isSelf) throw httpError(403, 'forbidden', 'غير مصرح — يمكنك إكمال ملفك الشخصي فقط');
      if (target.isProfileComplete === true) {
        throw httpError(403, 'already-complete', 'تم إكمال الملف الشخصي مسبقاً');
      }
    } else {
      // إعادة تعيين من الإدارة
      if (requester.role === 'system_manager') {
        /* مسموح لأي حساب */
      } else if (requester.role === 'supervisor') {
        if (target.role !== 'student') {
          throw httpError(403, 'forbidden', 'يمكن للمشرف إعادة تعيين حسابات الطلاب فقط');
        }
      } else {
        throw httpError(403, 'forbidden', 'ليس لديك صلاحية');
      }
    }

    // التحقق من توفر اسم المستخدم
    const newEmail = `${username}@readandrise.com`;
    try {
      const existing = await admin.auth().getUserByEmail(newEmail);
      if (existing.uid !== target.uid) {
        throw httpError(400, 'username-taken', 'اسم المستخدم هذا مستخدم بالفعل، يرجى اختيار آخر');
      }
    } catch (err) {
      if (err.status) throw err;
      if (err.code !== 'auth/user-not-found') throw err;
    }

    // 1. تحديث Firebase Auth
    await admin.auth().updateUser(target.uid, {
      email: newEmail,
      password: newPassword,
      emailVerified: true
    });

    // 2. تحديث الملف الشخصي
    const profileUpdate = {
      username,
      email: newEmail,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    if (isCompleteProfile) {
      profileUpdate.isProfileComplete = true;
      profileUpdate.infoVerified = true;
      profileUpdate.tempPassword = null;
    } else {
      profileUpdate.isProfileComplete = false;
      profileUpdate.infoVerified = false;
      profileUpdate.pendingChanges = null;
      profileUpdate.reviewResult = null;
      profileUpdate.reviewExpiry = null;
      profileUpdate.tempPassword = newPassword;
    }
    await targetRef.update(profileUpdate);

    // 3. سجل تدقيق لإعادة التعيين من الإدارة
    if (!isCompleteProfile) {
      try {
        await db.collection('auditLog').add({
          action: 'reset-password',
          by: decoded.uid,
          byRole: requester.role,
          targetId: userId,
          targetRole: target.role || '',
          at: admin.firestore.FieldValue.serverTimestamp()
        });
      } catch (e) { /* لا نوقف العملية */ }
    }

    return res.status(200).json({
      success: true,
      newUsername: profileUpdate.username,
      action: isCompleteProfile ? 'complete_profile' : 'reset_password'
    });
  } catch (err) {
    if (err && err.code === 'auth/email-already-exists') {
      return res.status(400).json({ error: 'اسم المستخدم هذا مستخدم بالفعل', code: 'username-taken' });
    }
    if (err && err.code === 'auth/invalid-password') {
      return res.status(400).json({ error: 'كلمة المرور ضعيفة جداً', code: 'weak-password' });
    }
    if (err && (err.code === 'auth/uid-not-found' || err.code === 'auth/user-not-found')) {
      return res.status(404).json({ error: 'حساب المصادقة غير موجود', code: 'not-found' });
    }
    return sendError(res, err, 'تعذر تنفيذ العملية. حاول مرة أخرى.');
  }
}
