// lib/aiReply.js
// رد المساعد الذكي (سند) من السيرفر: يكمل حتى لو أغلق الطالب المتصفح، ثم يرسل له إشعاراً على جهازه.
import admin from 'firebase-admin';
import { dispatchNotification } from './push.js';

const AI_SENDER_ID = 'ai-assistant';
const AI_SENDER_NAME = 'المساعد الذكي سند';
const AI_SENDER_ROLE = 'system';
const SUPPORT_END_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const AI_MAX_END_REQUESTS = 2;               // نفس حدّ المتصفح
const AI_END_COOLDOWN_MS = 5 * 60 * 1000;    // نفس فاصل المتصفح
const REPLY_STATUSES = ['open', 'in_progress'];            // الرد العادي
const SYSTEM_REPLY_STATUSES = ['open', 'in_progress', 'supervisor_ended']; // رد بعد رفض الطالب إغلاق التذكرة

export const isAiEnabled = async (db) => {
  try {
    const snap = await db.collection('systemSettings').doc('ai').get();
    return snap.exists ? snap.data().enabled !== false : true;
  } catch (e) {
    return true;
  }
};

const buildHistory = (messages, studentId) =>
  messages
    .filter((m) => m.senderId === studentId || m.senderId === AI_SENDER_ID)
    .slice(-10)
    .map((m) => ({ role: m.senderId === AI_SENDER_ID ? 'model' : 'user', text: m.text }));

// يحجز الرد على رسالة معيّنة مرة واحدة فقط (يمنع الرد المكرر)
const claim = async (db, ref, key) => {
  try {
    return await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return false;
      if (s.data().aiServerRepliedTo === key) return false;
      tx.update(ref, { aiServerRepliedTo: key });
      return true;
    });
  } catch (e) {
    return false;
  }
};

/**
 * يرد سند على التذكرة.
 * options.systemMessage: نص رسالة نظام (عند رفض الطالب إغلاق التذكرة) — وإلا نرد على آخر رسالة للطالب.
 */
