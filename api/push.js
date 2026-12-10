// api/push.js
// ============================================================
//  مركز الإشعارات (دالة سيرفر واحدة لكل شيء حتى لا نزيد عدد دوال Vercel):
//
//  1) POST { target, title, body, type?, url?, inApp?, relatedId? }
//        المعلم/المشرف/المدير يرسل إشعاراً (مثل السابق) — الآن على دفعات.
//  2) POST { event: "...", ... }
//        أحداث يتحقق منها السيرفر بنفسه (تعمل حتى لو كان المرسِل طالباً):
//        exam-created | exam-submitted | exam-delete | support-claimed | support-message
//  3) GET/POST ?tick=1  (مع x-cron-secret أو Authorization: Bearer CRON_SECRET)
//        المجدوِل: يكمل الطوابير الكبيرة + تذكيرات المقرئات + تنظيف.
// ============================================================
import admin from 'firebase-admin';
import {
  dispatchNotification, processQueue, cleanQueue, claimOnce
} from '../lib/push.js';
import { runAiReply } from '../lib/aiReply.js';
import { deleteMuqria, hasFreshParticipants, EMPTY_GRACE_MS } from '../lib/muqria.js';
import {
  applyCors, sendError, httpError, getCaller, isCronAuthorized, rateLimit, cleanDisplayText, isSafeDocId
} from '../lib/security.js';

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
const MAX_LEGACY_CALLS_PER_HOUR = 400;
const MAX_EVENT_CALLS_PER_HOUR = 800;
const MUQRIA_REMIND_BEFORE_MS = 10 * 60 * 1000;
const MUQRIA_MAX_MS = 8 * 60 * 60 * 1000;
const TZ = 'Asia/Amman';

