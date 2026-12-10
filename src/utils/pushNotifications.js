import { messaging, db } from '../firebase';
import { doc, updateDoc, arrayUnion, getDoc } from 'firebase/firestore';
import { getToken, onMessage } from 'firebase/messaging';
import toast from 'react-hot-toast';

export const requestNotificationPermission = async (userId) => {
  try {
    if (!messaging) {
      toast.error('الإشعارات غير مدعومة في هذا المتصفح');
      return false;
    }
    if (!('Notification' in window)) {
      toast.error('متصفحك لا يدعم الإشعارات');
      return false;
    }

    // تسجيل Service Worker صراحةً
    if ('serviceWorker' in navigator) {
      try {
        await navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: '/firebase-cloud-messaging-push-scope' });
      } catch (swErr) {
        console.error('SW registration failed:', swErr);
      }
    }

    let permission = Notification.permission;
    if (permission === 'denied') {
      toast.error('تم رفض الإذن، يرجى تفعيله من إعدادات المتصفح');
      return false;
    }
    if (permission === 'default') {
      permission = await Notification.requestPermission();
    }
    if (permission !== 'granted') {
      toast.error('لم يتم منح إذن الإشعارات');
      return false;
    }

    const vapidKey = import.meta.env.VITE_VAPID_KEY;
    if (!vapidKey) {
      toast.error('مفتاح VAPID غير مضبوط في متغيرات البيئة');
      return false;
    }

    const token = await getToken(messaging, { vapidKey });
    if (!token) {
      toast.error('فشل الحصول على توكن الإشعارات');
      return false;
    }

    const profileRef = doc(db, 'profiles', userId);
    const profileSnap = await getDoc(profileRef);
    const existingTokens = profileSnap.data()?.fcmTokens || [];

    if (existingTokens.includes(token)) {
      //  تمت إزالة رسالة النجاح هنا
      return true;
    }

    await updateDoc(profileRef, { fcmTokens: arrayUnion(token) });
    //  تمت إزالة رسالة النجاح هنا
    return true;
  } catch (err) {
    console.error('Notification permission error:', err);
    toast.error('فشل تفعيل الإشعارات: ' + (err.message || 'خطأ غير معروف'));
    return false;
  }
};

export const setupOnMessageListener = (callback) => {
  if (!messaging) return () => {};
  try {
    return onMessage(messaging, callback);
  } catch (err) {
    console.warn('onMessage setup failed:', err);
    return () => {};
  }
};

// =========================================================
//  تسجيل الجهاز تلقائياً + عرض الإشعار على الجهاز حتى والموقع مفتوح
// =========================================================
const APP_NAME = 'أقرأ وارتق';
const ICON = '/icons/icon-192x192.png';

// يحفظ توكن هذا الجهاز في ملف المستخدم بصمت (بدون رسائل خطأ ولا طلب إذن)
const registerTokenSilently = async (userId) => {
  try {
    if (!messaging || !userId) return false;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
    const vapidKey = import.meta.env.VITE_VAPID_KEY;
    if (!vapidKey) return false;

    if ('serviceWorker' in navigator) {
      try {
        await Promise.race([
          navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: '/firebase-cloud-messaging-push-scope' }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('SW timeout')), 5000))
        ]);
      } catch (e) { /* ignore */ }
    }

    const token = await Promise.race([
      getToken(messaging, { vapidKey }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('getToken timeout')), 10000))
    ]);
    if (!token) return false;

    const ref = doc(db, 'profiles', userId);
    const snap = await getDoc(ref);
    const existing = snap.data()?.fcmTokens || [];
    if (!existing.includes(token)) {
      await updateDoc(ref, { fcmTokens: arrayUnion(token) });
    }
    return true;
  } catch (e) {
    console.warn('registerTokenSilently failed:', e.message);
    return false;
  }
};

/**
 * يُستدعى عند فتح أي لوحة:
 *  - إذن الإشعارات ممنوح → يسجّل الجهاز فوراً (وبهذا يصل الإشعار حتى لو لم يضغط المستخدم على الجرس).
 *  - الإذن لم يُسأل بعد → يطلبه عند أول لمسة/نقرة (المتصفحات تمنع الطلب بدون تفاعل).
 * يرجع دالة تنظيف.
 */
export const ensurePushRegistration = (userId) => {
  if (!userId || typeof window === 'undefined' || typeof Notification === 'undefined') return () => {};
  let removed = false;

  const cleanup = () => {
    removed = true;
    window.removeEventListener('pointerdown', onGesture, true);
    window.removeEventListener('keydown', onGesture, true);
  };

  async function onGesture() {
    if (removed) return;
    cleanup();
    try {
      const p = await Notification.requestPermission();
      if (p === 'granted') await registerTokenSilently(userId);
    } catch (e) { /* ignore */ }
  }

  if (Notification.permission === 'granted') {
    registerTokenSilently(userId);
  } else if (Notification.permission === 'default') {
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
  }
  return cleanup;
};

/**
 * عرض الإشعار على الجهاز (إشعار النظام) عندما يكون الموقع مفتوحاً.
 * (إذا كان الموقع مغلقاً أو بالخلفية يعرضه الـService Worker تلقائياً)
 * يرجع true إذا تمت المحاولة.
 */
export const showDeviceNotification = (payload) => {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
    const d = (payload && payload.data) || {};
    const n = (payload && payload.notification) || {};
    const title = String(d.title || n.title || '').trim();
    const body = String(d.body || n.body || '').trim();
    if (!title && !body) return false;

    // رد سند يظهر داخل المحادثة نفسها؛ لا حاجة لإشعار نظام والطالب يشاهد الصفحة
    if (d.type === 'support_ai_reply' && document.visibilityState === 'visible') return true;

    const options = {
      body: [title, body].filter(Boolean).join('\n'),
      icon: ICON,
      badge: ICON,
      tag: d.tag || d.type || `n-${Date.now()}`,
      renotify: true,
      lang: 'ar',
      dir: 'rtl',
      data: { url: d.url || '/' }
    };

    const show = async () => {
      if ('serviceWorker' in navigator) {
        const reg =
          (await navigator.serviceWorker.getRegistration('/firebase-cloud-messaging-push-scope')) ||
          (await navigator.serviceWorker.getRegistration('/')) ||
          (await navigator.serviceWorker.ready);
        if (reg) return reg.showNotification(APP_NAME, options);
      }
      // احتياط: إشعار مباشر من الصفحة
      // eslint-disable-next-line no-new
      new Notification(APP_NAME, options);
      return undefined;
    };
    show().catch((e) => console.warn('showDeviceNotification failed:', e.message));
    return true;
  } catch (e) {
    return false;
  }
};
