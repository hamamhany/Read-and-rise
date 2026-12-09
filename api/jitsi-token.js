// api/jitsi-token.js
// نقطة واحدة تتولى كل ما يخص الحصص المباشرة (حتى لا نزيد عدد دوال Vercel):
//   action = "join"      → يعطي الطالب/المعلم تذكرة دخول (JWT) لغرفة الشعبة
//   action = "start"     → المعلم يفتح حصة لشعبته
//   action = "end"       → المعلم ينهي الحصة
//   action = "ping"      → نبضة المعلم
//   action = "heartbeat" → نبضة الطالب
//   action = "release"   → تحرير جهاز الطالب
//   action = "get-invite-code" → المعلم يجلب رقم الدعوة (6 أرقام)
//   action = "guest-request"   → ضيف يطلب الدخول برقم الحصة + اسمه (بدون توكن)
//   action = "guest-status"    → الضيف يتابع حالة طلبه (بدون توكن)
//   action = "guest-join"      → الضيف المقبول يستلم JWT مقيد (بدون توكن)
//   action = "guest-list"      → المعلم يستعلم عن طلبات الضيوف المعلقة
//   action = "guest-respond"   → المعلم يوافق أو يرفض طلب ضيف
//   --- المقرئات ---
//   action = "muqria-lookup"     → المشرف يبحث عن المسؤول (رقم تسلسلي / اسم مستخدم)
//   action = "muqria-create"     → المشرف ينشئ مقرئة
//   action = "muqria-mine"       → مقرئاتي (كمسؤول) + ما أنشأته
//   action = "muqria-join"       → المسؤول يدخل غرفته (مشرف للغرفة)
//   action = "muqria-ping"       → نبضة المسؤول (يثبت حضوره في الغرفة)
//   action = "muqria-end"        → إنهاء مقرئة
//   action = "muqria-guest-join" → المشارك يدخل برمز من 8 أرقام + اسمه (بدون حساب)
//   action = "muqria-status"     → المشارك يتابع هل المقرئة ما زالت قائمة
import admin from 'firebase-admin';
import crypto from 'crypto';
import { applyCors, clientIp, rateLimit, sendError, cleanDisplayText, safeEqual, toLatinDigits } from '../lib/security.js';
import { dispatchNotification } from '../lib/push.js';
import { deleteMuqria, deleteMuqriaIfEmpty } from '../lib/muqria.js';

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

// ============ إعدادات ============
const MODERATOR_ROLES = ['teacher'];
const VIEWER_ROLES = ['system_manager'];
const LIVE_COLLECTION = 'liveSessions';
const DEVICE_COLLECTION = 'deviceSessions';
const GUEST_COLLECTION = 'guestRequests';

const VISIBLE_STALE_MS = 5 * 60 * 1000;
const ABANDONED_MS = 15 * 60 * 1000;
const DEVICE_TTL_MS = 75 * 1000;
const JWT_LIFETIME_SEC = 60 * 60 * 6;

const AVATAR_FILES = {
  student: 'Image student.png',
  teacher: 'Image teacher.png',
  supervisor: 'Image teacher.png',
  system_manager: 'Image boss.png'
};
const GUEST_AVATAR_FILE = 'Intruder.png';

const DEVICE_CONFLICT_MESSAGE =
  'لقد قمت بالانضمام من جهاز آخر. لا يُسمح بالانضمام من أكثر من جهاز لنفس الحساب، يجب الخروج أولاً من الحساب الآخر.';
// ==================================

const fail = (status, code, message) => {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  e.isHttp = true;
  return e;
};

const b64url = (input) =>
  Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

