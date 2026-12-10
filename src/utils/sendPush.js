// src/utils/sendPush.js
// إرسال الإشعارات عبر السيرفر (api/push).
// - sendPush: "أطلق وانسَ" — أي فشل لا يؤثر على الموقع.
// - sendPushReliable: يرجع true/false (مع محاولة ثانية) — مفيد لنعرف هل نجح الإرسال.
// - notifyEvent: لأحداث يتحقق منها السيرفر بنفسه (تعمل حتى من حساب الطالب).
import { auth } from '../services/firebaseAuth';

const postPush = async (payload) => {
  const user = auth.currentUser;
  if (!user) return false;
  const idToken = await user.getIdToken();
  const res = await fetch('/api/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(payload)
  });
  return res.ok;
};

/**
 * target: { userIds: [] } | { classIds: [] } | { audience: 'students'|'teachers'|'supervisors'|'managers'|'all' }
 * message: { title, body, type?, url?, inApp?, relatedId? }
 */
export const sendPush = async (target, message) => {
  try {
    await postPush({ target, ...message });
  } catch (e) {
    console.warn('sendPush failed:', e.message);
  }
};

export const sendPushReliable = async (target, message) => {
  for (let i = 0; i < 2; i++) {
    try {
      if (await postPush({ target, ...message })) return true;
    } catch (e) {
      console.warn('sendPushReliable attempt failed:', e.message);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
};

/** حدث يتحقق منه السيرفر ويرسل الإشعار للمعنيّين (لا يرمي أخطاء) */
export const notifyEvent = async (event, payload = {}) => {
  for (let i = 0; i < 2; i++) {
    try {
      if (await postPush({ event, ...payload })) return true;
    } catch (e) {
      console.warn(`notifyEvent(${event}) failed:`, e.message);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
};

/**
 * استدعاء حدث على السيرفر وإرجاع ردّه (يرمي خطأً برسالة عربية إن رفضه السيرفر).
 * keepalive: يكمل الطلب حتى لو أغلق المستخدم الصفحة مباشرة.
 */
export const callPushEvent = async (event, payload = {}, { keepalive = false } = {}) => {
  const user = auth.currentUser;
  if (!user) throw new Error('يجب تسجيل الدخول أولاً');
  const idToken = await user.getIdToken();
  const res = await fetch('/api/push', {
    method: 'POST',
    keepalive,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ event, ...payload })
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data || {};
};