const fmtDateTime = (ms) => {
  try {
    return new Intl.DateTimeFormat('ar-EG', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toISOString();
  }
};

const short = (s, n = 80) => cleanDisplayText(s, n);

/* ====================== المجدوِل ====================== */
async function runTick(db) {
  const out = { queue: null, muqria: { reminded: 0, started: 0, ended: 0 }, cleaned: 0 };

  // 1) إكمال الطوابير الكبيرة
  try { out.queue = await processQueue(db, 5000); } catch (e) { console.warn('processQueue failed:', e.message); }

  // 2) المقرئات: تذكير قبل 10 دقائق + إشعار البدء + إنهاء المنتهية
  try {
    const snap = await db.collection('muqriat').where('status', '==', 'active').limit(100).get();
    const now = Date.now();
    for (const d of snap.docs) {
      const m = d.data();
      const startAt = m.startAtMs || 0;

      // انتهت المدة القصوى → نحذف كل ما يخصها
      if (now > startAt + MUQRIA_MAX_MS) {
        await deleteMuqria(db, d.ref);
        out.muqria.ended++;
        continue;
      }

      // بدأت ودخلها أحد ثم فرغت (خرج الجميع دون إنهاء) → نحذف كل ما يخصها
      if (now >= startAt && m.everJoinedMs && now - m.everJoinedMs > EMPTY_GRACE_MS) {
        if (!(await hasFreshParticipants(d.ref, now))) {
          await deleteMuqria(db, d.ref);
          out.muqria.ended++;
          continue;
        }
      }

      if (now >= startAt) {
        if (await claimOnce(db, d.ref, 'startSentMs')) {
          await dispatchNotification(db, { userIds: [m.responsibleId] }, {
            title: 'حان موعد المقرئة',
            body: `بدأت الآن مقرئة "${m.name}". ادخل الغرفة من لوحتك.`,
            type: 'muqria_started', tag: `muqria-start-${d.id}`, relatedId: d.id
          }, { inApp: false, budgetMs: 2500 });
          out.muqria.started++;
        }
        continue;
      }

      if (startAt - now <= MUQRIA_REMIND_BEFORE_MS) {
        if (await claimOnce(db, d.ref, 'remindSentMs')) {
          const mins = Math.max(1, Math.round((startAt - now) / 60000));
          await dispatchNotification(db, { userIds: [m.responsibleId] }, {
            title: 'تذكير بمقرئة قادمة',
            body: `تبدأ مقرئة "${m.name}" بعد ${mins} دقيقة تقريباً.`,
            type: 'muqria_reminder', tag: `muqria-remind-${d.id}`, relatedId: d.id
          }, { inApp: false, budgetMs: 2500 });
          out.muqria.reminded++;
        }
      }
    }
    // مقرئات قديمة بحالة "منتهية" (من نسخة سابقة) → تُحذف
    const old = await db.collection('muqriat').where('status', '==', 'ended').limit(50).get();
    for (const d of old.docs) { await deleteMuqria(db, d.ref); out.muqria.ended++; }
  } catch (e) { console.warn('muqria tick failed:', e.message); }

  // 3) تنظيف
  try { out.cleaned = await cleanQueue(db); } catch (e) { /* ignore */ }
  return out;
}

/* ====================== الأحداث ====================== */
const getDocOrFail = async (db, col, id) => {
  if (!isSafeDocId(id)) throw httpError(400, 'bad-request', 'معرّف غير صالح');
  const s = await db.collection(col).doc(id).get();
  if (!s.exists) throw httpError(404, 'not-found', 'غير موجود');
  return s;
};

async function eventExamCreated(db, me, body) {
  const examSnap = await getDocOrFail(db, 'exams', body.examId);
  const exam = examSnap.data();
  const isOwner = exam.teacherId === me.id || exam.teacherId === me.uid;
  if (!isOwner && !['system_manager', 'supervisor'].includes(me.role)) throw httpError(403, 'forbidden', 'غير مصرح');
  if (!Array.isArray(exam.classIds) || exam.classIds.length === 0) return { ok: true, skipped: true };
  if (!(await claimOnce(db, examSnap.ref, 'pushCreatedMs'))) return { ok: true, duplicate: true };

  let when = '';
  if (exam.startTime) {
    const t = new Date(exam.startTime).getTime();
    if (!isNaN(t) && t > Date.now()) when = `\nيبدأ: ${fmtDateTime(t)}`;
  }
  const r = await dispatchNotification(db, { classIds: exam.classIds }, {
    title: 'اختبار جديد',
    body: `تمت إضافة اختبار "${short(exam.title, 80)}" لشعبتك.${when}`,
    type: 'exam_created', relatedId: examSnap.id, tag: `exam-created-${examSnap.id}`
  }, { inApp: false });
  return { ok: true, ...r };
}

async function eventExamSubmitted(db, me, body) {
  const resSnap = await getDocOrFail(db, 'examResults', body.resultId);
  const result = resSnap.data();
  if (me.role !== 'student' || (result.studentId !== me.id && result.studentId !== me.uid)) {
    throw httpError(403, 'forbidden', 'غير مصرح');
  }
  if (!(await claimOnce(db, resSnap.ref, 'pushSubmitMs'))) return { ok: true, duplicate: true };
  const examSnap = await getDocOrFail(db, 'exams', result.examId);
  const exam = examSnap.data();

  // للمعلم صاحب الاختبار (الإشعار يُستبدل بنفس العلامة حتى لا يزدحم الهاتف)
  if (exam.teacherId) {
    await dispatchNotification(db, { userIds: [exam.teacherId] }, {
      title: 'تقديم اختبار',
      body: `قدّم الطالب ${short(result.studentName, 40)} اختبار "${short(exam.title, 80)}".`,
      type: 'exam_submitted', relatedId: examSnap.id, tag: `exam-submit-${examSnap.id}`
    }, { inApp: false, budgetMs: 3000 });
  }

  // للمدير: عند تراكم إجابات تحتاج تصحيحاً يدوياً (كل 5)
  if ((exam.correctionMode || '') === 'manual' || result.correctionStatus === 'pending_correction') {
    const pend = await db.collection('examResults')
      .where('examId', '==', examSnap.id).where('correctionStatus', '==', 'pending_correction').get();
    if (pend.size > 0 && pend.size % 5 === 0) {
      await dispatchNotification(db, { audience: 'managers' }, {
        title: 'إجابات بانتظار الاعتماد',
        body: `${pend.size} طلاب أنهوا اختبار "${short(exam.title, 80)}" وتنتظر إجاباتهم المراجعة.`,
        type: 'exam_manual_correction_alert', tag: `exam-manual-${examSnap.id}`
      }, { inApp: false, budgetMs: 3000 });
    }
  }
  return { ok: true };
}

async function eventSupportCreated() {
  // لا نرسل إشعاراً لكل المشرفين عند فتح تذكرة جديدة؛ الإشعارات تصل للمشرف الذي يستلمها فقط.
  return { ok: true, skipped: true };
}

async function eventSupportClaimed(db, me, body) {
  const tSnap = await getDocOrFail(db, 'supportTickets', body.ticketId);
  const t = tSnap.data();
  const isAssignee = t.assignedSupervisorId === me.id;
  if (!isAssignee && me.role !== 'system_manager') throw httpError(403, 'forbidden', 'غير مصرح');
  if (!(await claimOnce(db, tSnap.ref, 'pushClaimedMs'))) return { ok: true, duplicate: true };
  if (t.studentId) {
    await dispatchNotification(db, { userIds: [t.studentId] }, {
      title: 'تم استلام تذكرتك',
      body: `استلم ${short(t.assignedSupervisorName || 'أحد المشرفين', 40)} تذكرة الدعم الفني الخاصة بك وسيرد عليك قريباً.`,
      type: 'support_claimed', tag: `support-${tSnap.id}`, relatedId: tSnap.id
    }, { inApp: false, budgetMs: 3000 });
  }
  return { ok: true };
}

async function eventSupportMessage(db, me, body) {
  const tSnap = await getDocOrFail(db, 'supportTickets', body.ticketId);
  const t = tSnap.data();
  const msgs = Array.isArray(t.messages) ? t.messages : [];
  const last = msgs[msgs.length - 1];
  if (!last || last.senderId !== me.id) throw httpError(403, 'forbidden', 'غير مصرح');
  if (Date.now() - new Date(last.createdAt).getTime() > 2 * 60 * 1000) return { ok: true, stale: true };

  const fromStudent = me.id === t.studentId || t.studentId === me.uid;
  const fromStaff = ['supervisor', 'system_manager'].includes(me.role);
  let toId = null;
  let title = '';
  if (fromStaff && !fromStudent) { toId = t.studentId; title = 'رد جديد من الدعم الفني'; }
  else if (fromStudent) { toId = t.assignedSupervisorId; title = 'رسالة جديدة من الطالب'; }
  if (!toId) return { ok: true, skipped: true };

  // رسالة الطالب تصل للمشرف فقط إذا كان الدعم الفني ضمن صلاحياته
  if (fromStudent) {
    const supSnap = await db.collection('profiles').doc(toId).get();
    const sup = supSnap.exists ? supSnap.data() : null;
    if (!sup || (sup.permissions && sup.permissions.support === false)) return { ok: true, skipped: true };
  }

  // رسالة واحدة كل 20 ثانية لكل تذكرة واتجاه (حتى لا نغرق الهاتف)
  if (await rateLimit(db, `supmsg_${tSnap.id}_${fromStaff ? 's' : 'u'}`, 1, 20)) return { ok: true, throttled: true };

  await dispatchNotification(db, { userIds: [toId] }, {
    title,
    body: short(last.text, 120),
    type: 'support_message', tag: `support-${tSnap.id}`, relatedId: tSnap.id
  }, { inApp: false, budgetMs: 3000 });
  return { ok: true };
}

async function eventExamDelete(db, me, body) {
  if (!isSafeDocId(body.examId)) throw httpError(400, 'bad-request', 'معرّف غير صالح');
  const examId = body.examId;
  const ref = db.collection('exams').doc(examId);
  const snap = await ref.get();
  const isStaff = ['teacher', 'supervisor', 'system_manager'].includes(me.role);
  if (!isStaff) throw httpError(403, 'forbidden', 'غير مصرح');
  if (snap.exists) {
    const exam = snap.data();
    const owner = exam.teacherId === me.id || exam.teacherId === me.uid;
    if (!owner && me.role === 'teacher') throw httpError(403, 'forbidden', 'ليس اختبارك');
  }

  const delAll = async (docs) => {
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  };
  const out = { results: 0, notifications: 0 };

  // 1) كل نتائج الطلاب وإجاباتهم
  const res = await db.collection('examResults').where('examId', '==', examId).get();
  await delAll(res.docs);
  out.results = res.size;

  // 2) كل الإشعارات المخزنة المرتبطة بهذا الاختبار (عند الطلاب والمدير)
  try {
    for (let round = 0; round < 25; round++) {
      const n = await db.collectionGroup('userNotifications').where('relatedId', '==', examId).limit(400).get();
      if (n.empty) break;
      await delAll(n.docs);
      out.notifications += n.size;
      if (n.size < 400) break;
    }
  } catch (e) {
    console.warn('exam notifications cleanup skipped:', e.message);
  }

  // 3) الاختبار نفسه
  if (snap.exists) await ref.delete();
  return { ok: true, ...out };
}

async function eventSupportAiReply(db, me, body) {
  const tSnap = await getDocOrFail(db, 'supportTickets', body.ticketId);
  const t = tSnap.data();
  // فقط صاحب التذكرة يطلب رد سند
  if (t.studentId !== me.id && t.studentId !== me.uid) throw httpError(403, 'forbidden', 'غير مصرح');
  // رسالة النظام (بعد رفض الطالب إغلاق التذكرة) نصها ثابت من السيرفر ولا نقبله من المتصفح
  const systemMessage = body.suppressEndTag === true
    ? '[رسالة نظام] الطالب رفض إغلاق التذكرة التي طلبتَ إغلاقها ويريد متابعة المساعدة. اكتب له رسالة قصيرة تعتذر فيها بلطف وتسأله عمّا يحتاجه بالتحديد ليتابع معه.'
    : null;
  // عند الإرسال: يصل هذا الطلب مع طلب حفظ الرسالة في نفس اللحظة، فننتظر (حتى 6 ثوانٍ) ظهور رسالة الطالب
  if (typeof body.afterText === 'string' && body.afterText.trim()) {
    const want = body.afterText.trim();
    let landed = false;
    for (let i = 0; i < 15 && !landed; i++) {
      const cur = (await tSnap.ref.get()).data() || {};
      const arr = Array.isArray(cur.messages) ? cur.messages : [];
      const last = arr[arr.length - 1];
      landed = !!last && last.senderId === cur.studentId && String(last.text || '').trim() === want;
      if (!landed) await new Promise((r) => setTimeout(r, 400));
    }
    if (!landed) return { ok: true, skipped: 'message-not-found' };
  }
  const r = await runAiReply(db, tSnap.id, { systemMessage, onlyIfUnassigned: body.onlyIfUnassigned === true });
  return { ok: true, ...r };
}

async function eventSupportNotSolved(db, me, body) {
  const tSnap = await getDocOrFail(db, 'supportTickets', body.ticketId);
  const t = tSnap.data();
  if (t.studentId !== me.id && t.studentId !== me.uid) throw httpError(403, 'forbidden', 'غير مصرح');
  if (await rateLimit(db, `supnotsolved_${tSnap.id}`, 1, 60)) return { ok: true, throttled: true };

  // من يستلم الإشعار؟ المشرف المسؤول، أو المدير إن كانت تذكرة مدير، أو المشرفون أصحاب صلاحية الدعم
  let target;
  if (t.assignedSupervisorId) {
    target = { userIds: [t.assignedSupervisorId] };
  } else if (t.requiresManager === true) {
    target = { audience: 'managers' };
  } else {
    const sup = await db.collection('profiles').where('role', '==', 'supervisor').get();
    const ids = sup.docs.filter((d) => !(d.data().permissions && d.data().permissions.support === false)).map((d) => d.id);
    if (ids.length === 0) return { ok: true, skipped: 'no-supervisors' };
    target = { userIds: ids.slice(0, 500) };
  }
  await dispatchNotification(db, target, {
    title: 'الطالب رفض إنهاء التذكرة',
    body: `${short(t.studentName, 40)} لم تُحلّ مشكلته ويريد متابعة المحادثة.`,
    type: 'support_not_solved', tag: `support-nosolve-${tSnap.id}`, relatedId: tSnap.id
  }, { inApp: false, budgetMs: 3000 });
  return { ok: true };
}

// ---- حذف تذكرة من السيرفر + إنقاص عدّاد تذاكر المشرف ----
async function deleteTicketServer(db, ref) {
  let supervisorId = null;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    supervisorId = snap.data().assignedSupervisorId || null;
    tx.delete(ref);
  });
  if (supervisorId) {
    const supRef = db.collection('profiles').doc(supervisorId);
    await db.runTransaction(async (tx) => {
      const s = await tx.get(supRef);
      if (s.exists) tx.update(supRef, { activeTicketCount: Math.max(0, (s.data().activeTicketCount || 0) - 1) });
    }).catch((e) => console.warn('decrement active count failed:', e.message));
  }
}

