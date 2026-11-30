// src/utils/sendPush.js
// إرسال إشعار للهواتف عبر السيرفر (api/push) — "أطلق وانسَ": أي فشل لا يؤثر على الموقع
import { auth } from '../services/firebaseAuth';

/**
 * target: { userIds: [] } | { classIds: [] } | { audience: 'students'|'teachers'|'supervisors'|'managers'|'all' }
 * message: { title, body, type?, url? }
 */
export const sendPush = async (target, message) => {
  try {
    const user = auth.currentUser;
    if (!user) return;
    const idToken = await user.getIdToken();
    await fetch('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ target, ...message })
    });
  } catch (e) {
    console.warn('sendPush failed:', e.message);
  }
};