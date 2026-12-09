import { db } from '../firebase';
import { collection, doc, setDoc, getDocs, query, where, serverTimestamp } from 'firebase/firestore';
import { sendPush, sendPushReliable } from './sendPush';

export const sendNotificationToStudents = async (classIds, title, body, type, relatedId = null) => {
  if (!classIds || classIds.length === 0) return;
  // السيرفر يحفظ الجرس ويرسل الهاتف على دفعات (الأسلم للعدد الكبير). إن فشل نرجع للطريقة القديمة.
  if (await sendPushReliable({ classIds }, { title, body, type, relatedId, inApp: true })) return;
  if (!classIds || classIds.length === 0) return;
  try {
    // ✅ نجلب طلاب هذه الشعب فقط (بدل قراءة كل الطلاب)
    const seen = new Set();
    const students = [];
    for (let i = 0; i < classIds.length; i += 30) {
      const part = classIds.slice(i, i + 30);
      const snap = await getDocs(query(collection(db, 'profiles'), where('classIds', 'array-contains-any', part)));
      snap.docs.forEach(d => {
        if (seen.has(d.id)) return;
        seen.add(d.id);
        if (d.data().role === 'student') students.push(d);
      });
    }

    for (const studentDoc of students) {
      const notification = {
        title, body, type, relatedId,
        createdAt: serverTimestamp(),
        read: false, readAt: null
      };
      await setDoc(doc(collection(db, 'notifications', studentDoc.id, 'userNotifications')), notification);
    }
    sendPush({ classIds }, { title, body, type });
  } catch (err) {
    console.error('Error sending notifications:', err);
  }
};

export const sendNotificationToAllStudents = async (title, body, type, relatedId = null) => {
  if (await sendPushReliable({ audience: 'students' }, { title, body, type, relatedId, inApp: true })) return;
  try {
    const q = query(collection(db, 'profiles'), where('role', '==', 'student'));
    const snapshot = await getDocs(q);
    for (const docSnap of snapshot.docs) {
      const studentId = docSnap.id;
      const notification = {
        title, body, type, relatedId,
        createdAt: serverTimestamp(),
        read: false, readAt: null
      };
      await setDoc(doc(collection(db, 'notifications', studentId, 'userNotifications')), notification);
    }
    sendPush({ audience: 'students' }, { title, body, type });
  } catch (err) {
    console.error('Error sending notification to all:', err);
  }
};

export const sendNotificationToTeacher = async (teacherId, title, body, type, relatedId = null) => {
  if (!teacherId) return;
  if (await sendPushReliable({ userIds: [teacherId] }, { title, body, type, relatedId, inApp: true })) return;
  if (!teacherId) return;
  try {
    const notification = {
      title, body, type, relatedId,
      createdAt: serverTimestamp(),
      read: false, readAt: null
    };
    await setDoc(doc(collection(db, 'notifications', teacherId, 'userNotifications')), notification);
    sendPush({ userIds: [teacherId] }, { title, body, type });
  } catch (err) {
    console.error('Error sending notification to teacher:', err);
  }
};

export const sendExamCorrectionNotification = async (studentId, examTitle, newScore, totalPoints, oldScore, wasPending) => {
  if (!studentId) return;
  try {
    let body;
    if (wasPending) {
      body = `تم تصحيح اختبارك "${examTitle}" وحصلت على: ${newScore} من ${totalPoints}.\nيمكنك مراجعة إجاباتك الآن.`;
    } else if (newScore > oldScore) {
      const diff = newScore - oldScore;
      body = `لقد تم تصحيح إجابات الاختبار "${examTitle}".\nحصلت على: ${newScore} من ${totalPoints}.\nوحصلت على ${diff} علامة إضافية بعد التصحيح.`;
    } else if (newScore < oldScore) {
      const diff = oldScore - newScore;
      body = `تم تعديل تصحيح الاختبار "${examTitle}".\nعلامتك الجديدة: ${newScore} من ${totalPoints}.\n(تم خصم ${diff} علامة بعد التصحيح)`;
    } else {
      body = `تم تحديث تصحيح اختبار "${examTitle}".\nعلامتك: ${newScore} من ${totalPoints}.`;
    }

    // السيرفر يحفظ الجرس ويرسل الهاتف؛ إن فشل نرجع للطريقة القديمة
    if (await sendPushReliable({ userIds: [studentId] }, { title: ' تم تصحيح اختبارك', body, type: 'exam_correction', inApp: true })) return;

    const notification = {
      title: ' تم تصحيح اختبارك',
      body,
      type: 'exam_correction',
      relatedId: null,
      createdAt: serverTimestamp(),
      read: false, readAt: null
    };
    await setDoc(doc(collection(db, 'notifications', studentId, 'userNotifications')), notification);
    sendPush({ userIds: [studentId] }, { title: notification.title, body, type: 'exam_correction' });
  } catch (err) {
    console.error('Error sending exam correction notification:', err);
  }
};

