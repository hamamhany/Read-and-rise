// src/utils/askAssistant.js
import { useSyncExternalStore } from 'react';
import { auth } from '../services/firebaseAuth';

// الخادم يتحقق من هوية المستخدم قبل استدعاء الذكاء الاصطناعي
const authHeaders = async () => {
  const headers = { 'Content-Type': 'application/json' };
  try {
    if (auth.currentUser) headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
  } catch { /* بدون توكن: سيرفض الخادم الطلب */ }
  return headers;
};

export const AI_SENDER = {
  id: 'ai-assistant',
  name: 'المساعد الذكي سند',
  role: 'system',
};

const pending = new Map();
const inFlight = new Set();
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const changePending = (ticketId, delta) => {
  const next = (pending.get(ticketId) || 0) + delta;
  if (next > 0) pending.set(ticketId, next);
  else pending.delete(ticketId);
  emit();
};

export const useAiTyping = (ticketId) =>
  useSyncExternalStore(
    subscribe,
    () => (pending.get(ticketId) || 0) > 0,
    () => false
  );

export const buildAiHistory = (messages = [], studentId) =>
  messages
    .filter((m) => m.senderId === studentId || m.senderId === AI_SENDER.id)
    .slice(-10)
    .map((m) => ({
      role: m.senderId === AI_SENDER.id ? 'model' : 'user',
      text: m.text,
    }));

export async function askAssistant({
  ticketId,
  message,
  suppressEndTag = false,
}) {
  const key = `${ticketId}|${(message || '').slice(0, 60)}`;
  if (inFlight.has(key)) return;
  inFlight.add(key);

  changePending(ticketId, +1);
  try {
    // السيرفر هو من يسأل الذكاء الاصطناعي ويحفظ الرد ويرسل إشعاراً للطالب،
    // فيكتمل الرد حتى لو أغلق الطالب الصفحة بعد إرسال رسالته.
    const response = await fetch('/api/push', {
      method: 'POST',
      keepalive: true,
      headers: await authHeaders(),
      body: JSON.stringify({ event: 'support-ai-reply', ticketId, suppressEndTag }),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.error || `HTTP ${response.status}`);
    }
    // data.skipped = سبب عدم الرد (مثلاً: المساعد متوقف، أو حوّل المحادثة للمشرف) — ليس خطأ
  } finally {
    inFlight.delete(key);
    changePending(ticketId, -1);
  }
}
/**
 *  مراجعة محتوى الإعلان قبل النشر (عبر المساعد الذكي سند)
 * - يستدعي /api/gemini بوضع المراجعة (mode: 'moderation')
 * - يعيد { safe, reason, confidence }
 * - إذا فشل الاتصال: { safe: false, error: true, reason } → يُرسَل للمدير للمراجعة اليدوية
 */
export const reviewAnnouncementContent = async (title, body) => {
  try {
    const response = await fetch('/api/gemini', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({
        mode: 'moderation',
        title: title || '',
        body: body || ''
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return {
        safe: false,
        error: true,
        reason: data?.error || `HTTP ${response.status}`,
        confidence: 0
      };
    }

    return {
      safe: data.safe === true,
      reason: data.reason || '',
      confidence: Number(data.confidence) || 0
    };
  } catch (e) {
    return {
      safe: false,
      error: true,
      reason: 'تعذر الاتصال بالمراجعة الآلية: ' + e.message,
      confidence: 0
    };
  }
};