export const runAiReply = async (db, ticketId, { systemMessage = null, onlyIfUnassigned = false } = {}) => {
  const ref = db.collection('supportTickets').doc(ticketId);
  const snap = await ref.get();
  if (!snap.exists) return { skipped: 'no-ticket' };
  const t = snap.data();
  const isSystem = !!systemMessage;

  if (t.aiHandedOff === true) return { skipped: 'handed-off' };
  if (!isSystem && t.aiRequestedEnd === true) return { skipped: 'end-requested' };
  if (isSystem && (t.aiEndRequestCount || 0) >= 2) return { skipped: 'end-limit' };
  if (!(isSystem ? SYSTEM_REPLY_STATUSES : REPLY_STATUSES).includes(t.status)) return { skipped: 'status' };
  if (onlyIfUnassigned && t.assignedSupervisorId) return { skipped: 'assigned' };
  if (!isSystem) {
    const lastEnd = t.lastAiEndRequestAt && t.lastAiEndRequestAt.toMillis ? t.lastAiEndRequestAt.toMillis() : 0;
    if (lastEnd && Date.now() - lastEnd < AI_END_COOLDOWN_MS) return { skipped: 'end-cooldown' };
  }
  if (!(await isAiEnabled(db))) return { skipped: 'ai-disabled' };

  const messages = Array.isArray(t.messages) ? t.messages : [];
  const last = messages[messages.length - 1];
  if (!last) return { skipped: 'no-messages' };

  let text;
  let history;
  let key;
  if (isSystem) {
    text = String(systemMessage).slice(0, 800);
    history = buildHistory(messages, t.studentId);
    key = `sys:${t.aiEndRequestCount || 0}:${last.id}`;
  } else {
    // نرد فقط إذا كانت آخر رسالة من الطالب نفسه (لا ردود على المشرف أو على سند)
    if (last.senderId !== t.studentId) return { skipped: 'last-not-student' };
    text = String(last.text || '');
    history = buildHistory(messages.slice(0, -1), t.studentId);
    key = last.id;
  }
  if (!text.trim()) return { skipped: 'empty' };
  if (!(await claim(db, ref, key))) return { skipped: 'duplicate' };

  // نادي الذكاء الاصطناعي (من السيرفر إلى السيرفر بالمفتاح السري)
  // نستخدم رابط الإنتاج العام أولاً: رابط النشر المؤقت (VERCEL_URL) تحميه Vercel بتسجيل دخول فيرجع 401
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  const geminiUrl = `${host ? 'https://' + host : 'http://localhost:3000'}/api/gemini`;
  let data;
  try {
    const r = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-cron-secret': process.env.CRON_SECRET || '' },
      body: JSON.stringify({
        message: text,
        history,
        userRole: t.studentRole || 'student',
        suppressEndTag: isSystem,
        userName: t.studentName || '',
        userGender: t.studentGender || ''
      })
    });
    if (!r.ok) {
      console.error('Gemini HTTP error:', r.status);
      // نفكّ الحجز حتى يستطيع الكرون أو المحاولة التالية الرد
      await ref.update({ aiServerRepliedTo: admin.firestore.FieldValue.delete() }).catch(() => {});
      return { skipped: 'gemini-error', status: r.status };
    }
    data = await r.json();
  } catch (e) {
    console.error('Gemini fetch error:', e.message);
    await ref.update({ aiServerRepliedTo: admin.firestore.FieldValue.delete() }).catch(() => {});
    return { skipped: 'gemini-unreachable' };
  }
  const aiText = data && data.text;
  if (!aiText) return { skipped: 'empty-reply' };

  const aiMessage = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    senderId: AI_SENDER_ID,
    senderName: AI_SENDER_NAME,
    senderRole: AI_SENDER_ROLE,
    text: aiText,
    createdAt: new Date().toISOString()
  };
  await ref.update({
    messages: admin.firestore.FieldValue.arrayUnion(aiMessage),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    lastMessage: aiText,
    unreadForStudent: false,
    unreadForSupervisor: true
  });

  if (data.handoff) {
    await ref.update({
      aiHandedOff: true,
      aiHandedOffAt: admin.firestore.FieldValue.serverTimestamp()
    }).catch((e) => console.warn('handoff mark failed:', e.message));
  } else if (data.endRequested
    && (t.aiEndRequestCount || 0) < AI_MAX_END_REQUESTS
    && !((t.lastAiEndRequestAt && t.lastAiEndRequestAt.toMillis ? t.lastAiEndRequestAt.toMillis() : 0)
         && Date.now() - t.lastAiEndRequestAt.toMillis() < AI_END_COOLDOWN_MS)) {
    await ref.update({
      status: 'supervisor_ended',
      endRequestedAt: admin.firestore.FieldValue.serverTimestamp(),
      endRequestExpiresAt: new Date(Date.now() + SUPPORT_END_TIMEOUT_MS),
      aiRequestedEnd: true,
      aiEndRequestCount: admin.firestore.FieldValue.increment(1),
      lastAiEndRequestAt: admin.firestore.FieldValue.serverTimestamp(),
      unreadForStudent: true,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }).catch((e) => console.warn('AI end-request failed:', e.message));
  }

  if (data.impersonationDetected) {
    await db.collection('securityIncidents').add({
      ticketId,
      userId: t.studentId || null,
      userRole: t.studentRole || 'unknown',
      text: text.slice(0, 2000),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      reviewed: false
    }).catch((e) => console.warn('security log failed:', e.message));
  }

  // إشعار على جهاز الطالب (يصله حتى لو أغلق المتصفح)
  if (t.studentId) {
    try {
      await dispatchNotification(db, { userIds: [t.studentId] }, {
        title: 'رد جديد من المساعد الذكي سند',
        body: String(aiText).replace(/\s+/g, ' ').slice(0, 140),
        type: 'support_ai_reply', tag: `support-${ticketId}`, relatedId: ticketId
      }, { inApp: false, budgetMs: 3000 });
    } catch (e) {
      console.warn('AI reply notification failed:', e.message);
    }
  }
  return { replied: true };
};