export const sendExamManualCorrectionAlertToManager = async (managerId, count, examTitle, submissionDate) => {
  if (!managerId) return;
  try {
    const dateStr = submissionDate.toLocaleDateString('ar-EG');
    const timeStr = submissionDate.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

    const body = `تحية طيبة وبعد،\n\nنحيطكم علماً بأنه قد أتمّ ${count} طلاب تقديم اختبارهم الإلكتروني (${examTitle}) بنجاح، وتنتظر إجاباتهم مراجعتكم واعتماد درجاتهم النهائية عبر النظام.\n\nنرجو منكم التكرم بالدخول إلى لوحة التحكم الخاصة بكم في أقرب وقت، والانتقال إلى قسم الاختبارات لمراجعة تفاصيل إجابات الطلاب المذكورين واستكمال عملية التصحيح والاعتماد، ليتسنى للطلاب الاطلاع على نتائجهم النهائية.\n\nشاكرين لكم حسن تعاونكم وجهودكم المستمرة في متابعة سير العملية التعليمية.\n\nمع خالص التحيات،\nإدارة المنصة\nالتاريخ: ${dateStr}\nالساعة: ${timeStr}\n\n*ملاحظة: إرسال هذه الرسالة في هذا الوقت لا يعني بالضرورة أن الطلاب قد أتموا الاختبار للتو؛ فقد يكون تقديم الاختبار قد تم منذ فترة، ولكن أُرسل هذا التنبيه الآن بسبب تأخير في إرسال الإشعارات.`;

    const notification = {
      title: 'تنبيه بشأن وجود إجابات طلاب بانتظار المراجعة والاعتماد',
      body,
      type: 'exam_manual_correction_alert',
      relatedId: null,
      createdAt: serverTimestamp(),
      read: false, readAt: null
    };
    await setDoc(doc(collection(db, 'notifications', managerId, 'userNotifications')), notification);
  } catch (err) {
    console.error('Error sending manual correction alert to manager:', err);
  }
};

// =========================================================
// ✅ إشعارات مستهدفة (إعلانات المدير/المشرف/المعلم)
// =========================================================

/** جلب معرّفات جميع مديري النظام */
export const getSystemManagerIds = async () => {
  try {
    const q = query(collection(db, 'profiles'), where('role', '==', 'system_manager'));
    const snap = await getDocs(q);
    return snap.docs.map(d => d.id);
  } catch (e) {
    console.warn('getSystemManagerIds failed:', e.message);
    return [];
  }
};

/** إرسال إشعار لجميع المعلمين */
export const sendNotificationToAllTeachers = async (title, body, type, relatedId = null) => {
  if (await sendPushReliable({ audience: 'teachers' }, { title, body, type, relatedId, inApp: true })) return;
  try {
    const q = query(collection(db, 'profiles'), where('role', '==', 'teacher'));
    const snapshot = await getDocs(q);
    for (const docSnap of snapshot.docs) {
      await setDoc(doc(collection(db, 'notifications', docSnap.id, 'userNotifications')), {
        title, body, type, relatedId,
        createdAt: serverTimestamp(), read: false, readAt: null
      });
    }
    sendPush({ audience: 'teachers' }, { title, body, type });
  } catch (err) {
    console.error('Error sending to all teachers:', err);
  }
};

/** إرسال إشعار لجميع المشرفين */
export const sendNotificationToAllSupervisors = async (title, body, type, relatedId = null) => {
  if (await sendPushReliable({ audience: 'supervisors' }, { title, body, type, relatedId, inApp: true })) return;
  try {
    const q = query(collection(db, 'profiles'), where('role', '==', 'supervisor'));
    const snapshot = await getDocs(q);
    for (const docSnap of snapshot.docs) {
      await setDoc(doc(collection(db, 'notifications', docSnap.id, 'userNotifications')), {
        title, body, type, relatedId,
        createdAt: serverTimestamp(), read: false, readAt: null
      });
    }
    sendPush({ audience: 'supervisors' }, { title, body, type });
  } catch (err) {
    console.error('Error sending to all supervisors:', err);
  }
};

