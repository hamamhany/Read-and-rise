// src/components/common/UpdateBanner.jsx
// مكان واحد فقط لتسجيل الـService Worker وفحص وجود نسخة أحدث (يُركَّب مرة واحدة في App.jsx).
// لا يُعاد تحميل الصفحة تلقائياً أبداً: المستخدم هو من يضغط "تحديث الآن".
import React, { useCallback, useEffect, useState } from 'react';
import { FaSyncAlt } from 'react-icons/fa';
import { useRegisterSW } from 'virtual:pwa-register/react';

const CURRENT_BUILD = import.meta.env.VITE_BUILD_ID;
const CHECK_EVERY_MS = 3 * 60 * 1000;     // نفحص كل 3 دقائق هل نُشرت نسخة أحدث
const SW_UPDATE_EVERY_MS = 5 * 60 * 1000;

let swUpdateTimer = null; // مؤقّت واحد فقط مهما أُعيد تركيب المكوّن

const UpdateBanner = () => {
  const [newBuild, setNewBuild] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (registration && !swUpdateTimer) {
        swUpdateTimer = setInterval(() => { registration.update().catch(() => {}); }, SW_UPDATE_EVERY_MS);
      }
    },
  });

  // فحص مستقل عن الـService Worker: نقارن رقم النسخة الجاري بما هو منشور الآن (ملف version.json)
  const checkVersion = useCallback(async () => {
    if (!CURRENT_BUILD) return;
    try {
      const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.build && data.build !== CURRENT_BUILD) setNewBuild(true);
    } catch (e) { /* لا إنترنت أو الملف غير موجود (وضع التطوير) */ }
  }, []);

  useEffect(() => {
    checkVersion();
    const timer = setInterval(checkVersion, CHECK_EVERY_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') checkVersion(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [checkVersion]);

  // لا نعرض زر التحديث أثناء تقديم اختبار حتى لا يُعاد تحميل الصفحة بالخطأ
  const inExam = typeof window !== 'undefined'
    && window.location.pathname.includes('/exams/') && window.location.pathname.includes('/take');
  const updateAvailable = (needRefresh || newBuild) && !dismissed && !inExam;

  const applyUpdate = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      if (needRefresh) { await updateServiceWorker(true); return; } // يفعّل النسخة الجديدة ويعيد التحميل
    } catch (e) { /* ننتقل للطريقة الاحتياطية */ }
    try {
      // الطريقة الاحتياطية: نمسح النسخة المخزّنة ونعيد التحميل (دون المساس بإشعارات الهاتف)
      const regs = (navigator.serviceWorker && navigator.serviceWorker.getRegistrations)
        ? await navigator.serviceWorker.getRegistrations() : [];
      await Promise.all(regs
        .filter((r) => !String((r.scope || '')).includes('firebase-cloud-messaging-push-scope'))
        .map((r) => r.unregister()));
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch (e) { /* ignore */ }
    window.location.reload();
  };

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      dir="rtl"
      style={{
        position: 'fixed',
        insetInline: 0,
        bottom: 'max(12px, env(safe-area-inset-bottom, 0px))',
        zIndex: 10000,
        display: 'flex',
        justifyContent: 'center',
        padding: '0 12px',
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          pointerEvents: 'auto',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '10px',
          maxWidth: '560px',
          padding: '10px 14px',
          borderRadius: '16px',
          background: 'var(--ds-card, #101b35)',
          color: 'var(--ds-ink, #eef3fc)',
          border: '1px solid var(--ds-accent, #f0c65c)',
          boxShadow: '0 18px 40px -16px rgba(0,0,0,0.7)',
          fontSize: '0.85rem',
        }}
      >
        <span>تحديث جديد متوفر للمنصة</span>
        <button
          type="button"
          onClick={applyUpdate}
          disabled={updating}
          style={{
            background: 'var(--ds-btn-from, #f6d983)',
            color: 'var(--ds-btn-ink, #1b1405)',
            border: 'none',
            padding: '6px 14px',
            borderRadius: '10px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            fontWeight: 700,
            opacity: updating ? 0.6 : 1,
          }}
        >
          <FaSyncAlt /> {updating ? 'جاري التحديث...' : 'تحديث الآن'}
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          style={{ background: 'transparent', color: 'var(--ds-muted, #9aa9c6)', border: 'none', cursor: 'pointer' }}
        >
          لاحقاً
        </button>
      </div>
    </div>
  );
};

export default UpdateBanner;
