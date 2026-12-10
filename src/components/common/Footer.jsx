import React, { useCallback, useEffect, useState } from 'react';
import { FaFacebookF, FaYoutube, FaTelegramPlane, FaWhatsapp, FaSyncAlt } from 'react-icons/fa';
import { useRegisterSW } from 'virtual:pwa-register/react';

const SOCIAL_LINKS = [
  {
    key: 'facebook',
    label: 'فيسبوك',
    href: 'https://web.facebook.com/iqraawertaqi/?_rdc=1&_rdr',
    Icon: FaFacebookF
  },
  {
    key: 'youtube',
    label: 'يوتيوب',
    href: 'https://www.youtube.com/c/Iqraawartaqi',
    Icon: FaYoutube
  },
  {
    key: 'telegram',
    label: 'تيليجرام',
    href: 'https://t.me/+n_dg0FSQdPZmNjBk',
    Icon: FaTelegramPlane
  },
  {
    key: 'whatsapp',
    label: 'واتساب',
    href: 'https://wa.me/962786117388',
    Icon: FaWhatsapp
  }
];

const CURRENT_BUILD = import.meta.env.VITE_BUILD_ID;
const CHECK_EVERY_MS = 3 * 60 * 1000;     // نفحص كل 3 دقائق هل نُشرت نسخة أحدث
const SW_UPDATE_EVERY_MS = 5 * 60 * 1000;

const Footer = () => {
  const [newBuild, setNewBuild] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    // نطلب من المتصفح فحص وجود نسخة جديدة دورياً (بدل انتظار أن يفتح المستخدم الموقع من جديد)
    onRegisteredSW(_url, registration) {
      if (registration) setInterval(() => { registration.update().catch(() => {}); }, SW_UPDATE_EVERY_MS);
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
  const inExam = typeof window !== 'undefined' && window.location.pathname.includes('/exams/') && window.location.pathname.includes('/take');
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
        .filter((r) => !String((r.active && r.active.scriptURL) || '').includes('firebase-messaging'))
        .map((r) => r.unregister()));
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch (e) { /* ignore */ }
    window.location.reload();
  };

  return (
    <footer className="rr-footer" dir="rtl">
      <div className="rr-footer-inner">
        <div className="rr-footer-brand">
          <img src="/images/logo.png" alt="اقرأ وارتق" className="rr-footer-logo" />
          <div className="rr-footer-brand-text">
            <span className="rr-footer-brand-title">اقرأ وارتق</span>
            <span className="rr-footer-brand-sub">منصة تعليمية متكاملة</span>
          </div>
        </div>

        <div className="rr-footer-social" aria-label="روابط التواصل الاجتماعي">
          {SOCIAL_LINKS.map(({ key, label, href, Icon }) => (
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={`rr-footer-social-btn rr-footer-social-${key}`}
              aria-label={label}
              title={label}
            >
              <Icon aria-hidden="true" />
            </a>
          ))}
        </div>

        <div className="rr-footer-whatsapp">
          <FaWhatsapp aria-hidden="true" className="rr-footer-wa-icon" />
          <a href="https://wa.me/962786117388" target="_blank" rel="noopener noreferrer" dir="ltr">
            +962 7 8611 7388
          </a>
        </div>
      </div>

      <div className="rr-footer-copy" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
        <span>© {new Date().getFullYear()} اقرأ وارتق — جميع الحقوق محفوظة</span>
        <span style={{ opacity: 0.6, fontSize: '0.7rem' }} dir="ltr">
          الإصدار: v{import.meta.env.VITE_APP_VERSION} | تاريخ البناء: {import.meta.env.VITE_BUILD_DATE}
        </span>
      </div>

      {updateAvailable && (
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
      )}
    </footer>
  );
};

export default Footer;