/** ✅ إرسال إشعار لكل مستخدمي النظام (طلاب + معلمين + مشرفين + مديرين) */
export const sendNotificationToAllUsers = async (title, body, type, relatedId = null) => {
  if (await sendPushReliable({ audience: 'all' }, { title, body, type, relatedId, inApp: true })) return;
  try {
    const roles = ['student', 'teacher', 'supervisor', 'system_manager'];
    const q = query(collection(db, 'profiles'), where('role', 'in', roles));
    const snapshot = await getDocs(q);
    for (const docSnap of snapshot.docs) {
      await setDoc(doc(collection(db, 'notifications', docSnap.id, 'userNotifications')), {
        title, body, type, relatedId,
        createdAt: serverTimestamp(), read: false, readAt: null
      });
    }
    sendPush({ audience: 'all' }, { title, body, type });
  } catch (err) {
    console.error('Error sending to all users:', err);
  }
};

/** إشعار جميع مديري النظام (يُستخدم في كل الحالات: تم الإرسال أو بانتظار المراجعة) */
export const notifySystemManagers = async (title, body, type, relatedId = null) => {
  try {
    const managerIds = await getSystemManagerIds();
    for (const id of managerIds) {
      await setDoc(doc(collection(db, 'notifications', id, 'userNotifications')), {
        title, body, type, relatedId,
        createdAt: serverTimestamp(), read: false, readAt: null
      });
    }
    if (managerIds.length) sendPush({ userIds: managerIds }, { title, body, type });
    return managerIds.length;
  } catch (err) {
    console.error('notifySystemManagers failed:', err);
    return 0;
  }
};


// =========================================================
// وصف موعد الحصة بالعربية (لإشعار "تحديد موعد حصة")
// =========================================================
const DAY_AR = {
  Sunday: 'الأحد', Monday: 'الإثنين', Tuesday: 'الثلاثاء', Wednesday: 'الأربعاء',
  Thursday: 'الخميس', Friday: 'الجمعة', Saturday: 'السبت'
};

const timeAr = (t) => {
  if (!t) return '';
  const h = Number(t.hours) || 0;
  const m = Number(t.minutes) || 0;
  const suffix = h >= 12 ? 'م' : 'ص';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
};

export const describeLessonTime = (lt) => {
  if (!lt) return '';
  const at = timeAr(lt.time);
  if (lt.type === 'once') {
    const d = new Date(lt.date);
    const dateStr = isNaN(d.getTime()) ? '' : d.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
    return `${dateStr} الساعة ${at}`.trim();
  }
  if (lt.type === 'monthly') return `يوم ${lt.monthDay} من كل شهر الساعة ${at}`;
  return `كل يوم ${DAY_AR[lt.day] || lt.day || ''} الساعة ${at}`;
};


// =========================================================
// رسائل المعلم للطالب (عامة / إنذار / تنبيه / نتيجة تعديل بيانات):
// تُرسل على واتساب بعد اعتماد المدير، وهنا نرسل للطالب إشعاراً على جهازه أيضاً.
// (لا نرسل أبداً رسائل فيها كلمات مرور أو بيانات دخول)
// =========================================================
export const pushTeacherMessageToStudent = (request) => {
  try {
    if (!request || request.targetType !== 'student' || !request.targetId) return;
    const from = request.requestedByName ? `من ${request.requestedByName}: ` : '';
    const p = request.payload || {};
    let title = '';
    let body = '';
    switch (request.type) {
      case 'general':
        title = p.subject || 'رسالة من معلمك';
        body = `${from}${p.body || ''}`;
        break;
      case 'warning':
        title = 'إنذار من معلمك';
        body = `${from}${p.description || ''}`;
        break;
      case 'notice':
        title = 'تنبيه من معلمك';
        body = `${from}${p.description || ''}`;
        break;
      case 'data_update_approval':
        title = 'تمت الموافقة على تعديل بياناتك';
        body = 'تم اعتماد طلب تعديل بياناتك.';
        break;
      case 'data_update_rejection':
        title = 'تم رفض طلب تعديل بياناتك';
        body = p.reason ? `السبب: ${p.reason}` : 'تم رفض طلب تعديل بياناتك.';
        break;
      default:
        return;
    }
    sendPush({ userIds: [request.targetId] }, { title, body: String(body).slice(0, 300), type: `teacher_${request.type}` });
  } catch (e) {
    console.warn('pushTeacherMessageToStudent failed:', e.message);
  }
};