// ---- إرسال رسالة في التذكرة (يعمل حتى لو أغلق المستخدم الصفحة مباشرة بعد الإرسال) ----
async function eventSupportSend(db, me, body) {
  const tSnap = await getDocOrFail(db, 'supportTickets', body.ticketId);
  const t = tSnap.data();
  const isOwner = t.studentId === me.id || t.studentId === me.uid;
  const isStaff = ['supervisor', 'system_manager'].includes(me.role);
  if (!isOwner && !isStaff) throw httpError(403, 'forbidden', 'غير مصرح');

  const text = String(body.text || '').trim().slice(0, 3000);
  if (!text) throw httpError(400, 'bad-request', 'الرسالة فارغة');
  if (t.status === 'supervisor_ended') throw httpError(409, 'paused', 'الدردشة متوقفة بانتظار قرار صاحب التذكرة');
  if (t.status === 'reported') throw httpError(409, 'reported', 'المحادثة محوّلة إلى قسم المراجعة — لا يمكن إرسال رسائل');

  const message = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    senderId: me.id,
    senderName: me.name,
    senderRole: me.role,
    text,
    createdAt: new Date().toISOString()
  };
  const updates = {
    messages: admin.firestore.FieldValue.arrayUnion(message),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    lastMessage: text,
    unreadForStudent: isStaff,
    unreadForSupervisor: !isStaff
  };
  const dr = t.deleteRequest;
  if (dr && ['pending', 'both_approved'].includes(dr.status)) {
    updates.deleteRequest = {
      ...dr,
      status: 'cancelled',
      cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
      cancelledReason: 'رسالة جديدة أثناء طلب الحذف'
    };
  }
  await tSnap.ref.update(updates);

  // إشعار الطرف الآخر
  try { await eventSupportMessage(db, me, { ticketId: tSnap.id }); } catch (e) { console.warn('support send notify failed:', e.message); }
  return { ok: true, messageId: message.id };
}