function signJwt(payload, secret) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${data}.${sig}`;
}

const validClassId = (id) =>
  typeof id === 'string' && id.length > 0 && id.length <= 128 && !id.includes('/');

const validDeviceId = (id) =>
  typeof id === 'string' && id.length >= 8 && id.length <= 100;

function getOrigin(req) {
  if (process.env.APP_ORIGIN) return String(process.env.APP_ORIGIN).replace(/\/+$/, '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function getAvatarUrl(req, role) {
  const file = AVATAR_FILES[role];
  const origin = getOrigin(req);
  if (!file || !origin) return '';
  return `${origin}/images/${encodeURIComponent(file)}`;
}

async function getCaller(db, req, { needProfile = true } = {}) {
  const idToken = (req.headers.authorization || '').replace('Bearer ', '').trim();
  if (!idToken) throw fail(401, 'unauthorized', 'غير مصرح');
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(idToken);
  } catch (e) {
    throw fail(401, 'unauthorized', 'انتهت صلاحية الجلسة، أعد تسجيل الدخول.');
  }
  if (!needProfile) return { decoded };

  const q = await db.collection('profiles').where('uid', '==', decoded.uid).limit(1).get();
  if (q.empty) throw fail(403, 'no-profile', 'الملف الشخصي غير موجود');
  const profileDoc = q.docs[0];
  return { decoded, profileDoc, profile: profileDoc.data() };
}

async function cleanupDevices(db, classId) {
  try {
    const snap = await db.collection(DEVICE_COLLECTION).where('classId', '==', classId).get();
    if (snap.empty) return;
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (e) {
    console.warn('cleanupDevices failed:', e.message);
  }
}

async function cleanupGuestRequests(db, classId) {
  try {
    const snap = await db.collection(GUEST_COLLECTION).where('classId', '==', classId).get();
    if (snap.empty) return;
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (e) {
    console.warn('cleanupGuestRequests failed:', e.message);
  }
}

// ======================= الإجراءات =======================

async function actionStart(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  if (profile.role !== 'teacher') throw fail(403, 'forbidden', 'فتح الحصة للمعلم فقط.');
  const { classId } = body;
  if (!validClassId(classId)) throw fail(400, 'bad-request', 'classId مطلوب');

  const classSnap = await db.collection('classes').doc(classId).get();
  if (!classSnap.exists) throw fail(404, 'no-class', 'الشعبة غير موجودة.');
  const cls = classSnap.data();
  if (cls.teacherId !== profileDoc.id) throw fail(403, 'forbidden', 'هذه الشعبة ليست من شعبك.');

  const sessionRef = db.collection(LIVE_COLLECTION).doc(classId);
  let startedNew = false;
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(sessionRef);
    const now = Date.now();
    const old = snap.exists ? snap.data() : null;

    if (old && old.active && old.teacherId === profileDoc.id && now - (old.lastPingMs || 0) < ABANDONED_MS) {
      tx.update(sessionRef, { lastPingMs: now });
      return { ...old, lastPingMs: now };
    }

    startedNew = true;
    const sessionNumber = ((old && old.sessionNumber) || 0) + 1;
    const roomName = `rr-${classId.toLowerCase()}-s${sessionNumber}`;
    const data = {
      classId,
      className: cls.name || '',
      active: true,
      sessionNumber,
      roomName,
      teacherId: profileDoc.id,
      teacherName: profile.name || profile.username || '',
      startedAtMs: now,
      lastPingMs: now,
      endedAtMs: null,
      inviteCode: null,
      joinCounter: 0,
      joinOrder: {},
      startedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    tx.set(sessionRef, data);
    return data;
  });

  if (startedNew) {
    await cleanupDevices(db, classId);
    await cleanupGuestRequests(db, classId);
    // إشعار الطلاب (جرس + هاتف) ببدء الحصة — لا يعطّل فتح الحصة لو فشل
    try {
      await dispatchNotification(db, { classIds: [classId] }, {
        title: 'بدأت الحصة الآن',
        body: `بدأت حصة ${cls.name || 'شعبتك'} مع ${profile.name || profile.nickname || 'المعلم'}. ادخل الآن.`,
        type: 'class_started', tag: `class-start-${classId}`, relatedId: classId
      }, { inApp: false, budgetMs: 3000 });
    } catch (e) {
      console.warn('class start notification failed:', e.message);
    }
  }
  return { ok: true, sessionNumber: result.sessionNumber, roomName: result.roomName };
}

async function actionEnd(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  if (profile.role !== 'teacher') throw fail(403, 'forbidden', 'إنهاء الحصة للمعلم فقط.');
  const { classId } = body;
  if (!validClassId(classId)) throw fail(400, 'bad-request', 'classId مطلوب');

  const sessionRef = db.collection(LIVE_COLLECTION).doc(classId);
  const snap = await sessionRef.get();
  if (!snap.exists) return { ok: true, ended: false };
  if (snap.data().teacherId !== profileDoc.id) throw fail(403, 'forbidden', 'هذه الحصة ليست حصتك.');

  await sessionRef.update({
    active: false,
    endedAtMs: Date.now(),
    endedAt: admin.firestore.FieldValue.serverTimestamp()
  });
  await cleanupDevices(db, classId);
  await cleanupGuestRequests(db, classId);
  return { ok: true, ended: true };
}

async function actionPing(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  if (profile.role !== 'teacher') throw fail(403, 'forbidden', 'غير مسموح');
  const { classId } = body;
  if (!validClassId(classId)) throw fail(400, 'bad-request', 'classId مطلوب');

  const sessionRef = db.collection(LIVE_COLLECTION).doc(classId);
  const snap = await sessionRef.get();
  if (!snap.exists) return { ok: true, active: false };
  const s = snap.data();
  if (s.teacherId !== profileDoc.id) throw fail(403, 'forbidden', 'هذه الحصة ليست حصتك.');
  if (!s.active) return { ok: true, active: false };
  await sessionRef.update({ lastPingMs: Date.now() });
  return { ok: true, active: true, sessionNumber: s.sessionNumber };
}

async function actionHeartbeat(db, req, body) {
  const { decoded } = await getCaller(db, req, { needProfile: false });
  const { classId, deviceId } = body;
  if (!validDeviceId(deviceId)) throw fail(400, 'bad-request', 'deviceId مطلوب');

  const devRef = db.collection(DEVICE_COLLECTION).doc(decoded.uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(devRef);
    const now = Date.now();
    if (snap.exists) {
      const d = snap.data();
      if (d.deviceId !== deviceId && now - (d.lastSeenMs || 0) < DEVICE_TTL_MS) {
        throw fail(409, 'device-conflict', DEVICE_CONFLICT_MESSAGE);
      }
      tx.update(devRef, { deviceId, lastSeenMs: now });
    } else {
      tx.set(devRef, {
        deviceId,
        classId: validClassId(classId) ? classId : '',
        lastSeenMs: now,
        role: 'student'
      });
    }
  });
  return { ok: true };
}

async function actionRelease(db, req, body) {
  const { decoded } = await getCaller(db, req, { needProfile: false });
  const { deviceId } = body;
  if (!validDeviceId(deviceId)) return { ok: true };
  const devRef = db.collection(DEVICE_COLLECTION).doc(decoded.uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(devRef);
    if (snap.exists && snap.data().deviceId === deviceId) tx.delete(devRef);
  });
  return { ok: true };
}

async function actionJoin(db, req, body) {
  const appId = process.env.JITSI_APP_ID;
  const appSecret = process.env.JITSI_APP_SECRET;
  const domain = process.env.JITSI_DOMAIN || 'meet.194.146.38.131.sslip.io';
  if (!appId || !appSecret) throw fail(500, 'config', 'إعدادات Jitsi غير مكتملة');

  const { decoded, profileDoc, profile } = await getCaller(db, req);
  const { classId, deviceId } = body;
  if (!validClassId(classId)) throw fail(400, 'bad-request', 'classId مطلوب');

  const sessionSnap = await db.collection(LIVE_COLLECTION).doc(classId).get();
  const session = sessionSnap.exists ? sessionSnap.data() : null;
  if (!session || !session.active) {
    throw fail(409, 'no-session', 'لا توجد حصة مفتوحة لهذه الشعبة حالياً.');
  }

  const role = profile.role;
  const isModerator = MODERATOR_ROLES.includes(role);
  const isStudent = role === 'student';

  if (isModerator) {
    if (session.teacherId !== profileDoc.id) throw fail(403, 'forbidden', 'هذه الحصة ليست حصتك.');
  } else if (isStudent) {
    if (profile.isFrozen) throw fail(403, 'frozen', 'حسابك مجمّد، لا يمكنك دخول الحصة.');
    if (!Array.isArray(profile.classIds) || !profile.classIds.includes(classId)) {
      throw fail(403, 'not-in-class', 'أنت غير مسجّل في هذه الشعبة.');
    }
    if (Date.now() - (session.lastPingMs || 0) > VISIBLE_STALE_MS) {
      throw fail(409, 'no-session', 'لا توجد حصة مفتوحة لهذه الشعبة حالياً.');
    }
  } else if (!VIEWER_ROLES.includes(role)) {
    throw fail(403, 'forbidden', 'غير مسموح لهذا الحساب بدخول الحصة.');
  }

  let deviceTracked = false;
  {
    if (!validDeviceId(deviceId)) throw fail(400, 'bad-request', 'deviceId مطلوب');
    const devRef = db.collection(DEVICE_COLLECTION).doc(decoded.uid);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(devRef);
      const now = Date.now();
      if (snap.exists) {
        const d = snap.data();
        if (d.deviceId !== deviceId && now - (d.lastSeenMs || 0) < DEVICE_TTL_MS) {
          throw fail(409, 'device-conflict', DEVICE_CONFLICT_MESSAGE);
        }
      }
      tx.set(devRef, {
        deviceId,
        classId,
        profileId: profileDoc.id,
        role,
        lastSeenMs: now
      });
    });
    deviceTracked = true;
  }

  // ترتيب الدخول داخل هذه الحصة: الأول يأخذ 1، ومن يعيد الدخول يحتفظ برقمه
  // المدير (VIEWER_ROLES) لا يُرقَّم ولا يستهلك رقماً
  const numbered = !VIEWER_ROLES.includes(role);
  const sessionRef = db.collection(LIVE_COLLECTION).doc(classId);
  const joinNumber = !numbered ? null : await db.runTransaction(async (tx) => {
    const snap = await tx.get(sessionRef);
    const d = snap.exists ? snap.data() : {};
    const existing = d.joinOrder && d.joinOrder[profileDoc.id];
    if (existing) return existing;
    const n = (d.joinCounter || 0) + 1;
    tx.update(
      sessionRef,
      'joinCounter', n,
      new admin.firestore.FieldPath('joinOrder', profileDoc.id), n
    );
    return n;
  });

  const baseName = profile.name || profile.username || 'مشارك';
  // الرقم في بداية الاسم (بخانتين) ليظهر بجانب الاسم ويرتّب القوائم حسب الدخول
  const name = numbered ? `${String(joinNumber).padStart(2, '0')} - ${baseName}` : baseName;
  const roomName = String(session.roomName || '').toLowerCase();
  const avatar = getAvatarUrl(req, role);
  const nowSec = Math.floor(Date.now() / 1000);

  const user = {
    id: profileDoc.id,
    name,
    moderator: isModerator,
    affiliation: isModerator ? 'owner' : 'member'
  };
  if (avatar) user.avatar = avatar;

  const payload = {
    aud: appId,
    iss: appId,
    sub: domain,
    room: roomName,
    nbf: nowSec - 10,
    exp: nowSec + JWT_LIFETIME_SEC,
    context: { user }
  };

  return {
    jwt: signJwt(payload, appSecret),
    name,
    moderator: isModerator,
    roomName,
    avatar,
    className: session.className || '',
    sessionNumber: session.sessionNumber,
    joinNumber,
    deviceTracked
  };
}

// ======================= الضيوف =======================

function generateInviteCode() {
  return String(crypto.randomInt(100000, 1000000));
}

async function generateUniqueInviteCode(db) {
  for (let i = 0; i < 10; i++) {
    const code = generateInviteCode();
    const existing = await db.collection(LIVE_COLLECTION)
      .where('inviteCode', '==', code).limit(5).get();
    const hasActive = existing.docs.some((d) => d.data().active === true);
    if (!hasActive) return code;
  }
  throw fail(500, 'server-error', 'تعذر توليد رقم الدعوة، حاول مرة أخرى.');
}

async function actionGetInviteCode(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  if (profile.role !== 'teacher') throw fail(403, 'forbidden', 'غير مسموح');
  const { classId } = body;
  if (!validClassId(classId)) throw fail(400, 'bad-request', 'classId مطلوب');

  const ref = db.collection(LIVE_COLLECTION).doc(classId);
  const snap = await ref.get();
  if (!snap.exists || !snap.data().active) throw fail(409, 'no-session', 'لا توجد حصة مفتوحة');
  if (snap.data().teacherId !== profileDoc.id) throw fail(403, 'forbidden', 'هذه الحصة ليست حصتك');

  if (snap.data().inviteCode) return { ok: true, inviteCode: snap.data().inviteCode };
  const code = await generateUniqueInviteCode(db);
  await ref.update({ inviteCode: code });
  return { ok: true, inviteCode: code };
}

const GUEST_MAX_PENDING_PER_CLASS = 25;

// حدود الطلبات للضيوف (حماية من تخمين أرقام الحصص ومن إغراق المعلم بالطلبات)
async function limitGuest(db, req, kind, max, windowSec) {
  if (await rateLimit(db, `guest_${kind}_${clientIp(req)}`, max, windowSec)) {
    throw fail(429, 'rate-limited', 'محاولات كثيرة. يرجى الانتظار قليلاً ثم المحاولة مجدداً.');
  }
}

async function actionGuestRequest(db, req, body) {
  await limitGuest(db, req, 'req', 20, 3600);
  const inviteCode = String(body.inviteCode || '').trim();
  const rawName = cleanDisplayText(body.name, 50);
  if (!inviteCode || inviteCode.length < 4 || inviteCode.length > 20) {
    throw fail(400, 'bad-request', 'رقم الحصة مطلوب');
  }
  if (!rawName || rawName.length < 2 || rawName.length > 50) {
    throw fail(400, 'bad-request', 'الاسم مطلوب (حرفان على الأقل)');
  }

  const sessionSnap = await db.collection(LIVE_COLLECTION)
    .where('inviteCode', '==', inviteCode).limit(5).get();
  const activeDocs = sessionSnap.docs.filter((d) => d.data().active === true);
  if (activeDocs.length === 0) {
    // محاولة برقم خاطئ: نُشدّد الحد حتى لا يمكن تخمين الأرقام
    await limitGuest(db, req, 'miss', 8, 3600);
    throw fail(404, 'no-session', 'رقم الحصة غير صحيح أو انتهت الحصة');
  }
  const sessionDoc = activeDocs[0];
  const session = sessionDoc.data();
  if (Date.now() - (session.lastPingMs || 0) > VISIBLE_STALE_MS) {
    throw fail(409, 'no-session', 'الحصة غير متاحة حالياً');
  }

  const pendingSnap = await db.collection(GUEST_COLLECTION)
    .where('classId', '==', session.classId).where('status', '==', 'pending').limit(GUEST_MAX_PENDING_PER_CLASS + 1).get();
  const freshPending = pendingSnap.docs.filter((d) => Date.now() - (d.data().createdAtMs || 0) < 10 * 60 * 1000);
  if (freshPending.length >= GUEST_MAX_PENDING_PER_CLASS) {
    throw fail(429, 'too-many-pending', 'عدد طلبات الانتظار لهذه الحصة كبير حالياً. حاول بعد قليل.');
  }

  const pollToken = crypto.randomBytes(24).toString('hex');
  const ref = db.collection(GUEST_COLLECTION).doc();
  await ref.set({
    classId: session.classId,
    className: session.className || '',
    sessionNumber: session.sessionNumber,
    roomName: session.roomName,
    inviteCode,
    guestName: rawName.slice(0, 50),
    status: 'pending',
    pollToken,
    teacherId: session.teacherId,
    createdAtMs: Date.now(),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    respondedAtMs: null
  });
  return { ok: true, requestId: ref.id, pollToken, className: session.className || '' };
}

async function actionGuestStatus(db, req, body) {
  await limitGuest(db, req, 'poll', 400, 600);
  const { requestId, pollToken } = body;
  if (!validClassId(requestId) || typeof pollToken !== 'string' || !pollToken) throw fail(400, 'bad-request', 'مطلوب');
  const snap = await db.collection(GUEST_COLLECTION).doc(requestId).get();
  if (!snap.exists) throw fail(404, 'not-found', 'الطلب غير موجود');
  const d = snap.data();
  if (typeof d.pollToken !== 'string' || !safeEqual(d.pollToken, pollToken)) throw fail(403, 'forbidden', 'غير مصرح');
  const sessionSnap = await db.collection(LIVE_COLLECTION).doc(d.classId).get();
  const active = !!(sessionSnap.exists && sessionSnap.data().active
    && sessionSnap.data().sessionNumber === d.sessionNumber);
  return { ok: true, status: d.status, active };
}

async function actionGuestJoin(db, req, body) {
  const appId = process.env.JITSI_APP_ID;
  const appSecret = process.env.JITSI_APP_SECRET;
  const domain = process.env.JITSI_DOMAIN || 'meet.194.146.38.131.sslip.io';
  if (!appId || !appSecret) throw fail(500, 'config', 'إعدادات Jitsi غير مكتملة');

  await limitGuest(db, req, 'join', 60, 600);
  const { requestId, pollToken } = body;
  if (!validClassId(requestId) || typeof pollToken !== 'string' || !pollToken) throw fail(400, 'bad-request', 'مطلوب');
  const snap = await db.collection(GUEST_COLLECTION).doc(requestId).get();
  if (!snap.exists) throw fail(404, 'not-found', 'الطلب غير موجود');
  const g = snap.data();
  if (typeof g.pollToken !== 'string' || !safeEqual(g.pollToken, pollToken)) {
    throw fail(403, 'forbidden', 'غير مصرح');
  }
  if (g.status !== 'approved') throw fail(409, 'not-approved', 'لم تتم الموافقة بعد');

  const sessionSnap = await db.collection(LIVE_COLLECTION).doc(g.classId).get();
  if (!sessionSnap.exists) throw fail(409, 'no-session', 'انتهت الحصة');
  const s = sessionSnap.data();
  if (!s.active || s.sessionNumber !== g.sessionNumber) throw fail(409, 'no-session', 'انتهت الحصة');
  if (Date.now() - (s.lastPingMs || 0) > VISIBLE_STALE_MS) throw fail(409, 'no-session', 'الحصة غير متاحة');

  const origin = getOrigin(req);
  const avatar = origin ? `${origin}/images/${encodeURIComponent(GUEST_AVATAR_FILE)}` : '';
  const nowSec = Math.floor(Date.now() / 1000);

  const user = {
    id: `guest-${requestId.slice(0, 12)}`,
    name: g.guestName,
    moderator: false,
    affiliation: 'member'
  };
  if (avatar) user.avatar = avatar;

  const payload = {
    aud: appId, iss: appId, sub: domain,
    room: String(s.roomName || '').toLowerCase(),
    nbf: nowSec - 10, exp: nowSec + JWT_LIFETIME_SEC,
    context: { user }
  };

  return {
    ok: true,
    jwt: signJwt(payload, appSecret),
    name: g.guestName,
    roomName: s.roomName,
    avatar,
    className: s.className || '',
    sessionNumber: s.sessionNumber,
    isGuest: true
  };
}

async function actionGuestList(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  if (profile.role !== 'teacher') throw fail(403, 'forbidden', 'غير مسموح');
  const { classId } = body;
  if (!validClassId(classId)) throw fail(400, 'bad-request', 'classId مطلوب');

  const snap = await db.collection(GUEST_COLLECTION).where('classId', '==', classId).get();
  const requests = snap.docs
    .filter((d) => d.data().status === 'pending' && d.data().teacherId === profileDoc.id)
    .map((d) => ({ id: d.id, guestName: d.data().guestName, createdAtMs: d.data().createdAtMs }))
    .filter((r) => r.createdAtMs && Date.now() - r.createdAtMs < 10 * 60 * 1000)
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  return { ok: true, requests };
}

async function actionGuestRespond(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  if (profile.role !== 'teacher') throw fail(403, 'forbidden', 'غير مسموح');
  const { requestId, approve } = body;
  if (!requestId) throw fail(400, 'bad-request', 'requestId مطلوب');
  const ref = db.collection(GUEST_COLLECTION).doc(requestId);
  const snap = await ref.get();
  if (!snap.exists) throw fail(404, 'not-found', 'الطلب غير موجود');
  const d = snap.data();
  if (d.teacherId !== profileDoc.id) throw fail(403, 'forbidden', 'هذا الطلب ليس لشعبتك');
  if (d.status !== 'pending') return { ok: true, status: d.status };
  const status = approve ? 'approved' : 'rejected';
  await ref.update({
    status,
    respondedAtMs: Date.now(),
    respondedAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, status };
}


// ======================= المقرئات =======================

const MUQRIA_COLLECTION = 'muqriat';
const MUQRIA_MAX_MS = 8 * 60 * 60 * 1000;            // أقصى مدة للمقرئة بعد موعد بدئها
const MUQRIA_MAX_DELAY_MIN = 60 * 24 * 30;           // أبعد موعد: 30 يوماً
const MUQRIA_CREATOR_ROLES = ['supervisor', 'system_manager'];
const MUQRIA_TZ = 'Asia/Amman';
const MUQRIA_PRESENCE_MS = 90 * 1000;   // المسؤول يُعتبر حاضراً إذا أرسل نبضة خلال آخر 90 ثانية

const muqriaResponsibleHere = (m, now = Date.now()) => (m.responsiblePingMs || 0) > now - MUQRIA_PRESENCE_MS;

const fmtMuqriaTime = (ms) => {
  try {
    return new Intl.DateTimeFormat('ar-EG', { timeZone: MUQRIA_TZ, dateStyle: 'full', timeStyle: 'short' }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toISOString();
  }
};

const displayNameOf = (p) => p.name || p.nickname || p.username || 'مستخدم';

const muqriaView = (id, m, now = Date.now()) => ({
  id,
  name: m.name,
  code: m.code,
  status: m.status,
  responsibleId: m.responsibleId,
  responsibleName: m.responsibleName,
  responsibleRole: m.responsibleRole,
  createdByName: m.createdByName,
  startAtMs: m.startAtMs,
  createdAtMs: m.createdAtMs,
  serverNowMs: now,
  isOpen: now >= m.startAtMs
});

const muqriaIsLive = (m, now = Date.now()) =>
  !!(m && m.status === 'active' && now <= (m.startAtMs || 0) + MUQRIA_MAX_MS);

function signRoomJwt(roomName, user) {
  const appId = process.env.JITSI_APP_ID;
  const appSecret = process.env.JITSI_APP_SECRET;
  const domain = process.env.JITSI_DOMAIN || 'meet.194.146.38.131.sslip.io';
  if (!appId || !appSecret) throw fail(500, 'config', 'إعدادات Jitsi غير مكتملة');
  const nowSec = Math.floor(Date.now() / 1000);
  return signJwt({
    aud: appId, iss: appId, sub: domain,
    room: String(roomName || '').toLowerCase(),
    nbf: nowSec - 10, exp: nowSec + JWT_LIFETIME_SEC,
    context: { user }
  }, appSecret);
}

async function generateUniqueMuqriaCode(db) {
  for (let i = 0; i < 12; i++) {
    const code = String(crypto.randomInt(10000000, 100000000)); // 8 أرقام بدون صفر بادئ
    const existing = await db.collection(MUQRIA_COLLECTION).where('code', '==', code).limit(5).get();
    if (!existing.docs.some((d) => muqriaIsLive(d.data()))) return code;
  }
  throw fail(500, 'server-error', 'تعذر توليد رمز المقرئة، حاول مرة أخرى.');
}

// يبحث عن المسؤول: الرقم التسلسلي (المعلمون) أو اسم المستخدم (المشرفون)
async function findResponsible(db, rawQuery) {
  const q = toLatinDigits(cleanDisplayText(rawQuery, 60)).trim();
  if (q.length < 3) throw fail(400, 'bad-request', 'اكتب الرقم التسلسلي للمسؤول');

  const tryField = async (field, value) => {
    const snap = await db.collection('profiles').where(field, '==', value).limit(3).get();
    return snap.docs.find((d) => ['teacher', 'supervisor'].includes(d.data().role));
  };

  let doc = await tryField('serialNumber', q);
  if (!doc && /^\d+$/.test(q)) doc = await tryField('serialNumber', Number(q));
  if (!doc) doc = await tryField('username', q.toLowerCase());
  if (!doc) throw fail(404, 'not-found', 'لم يتم العثور على معلم أو مشرف بهذا الرقم.');
  const p = doc.data();
  if (p.isFrozen) throw fail(409, 'frozen', 'هذا الحساب مجمّد ولا يمكن تعيينه.');
  return { id: doc.id, name: displayNameOf(p), role: p.role };
}

async function actionMuqriaLookup(db, req, body) {
  const { decoded, profile } = await getCaller(db, req);
  if (!MUQRIA_CREATOR_ROLES.includes(profile.role)) throw fail(403, 'forbidden', 'غير مسموح');
  if (await rateLimit(db, `mq_lookup_${decoded.uid}`, 120, 3600)) {
    throw fail(429, 'rate-limited', 'محاولات كثيرة، انتظر قليلاً.');
  }
  const r = await findResponsible(db, body.query);
  return { ok: true, responsible: r };
}

async function actionMuqriaCreate(db, req, body) {
  const { decoded, profileDoc, profile } = await getCaller(db, req);
  if (!MUQRIA_CREATOR_ROLES.includes(profile.role)) throw fail(403, 'forbidden', 'إنشاء المقرئة للمشرف فقط.');
  if (await rateLimit(db, `mq_create_${decoded.uid}`, 30, 3600)) {
    throw fail(429, 'rate-limited', 'أنشأت مقرئات كثيرة، انتظر قليلاً.');
  }

  const name = cleanDisplayText(body.name, 60);
  if (name.length < 2) throw fail(400, 'bad-request', 'اكتب اسم المقرئة (حرفان على الأقل).');

  const delayMin = Math.floor(Number(body.delayMinutes));
  if (!Number.isFinite(delayMin) || delayMin < 1 || delayMin > MUQRIA_MAX_DELAY_MIN) {
    throw fail(400, 'bad-request', 'حدّد بعد كم وقت تبدأ المقرئة (من دقيقة إلى 30 يوماً).');
  }

  const responsible = await findResponsible(db, body.query);
  if (responsible.role === 'supervisor' && body.confirmSupervisor !== true) {
    throw fail(409, 'confirm-supervisor', 'المسؤول مشرف وليس معلماً. أكّد للمتابعة.');
  }

  const now = Date.now();
  const startAtMs = now + delayMin * 60 * 1000;
  const code = await generateUniqueMuqriaCode(db);
  const ref = db.collection(MUQRIA_COLLECTION).doc();
  const data = {
    name,
    code,
    status: 'active',
    roomName: `rr-muqria-${crypto.randomBytes(8).toString('hex')}`,
    responsibleId: responsible.id,
    responsibleName: responsible.name,
    responsibleRole: responsible.role,
    createdById: profileDoc.id,
    createdByName: displayNameOf(profile),
    startAtMs,
    createdAtMs: now,
    remindSentMs: null,
    startSentMs: null,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  };
  await ref.set(data);

  try {
    await dispatchNotification(db, { userIds: [responsible.id] }, {
      title: 'تم تعيينك مسؤولاً عن مقرئة',
      body: `عيّنك ${data.createdByName} مسؤولاً عن مقرئة "${name}". تبدأ ${fmtMuqriaTime(startAtMs)}.\nرمز الدخول: ${code}`,
      type: 'muqria_assigned', tag: `muqria-assigned-${ref.id}`, relatedId: ref.id
    }, { inApp: false, budgetMs: 3000 });
  } catch (e) {
    console.warn('muqria assigned notification failed:', e.message);
  }

  return { ok: true, muqria: muqriaView(ref.id, data, now) };
}

async function actionMuqriaMine(db, req) {
  const { profileDoc } = await getCaller(db, req);
  const now = Date.now();
  const [respSnap, createdSnap] = await Promise.all([
    db.collection(MUQRIA_COLLECTION).where('responsibleId', '==', profileDoc.id).limit(50).get(),
    db.collection(MUQRIA_COLLECTION).where('createdById', '==', profileDoc.id).limit(50).get()
  ]);
  const pick = (snap) => snap.docs
    .filter((d) => muqriaIsLive(d.data(), now))
    .map((d) => muqriaView(d.id, d.data(), now))
    .sort((a, b) => a.startAtMs - b.startAtMs);
  const responsible = pick(respSnap);
  // الرمز لا يظهر إلا للمسؤول والمنشئ
  const created = pick(createdSnap);
  return { ok: true, serverNowMs: now, responsible, created };
}

async function actionMuqriaJoin(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  const { muqriaId } = body;
  if (!validClassId(muqriaId)) throw fail(400, 'bad-request', 'muqriaId مطلوب');
  const snap = await db.collection(MUQRIA_COLLECTION).doc(muqriaId).get();
  if (!snap.exists) throw fail(404, 'no-muqria', 'المقرئة غير موجودة.');
  const m = snap.data();
  if (!muqriaIsLive(m)) throw fail(409, 'no-muqria', 'انتهت هذه المقرئة.');
  if (m.responsibleId !== profileDoc.id) throw fail(403, 'forbidden', 'هذه المقرئة ليست من مسؤوليتك.');

  const avatar = getAvatarUrl(req, profile.role);
  const user = { id: profileDoc.id, name: displayNameOf(profile), moderator: true, affiliation: 'owner' };
  if (avatar) user.avatar = avatar;
  const nowJoin = Date.now();
  await snap.ref.update({ responsibleJoinedMs: nowJoin, responsiblePingMs: nowJoin, everJoinedMs: m.everJoinedMs || nowJoin });
  await snap.ref.collection('p').doc(profileDoc.id).set({ lastSeenMs: nowJoin, kind: 'moderator' });

  return {
    ok: true,
    jwt: signRoomJwt(m.roomName, user),
    name: user.name,
    moderator: true,
    roomName: m.roomName,
    avatar,
    muqriaName: m.name,
    muqriaId: snap.id,
    code: m.code,
    startAtMs: m.startAtMs
  };
}


// نبضة المسؤول: تثبت أنه داخل الغرفة (الطلاب لا يدخلون إلا بوجوده)
async function actionMuqriaPing(db, req, body) {
  const { profileDoc } = await getCaller(db, req);
  const { muqriaId } = body;
  if (!validClassId(muqriaId)) throw fail(400, 'bad-request', 'muqriaId مطلوب');
  const ref = db.collection(MUQRIA_COLLECTION).doc(muqriaId);
  const snap = await ref.get();
  if (!snap.exists) return { ok: true, active: false };
  const m = snap.data();
  if (m.responsibleId !== profileDoc.id) throw fail(403, 'forbidden', 'غير مسموح');
  if (!muqriaIsLive(m)) return { ok: true, active: false };
  const nowPing = Date.now();
  if (body.leaving) {
    await ref.update({ responsiblePingMs: 0 });
    await ref.collection('p').doc(profileDoc.id).delete().catch(() => {});
    // إذا لم يبقَ أحد بعد بدء المقرئة تُحذف كل بياناتها
    const gone = await deleteMuqriaIfEmpty(db, ref, { ...m, responsiblePingMs: 0 }, nowPing);
    return { ok: true, active: !gone };
  }
  await ref.update({ responsiblePingMs: nowPing });
  await ref.collection('p').doc(profileDoc.id).set({ lastSeenMs: nowPing, kind: 'moderator' });
  return { ok: true, active: true };
}

async function actionMuqriaEnd(db, req, body) {
  const { profileDoc, profile } = await getCaller(db, req);
  const { muqriaId } = body;
  if (!validClassId(muqriaId)) throw fail(400, 'bad-request', 'muqriaId مطلوب');
  const ref = db.collection(MUQRIA_COLLECTION).doc(muqriaId);
  const snap = await ref.get();
  if (!snap.exists) return { ok: true, ended: false };
  const m = snap.data();
  const allowed = m.responsibleId === profileDoc.id || m.createdById === profileDoc.id || profile.role === 'system_manager';
  if (!allowed) throw fail(403, 'forbidden', 'غير مسموح');
  // إنهاء المقرئة = حذف كل ما يخصها من السيرفر
  await deleteMuqria(db, ref);
  return { ok: true, ended: true };
}

async function findLiveMuqriaByCode(db, req, rawCode) {
  const code = toLatinDigits(String(rawCode || '')).replace(/\s+/g, '');
  if (!/^\d{8}$/.test(code)) {
    await limitGuest(db, req, 'mqmiss', 8, 3600);
    throw fail(400, 'bad-request', 'رمز المقرئة يتكون من 8 أرقام.');
  }
  const snap = await db.collection(MUQRIA_COLLECTION).where('code', '==', code).limit(5).get();
  const live = snap.docs.find((d) => muqriaIsLive(d.data()));
  if (!live) {
    // رمز خاطئ: نشدّد الحد حتى لا يمكن تخمين الرموز
    await limitGuest(db, req, 'mqmiss', 8, 3600);
    throw fail(404, 'no-muqria', 'رمز المقرئة غير صحيح أو انتهت المقرئة.');
  }
  return live;
}

async function actionMuqriaGuestJoin(db, req, body) {
  await limitGuest(db, req, 'mqjoin', 3000, 600);
  const rawName = cleanDisplayText(body.name, 50);
  if (!rawName || rawName.length < 2) throw fail(400, 'bad-request', 'اكتب اسمك (حرفان على الأقل).');

  const doc = await findLiveMuqriaByCode(db, req, body.code);
  const m = doc.data();
  const now = Date.now();

  if (now < m.startAtMs) {
    return { ok: true, waiting: true, reason: 'time', muqriaName: m.name, startAtMs: m.startAtMs, serverNowMs: now };
  }

  // حان الموعد لكن المسؤول لم يدخل الغرفة بعد → لا يدخل أحد قبله
  if (!muqriaResponsibleHere(m, now)) {
    return { ok: true, waiting: true, reason: 'responsible', muqriaName: m.name, startAtMs: m.startAtMs, serverNowMs: now };
  }

  const origin = getOrigin(req);
  const avatar = origin ? `${origin}/images/${encodeURIComponent(AVATAR_FILES.student)}` : '';
  const user = {
    id: `mq-${crypto.randomBytes(6).toString('hex')}`,
    name: rawName,
    moderator: false,
    affiliation: 'member'
  };
  if (avatar) user.avatar = avatar;

  await doc.ref.collection('p').doc(user.id).set({ lastSeenMs: now, kind: 'guest' });
  if (!m.everJoinedMs) await doc.ref.update({ everJoinedMs: now }).catch(() => {});

  return {
    ok: true,
    waiting: false,
    pid: user.id,
    jwt: signRoomJwt(m.roomName, user),
    name: rawName,
    roomName: m.roomName,
    avatar,
    muqriaName: m.name,
    muqriaId: doc.id,
    isMuqria: true
  };
}


// نبضة المشارك (كل ~60 ثانية): تثبت أنه ما زال داخل الغرفة + تُخبره إن انتهت المقرئة
async function actionMuqriaHeartbeat(db, req, body) {
  await limitGuest(db, req, 'mqhb', 600, 600);
  const { muqriaId, pid } = body;
  if (!validClassId(muqriaId) || typeof pid !== 'string' || !/^mq-[a-f0-9]{12}$/.test(pid)) {
    throw fail(400, 'bad-request', 'مطلوب');
  }
  const ref = db.collection(MUQRIA_COLLECTION).doc(muqriaId);
  const pRef = ref.collection('p').doc(pid);
  const pSnap = await pRef.get();
  if (!pSnap.exists) return { ok: true, active: false };
  await pRef.update({ lastSeenMs: Date.now() });
  return { ok: true, active: true };
}

// المشارك غادر: نحذف حضوره، وإذا كان آخر واحد تُحذف المقرئة بكل بياناتها
async function actionMuqriaLeft(db, req, body) {
  await limitGuest(db, req, 'mqleft', 600, 600);
  const { muqriaId, pid } = body;
  if (!validClassId(muqriaId) || typeof pid !== 'string' || !/^mq-[a-f0-9]{12}$/.test(pid)) {
    throw fail(400, 'bad-request', 'مطلوب');
  }
  const ref = db.collection(MUQRIA_COLLECTION).doc(muqriaId);
  const pRef = ref.collection('p').doc(pid);
  const pSnap = await pRef.get();
  if (!pSnap.exists) return { ok: true, deleted: false };  // لا نقبل إلا من دخل فعلاً
  await pRef.delete();
  const snap = await ref.get();
  if (!snap.exists) return { ok: true, deleted: true };
  const gone = await deleteMuqriaIfEmpty(db, ref, snap.data());
  return { ok: true, deleted: gone };
}

async function actionMuqriaStatus(db, req, body) {
  await limitGuest(db, req, 'mqstat', 400, 600);
  const id = body.muqriaId;
  if (!validClassId(id)) throw fail(400, 'bad-request', 'مطلوب');
  const snap = await db.collection(MUQRIA_COLLECTION).doc(id).get();
  return { ok: true, active: snap.exists && muqriaIsLive(snap.data()) };
}

// ======================= Handler =======================

export default async function handler(req, res) {
  if (applyCors(req, res)) return;
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    if (!admin.apps.length) return res.status(500).json({ error: 'Firebase Admin غير مهيأ في السيرفر' });
    const db = admin.firestore();
    const body = req.body || {};
    const action = body.action || 'join';

    let result;
    switch (action) {
      case 'join': result = await actionJoin(db, req, body); break;
      case 'start': result = await actionStart(db, req, body); break;
      case 'end': result = await actionEnd(db, req, body); break;
      case 'ping': result = await actionPing(db, req, body); break;
      case 'heartbeat': result = await actionHeartbeat(db, req, body); break;
      case 'release': result = await actionRelease(db, req, body); break;
      case 'get-invite-code': result = await actionGetInviteCode(db, req, body); break;
      case 'guest-request': result = await actionGuestRequest(db, req, body); break;
      case 'guest-status': result = await actionGuestStatus(db, req, body); break;
      case 'guest-join': result = await actionGuestJoin(db, req, body); break;
      case 'guest-list': result = await actionGuestList(db, req, body); break;
      case 'guest-respond': result = await actionGuestRespond(db, req, body); break;
      case 'muqria-lookup': result = await actionMuqriaLookup(db, req, body); break;
      case 'muqria-create': result = await actionMuqriaCreate(db, req, body); break;
      case 'muqria-mine': result = await actionMuqriaMine(db, req); break;
      case 'muqria-join': result = await actionMuqriaJoin(db, req, body); break;
      case 'muqria-ping': result = await actionMuqriaPing(db, req, body); break;
      case 'muqria-end': result = await actionMuqriaEnd(db, req, body); break;
      case 'muqria-guest-join': result = await actionMuqriaGuestJoin(db, req, body); break;
      case 'muqria-status': result = await actionMuqriaStatus(db, req, body); break;
      case 'muqria-hb': result = await actionMuqriaHeartbeat(db, req, body); break;
      case 'muqria-left': result = await actionMuqriaLeft(db, req, body); break;
      default: throw fail(400, 'bad-action', 'إجراء غير معروف');
    }
    return res.status(200).json(result);
  } catch (err) {
    if (err && err.isHttp) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return sendError(res, err, 'حدث خطأ في الخادم. حاول مرة أخرى.');
  }
}
