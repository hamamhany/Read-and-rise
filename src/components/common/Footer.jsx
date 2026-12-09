import React from 'react';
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

const Footer = () => {
  // هذا الخطاف يخبرنا إذا كان هناك تحديث جديد للموقع
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegistered(r) {
      // فحص التحديثات كل ساعة تلقائياً
      r && setInterval(() => r.update(), 60 * 60 * 1000);
    },
  });

  const close = () => setNeedRefresh(false);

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
        
        {/* عرض الإصدار والتاريخ */}
        <span style={{ opacity: 0.6, fontSize: '0.7rem' }}>
          الإصدار: v{import.meta.env.VITE_APP_VERSION} | تاريخ البناء: {import.meta.env.VITE_BUILD_DATE}
        </span>
        
        {/* زر التحديث يظهر فقط إذا كان هناك نسخة جديدة */}
        {needRefresh && (
          <button 
            onClick={() => updateServiceWorker(true)} 
            style={{
              background: 'var(--ds-btn-from)',
              color: 'var(--ds-btn-ink)',
              border: 'none',
              padding: '4px 12px',
              borderRadius: '8px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '0.8rem',
              marginTop: '4px'
            }}
          >
            <FaSyncAlt /> تحديث متوفر - اضغط لإعادة التحميل
          </button>
        )}
      </div>
    </footer>
  );
};

export default Footer;