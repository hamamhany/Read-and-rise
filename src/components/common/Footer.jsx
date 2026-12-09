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
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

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
        
        <span style={{ opacity: 0.6, fontSize: '0.7rem' }}>
          الإصدار: v{import.meta.env.VITE_APP_VERSION} | تاريخ البناء: {import.meta.env.VITE_BUILD_DATE}
        </span>
        
        {needRefresh && (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--ds-accent)' }}>تحديث جديد متوفر!</span>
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
              }}
            >
              <FaSyncAlt /> تحديث الآن
            </button>
            <button 
              onClick={close}
              style={{
                background: 'transparent',
                color: 'var(--ds-muted)',
                border: 'none',
                cursor: 'pointer',
                fontSize: '0.8rem',
              }}
            >
              لاحقاً
            </button>
          </div>
        )}
      </div>
    </footer>
  );
};

export default Footer;