// ---- تقييم الطالب للتذكرة: كل الكتابات (التذكرة + إحصاءات المشرف + الحذف عند 5 نجوم) من السيرفر ----
async function eventSupportRate(db, me, body) {
  const tSnap = await getDocOrFail(db, 'supportTickets', body.ticketId);
  const t = tSnap.data();
  if (t.studentId !== me.id && t.studentId !== me.uid) throw httpError(403, 'forbidden', 'غير مصرح');

  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw httpError(400, 'bad-request', 'التقييم غير صالح');
  if (t.rating || ['rated_full', 'rated_low', 'reported'].includes(t.status)) {
    return { ok: true, duplicate: true, status: t.status };
  }

  const isFull = rating === 5;
  const status = isFull ? 'rated_full' : 'rated_low';
  const hadHuman = !!t.assignedSupervisorId;
  const ratedAgainstAi = !isFull && !hadHuman;

  await tSnap.ref.update({
    rating,
    ratingCategory: body.category ? cleanDisplayText(body.category, 60) : null,
    ratingReason: body.reason ? cleanDisplayText(body.reason, 1000) : null,
    ratedAt: admin.firestore.FieldValue.serverTimestamp(),
    status,
    closedAt: isFull ? admin.firestore.FieldValue.serverTimestamp() : null,
    ratedAgainstAi,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // تقييم المشرف البشري
  if (!ratedAgainstAi && t.assignedSupervisorId) {
    const supRef = db.collection('profiles').doc(t.assignedSupervisorId);
    await db.runTransaction(async (tx) => {
      const s = await tx.get(supRef);
      if (!s.exists) return;
      const d = s.data();
      const count = d.ratingCount || 0;
      const avg = d.ratingAverage || 0;
      const newCount = count + 1;
      tx.update(supRef, {
        ratingCount: newCount,
        ratingAverage: Math.round((((avg * count) + rating) / newCount) * 100) / 100
      });
    }).catch((e) => console.warn('supervisor rating update failed:', e.message));
  }

  // 5 نجوم: تُحذف التذكرة (التقييم السلبي يبقى للمدير)
  if (isFull) await deleteTicketServer(db, tSnap.ref);
  return { ok: true, status };
}

// ---- حذف تذكرة (فقط في الحالات المسموحة: المدير، أو موافقة الطرفين على الحذف، أو تقييم 5 نجوم من صاحبها) ----
async function eventSupportDelete(db, me, body) {
  if (!isSafeDocId(body.ticketId)) throw httpError(400, 'bad-request', 'معرّف غير صالح');
  const ref = db.collection('supportTickets').doc(body.ticketId);
  const snap = await ref.get();
  if (!snap.exists) return { ok: true, deleted: false };
  const t = snap.data();
  const isOwner = t.studentId === me.id || t.studentId === me.uid;
  const isStaff = ['supervisor', 'system_manager'].includes(me.role);
  const allowed =
    me.role === 'system_manager' ||
    (isOwner && t.rating === 5) ||
    (t.deleteRequest && t.deleteRequest.status === 'both_approved' && (isOwner || isStaff));
  if (!allowed) throw httpError(403, 'forbidden', 'غير مصرح بحذف هذه التذكرة');
  await deleteTicketServer(db, ref);
  return { ok: true, deleted: true };
}

const EVENTS = {
  'support-send': eventSupportSend,
  'support-rate': eventSupportRate,
  'support-delete': eventSupportDelete,
  'support-not-solved': eventSupportNotSolved,
  'support-ai-reply': eventSupportAiReply,
  'exam-delete': eventExamDelete,
  'exam-created': eventExamCreated,
  'exam-submitted': eventExamSubmitted,
  'support-created': eventSupportCreated,
  'support-claimed': eventSupportClaimed,
  'support-message': eventSupportMessage
};

/* ====================== المعالج ====================== */
export default async function handler(req, res) {
  if (applyCors(req, res, { methods: 'GET, POST, OPTIONS' })) return;
  res.setHeader('Cache-Control', 'no-store');

  try {
    if (!admin.apps.length) return res.status(500).json({ error: 'الخادم غير مهيأ' });
    const db = admin.firestore();
    const body = (req.body && typeof req.body === 'object') ? req.body : {};

    // ---- المجدوِل ----
    const isTick = (req.query && req.query.tick) || body.action === 'tick';
    if (isTick) {
      if (!isCronAuthorized(req)) return res.status(401).json({ error: 'غير مصرح' });
      const out = await runTick(db);
      return res.status(200).json({ ok: true, ...out });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { profileDoc, profile } = await getCaller(req, db);
    const me = {
      id: profileDoc.id,
      uid: profile.uid,
      role: profile.role,
      name: profile.name || profile.nickname || profile.username || 'مستخدم'
    };

    // ---- أحداث يتحقق منها السيرفر ----
    if (body.event) {
      const fn = EVENTS[body.event];
      if (!fn) throw httpError(400, 'bad-event', 'حدث غير معروف');
      if (await rateLimit(db, `pushev_${me.id}`, MAX_EVENT_CALLS_PER_HOUR, 3600)) {
        return res.status(429).json({ error: 'طلبات كثيرة' });
      }
      const result = await fn(db, me, body);
      return res.status(200).json(result);
    }

    // ---- الإرسال العام (معلم/مشرف/مدير) ----
    if (!ALLOWED_ROLES.includes(me.role)) throw httpError(403, 'forbidden', 'غير مصرح');
    if (await rateLimit(db, `push_${me.id}`, MAX_LEGACY_CALLS_PER_HOUR, 3600)) {
      return res.status(429).json({ error: 'تجاوزت الحد المسموح من الإشعارات بالساعة' });
    }

    const { target, title, body: text, type, url, inApp, relatedId } = body;
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      return res.status(400).json({ error: 'target مطلوب' });
    }
    if (!title && !text) return res.status(400).json({ error: 'العنوان أو النص مطلوب' });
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

    const result = await dispatchNotification(db, safeTarget, {
      title: String(title ?? ''),
      body: String(text ?? ''),
      type: safeType,
      url: typeof url === 'string' ? url : '/',
      relatedId: typeof relatedId === 'string' ? relatedId : null
    }, { inApp: inApp === true });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    return sendError(res, err, 'تعذر إرسال الإشعار.');
  }
}
