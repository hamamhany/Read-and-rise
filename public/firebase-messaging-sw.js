
// ============================================================
// Service Worker للإشعارات — يعرض الإشعار باسم التطبيق ونصه
// ============================================================
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

// ⚠️ انسخ قيمك من ملفك القديم إلى هنا (نفس القيم بالضبط)
const firebaseConfig = {
  apiKey: "AIzaSyDpegD8hIijxH-0xtj_st0FprTOuWM66AU",
  authDomain: "read-and-rise-new.firebaseapp.com",
  projectId: "read-and-rise-new",
  storageBucket: "read-and-rise-new.firebasestorage.app",
  messagingSenderId: "36140681803",
  appId: "1:36140681803:web:7ad63562be2a7ba56c5bce",
  measurementId: "G-YJXD3GHYD2"
};

// ------------------------------------------------------------
// إعدادات شكل الإشعار (غيّرها من هنا فقط)
// ------------------------------------------------------------
const APP_NAME = 'أقرأ وارتق';
// true  → العنوان دائماً اسم التطبيق، وتحته عنوان الرسالة ثم نصها
// false → العنوان هو عنوان الرسالة نفسه (واسم التطبيق يظهر من النظام)
const USE_APP_NAME_AS_TITLE = true;
const ICON = '/icons/icon-192x192.png';

firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

messaging.onBackgroundMessage((payload) => {
  // رسائل "notification" القديمة يعرضها Firebase تلقائياً — نتجاهلها هنا لمنع التكرار
  if (payload.notification) return;

  const d = payload.data || {};
  const title = (d.title || '').trim();
  const body = (d.body || '').trim();
  if (!title && !body) return;

  const shownTitle = USE_APP_NAME_AS_TITLE ? APP_NAME : (title || APP_NAME);
  const shownBody = USE_APP_NAME_AS_TITLE
    ? [title, body].filter(Boolean).join('\n')
    : body;

  return self.registration.showNotification(shownTitle, {
    body: shownBody,
    icon: ICON,
    badge: ICON,
    tag: d.tag || d.type || 'general',
    renotify: true,
    lang: 'ar',
    dir: 'rtl',
    data: { url: d.url || '/' }
  });
});

// عند الضغط على الإشعار: افتح الموقع (أو ركّز على النافذة المفتوحة)
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.location.origin) && 'focus' in c) {
        await c.focus();
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});