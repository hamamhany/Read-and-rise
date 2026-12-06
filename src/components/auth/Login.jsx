// src/components/auth/Login.jsx
import React, { useState, useRef, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LuUser,
  LuLock,
  LuEye,
  LuEyeOff,
  LuArrowLeft,
  LuVideo,
  LuLifeBuoy,
  LuTriangleAlert,
  LuCircleAlert,
  LuInfo,
  LuX,
  LuLoaderCircle,
  LuClipboardCheck,
  LuChartColumn,
  LuKeyRound,
  LuClock,
  LuCircleX
} from 'react-icons/lu';
import { FaWhatsapp } from 'react-icons/fa';
import { auth } from '../../services/firebaseAuth';
import { db } from '../../firebase';
import { signInWithCustomToken, signInWithEmailAndPassword } from 'firebase/auth';
import { query, collection, where, getDocs } from 'firebase/firestore';
import { sanitizeInput, arabicToEnglishNumber } from '../../utils/helpers';
import { createPasswordResetRequest } from '../../services/passwordReset';
import { callGuestApi } from '../../services/liveSessions';
import { TEACHER_PHONE } from '../../constants';
import GuestRoom from '../common/GuestRoom';
import MuqriaJoinModal from './MuqriaJoinModal';
import './login.css';

/* =========================================================
   أدوات مساعدة صغيرة
   ========================================================= */

const isDev = !!(import.meta.env && import.meta.env.DEV);
const logError = (...args) => {
  // لا نطبع تفاصيل الأخطاء في المتصفح عند النشر (حماية للمعلومات الداخلية)
  if (isDev) console.error(...args);
};

// القفل الحقيقي (5 محاولات خاطئة = إيقاف 45 دقيقة) يطبّقه السيرفر في api/auth.js.
// هنا نتذكر فقط وقت انتهاء القفل لنعرض العدّاد حتى لو أُعيد تحميل الصفحة.
const GUARD_KEY = 'rr_login_guard';

const readGuard = () => {
  try {
    const v = JSON.parse(sessionStorage.getItem(GUARD_KEY) || '{}');
    return { until: Number(v.until) || 0 };
  } catch {
    return { until: 0 };
  }
};

const writeGuard = (g) => {
  try {
    sessionStorage.setItem(GUARD_KEY, JSON.stringify(g));
  } catch {
    /* لا شيء */
  }
};

const attemptsWord = (n) => (n === 1 ? 'محاولة واحدة' : n === 2 ? 'محاولتان' : `${n} محاولات`);

const formatWait = (sec) => {
  if (sec < 60) return `${sec} ثانية`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m} دقيقة و${s} ثانية` : `${m} دقيقة`;
};

// يحذف علامات الاتجاه المخفية التي قد تأتي عند اللصق من واتساب أو غيره
const stripInvisible = (s) => String(s).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');

const rrError = (code, extra = {}) => Object.assign(new Error(code), { code }, extra);

// تسجيل الدخول عبر السيرفر (يطبّق قفل المحاولات الفاشلة)
const loginViaServer = async (username, password, email) => {
  let res;
  try {
    res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', username, password })
    });
  } catch {
    throw rrError('auth/network-request-failed');
  }
  let data = null;
  try { data = await res.json(); } catch { /* الرد ليس JSON */ }

  if (res.ok && data && data.token) {
    const cred = await signInWithCustomToken(auth, data.token);
    return cred.user;
  }
  const code = data && data.code;
  if (code === 'locked') throw rrError('rr/locked', { retryAfterSec: Number(data.retryAfterSec) || 45 * 60 });
  if (code === 'bad-credentials') throw rrError('auth/invalid-credential', { remaining: data.remaining });
  if (code === 'throttled') throw rrError('auth/too-many-requests');
  if (code === 'disabled') throw rrError('auth/user-disabled');
  if (code === 'no-profile') throw rrError('rr/no-profile');

  // السيرفر غير مهيأ بعد (أو نسخة التطوير المحلية بلا api): ندخل مباشرة حتى لا يتوقف الموقع
  // (أي رد ليس JSON يعني أن api/auth غير منشور بعد أو أننا في نسخة التطوير المحلية)
  const notReady = code === 'auth-not-configured' || !data;
  if (notReady) {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    return cred.user;
  }
  throw rrError('rr/server');
};

const GUEST_WAIT_LIMIT_MS = 10 * 60 * 1000;

/* خاصية مشتركة للنوافذ: إغلاق بزر Esc ومنع تمرير الخلفية */
const useDialog = (open, onClose, canClose = true) => {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape' && canClose) onClose();
    };
    document.addEventListener('keydown', onKey);
    if (ref.current) ref.current.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose, canClose]);
  return ref;
};

const Ico = ({ children, className = '' }) => (
  <span className={`lg-ico ${className}`} aria-hidden="true">
    {children}
  </span>
);

/* حقل إدخال بعنوان عائم */
const Field = ({ id, label, icon, trailing, inputRef, hasTrailing = false, ...rest }) => (
  <div className={`lg-field ${icon ? '' : 'lg-field--noico'} ${hasTrailing ? '' : 'lg-field--plain'}`}>
    {icon ? <span className="lg-field-ico" aria-hidden="true">{icon}</span> : null}
    <input id={id} ref={inputRef} placeholder=" " className="lg-input" {...rest} />
    <label htmlFor={id} className="lg-label">{label}</label>
    {trailing}
  </div>
);

/* =========================================================
   اللوحة الجانبية (تظهر على الشاشات الكبيرة)
   ========================================================= */

const BrandArt = () => {
  const stairs =
    'M520 460 V400 H450 V340 H380 V280 H310 V220 H240 V160 H170 V100 H100';
  return (
    <svg className="lg-art" viewBox="0 0 520 470" fill="none" aria-hidden="true" focusable="false">
      <path className="lg-step" pathLength="1" d={stairs} style={{ '--d': '0.3s' }} />
      <path className="lg-step" pathLength="1" d={stairs} transform="translate(0 -30)" style={{ '--d': '0.6s', opacity: 0.55 }} />
      <path className="lg-step" pathLength="1" d={stairs} transform="translate(0 -60)" style={{ '--d': '0.9s', opacity: 0.3 }} />
      <path className="lg-step" pathLength="1" d={stairs} transform="translate(0 -90)" style={{ '--d': '1.2s', opacity: 0.16 }} />
      <circle className="lg-star-ring" cx="70" cy="100" r="9" />
      <circle className="lg-star" cx="70" cy="100" r="8" />
    </svg>
  );
};

const FEATURES = [
  { icon: <LuVideo />, title: 'حصص مباشرة', text: 'انضم إلى حصتك بنقرة واحدة من أي جهاز.' },
  { icon: <LuClipboardCheck />, title: 'واجبات واختبارات', text: 'سلّم أعمالك وتابع نتائجك أولاً بأول.' },
  { icon: <LuChartColumn />, title: 'متابعة مستمرة', text: 'الحضور والتقدّم في مكان واحد وبشكل واضح.' }
];

const BrandPanel = () => {
  const ref = useRef(null);

  // بقعة الضوء وحركة العمق تتبع المؤشر (للماوس فقط)
  useEffect(() => {
    const el = ref.current;
    if (!el || !window.matchMedia) return undefined;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!fine || reduce) return undefined;

    let raf = 0;
    let nx = 0.7;
    let ny = 0.25;

    const paint = () => {
      raf = 0;
      el.style.setProperty('--mx', `${(nx * 100).toFixed(1)}%`);
      el.style.setProperty('--my', `${(ny * 100).toFixed(1)}%`);
      el.style.setProperty('--px', ((nx - 0.5) * 2).toFixed(3));
      el.style.setProperty('--py', ((ny - 0.5) * 2).toFixed(3));
    };

    const onMove = (e) => {
      const r = el.getBoundingClientRect();
      nx = (e.clientX - r.left) / r.width;
      ny = (e.clientY - r.top) / r.height;
      if (!raf) raf = requestAnimationFrame(paint);
    };

    const onLeave = () => {
      nx = 0.7;
      ny = 0.25;
      if (!raf) raf = requestAnimationFrame(paint);
    };

    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    return () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <aside className="lg-brand" ref={ref} aria-label="عن المنصة">
      <div className="lg-spot" aria-hidden="true" />

      <div className="lg-brand-top lg-in" style={{ '--i': 1 }}>
        <span className="lg-logo-chip">
          <img src="/images/logo.png" alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
        </span>
        <span className="lg-brand-name">المنصة الإلكترونية</span>
      </div>

      <div className="lg-brand-mid">
        <h2 className="lg-brand-title lg-in" style={{ '--i': 2 }}>اقرآ وارتق</h2>
        <p className="lg-brand-lead lg-in" style={{ '--i': 3 }}>
          مساحة تعليمية واحدة تجمع الحصص المباشرة والاختبارات والمتابعة، بتجربة واضحة وسهلة على كل الأجهزة.
        </p>
        <ul className="lg-feats">
          {FEATURES.map((f, i) => (
            <li key={f.title} className="lg-feat lg-in" style={{ '--i': 4 + i }}>
              <span className="lg-feat-ico" aria-hidden="true">{f.icon}</span>
              <div className="lg-feat-text">
                <b>{f.title}</b>
                <span>{f.text}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="lg-brand-art">
        <BrandArt />
      </div>
    </aside>
  );
};

/* =========================================================
   نافذة الدعم الفني (واتساب)
   ========================================================= */

const SupportDialog = ({ open, onClose }) => {
  const dialogRef = useDialog(open, onClose);
  if (!open) return null;

  const message = encodeURIComponent(
    'السلام عليكم ورحمة الله وبركاته،\n\n' +
    'أحتاج إلى مساعدة، هل يمكنكم مساعدتي؟\n\n' +
    '(أنا لا أستطيع تقديم طلب دعم فني عبر المنصة قبل تسجيل الدخول، لذا أتواصل معكم عبر واتساب.)\n\n' +
    'شاكراً لكم تعاونكم.'
  );

  return (
    <div className="lg-overlay fixed inset-0 flex items-center justify-center" onClick={onClose}>
      <div
        className="lg-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lg-support-title"
        tabIndex={-1}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lg-dialog-head">
          <span className="lg-dialog-ico"><LuLifeBuoy /></span>
          <h3 className="lg-dialog-title" id="lg-support-title">الدعم الفني</h3>
          <button type="button" className="lg-close" onClick={onClose} aria-label="إغلاق">
            <Ico><LuX /></Ico>
          </button>
        </div>

        <div className="lg-notice" style={{ marginBottom: 16 }}>
          <Ico><LuTriangleAlert /></Ico>
          <span>لا يمكن تقديم طلب دعم فني عبر المنصة قبل تسجيل الدخول، لذلك نوفّر لك التواصل المباشر عبر واتساب.</span>
        </div>

        <div className="lg-stack">
          <a
            className="lg-btn lg-btn-whatsapp"
            href={`https://wa.me/${TEACHER_PHONE}?text=${message}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onClose}
            style={{ textDecoration: 'none' }}
          >
            <Ico><FaWhatsapp /></Ico>
            <span>تواصل عبر واتساب</span>
          </a>
          <button type="button" className="lg-btn lg-btn-quiet" onClick={onClose}>إغلاق</button>
        </div>

        <p className="lg-field-note" style={{ textAlign: 'center', marginTop: 14 }}>
          إذا كان لديك حساب، سجّل دخولك أولاً للحصول على الدعم الفني الكامل من داخل المنصة.
        </p>
      </div>
    </div>
  );
};

/* =========================================================
   الشاشة الرئيسية
   ========================================================= */

const Login = ({ onLogin, onFrozen, onCompleteProfile }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lockLeft, setLockLeft] = useState(0);

  const [showSupport, setShowSupport] = useState(false);

  const [showResetModal, setShowResetModal] = useState(false);
  const [resetName, setResetName] = useState('');
  const [resetGender, setResetGender] = useState('');
  const [resetAge, setResetAge] = useState('');
  const [resetPhone, setResetPhone] = useState('');
  const [resetSerial, setResetSerial] = useState('');
  const [resetLoading, setResetLoading] = useState(false);
  const [resetError, setResetError] = useState('');

  // حالة الضيف
  const [showGuestModal, setShowGuestModal] = useState(false);
  const [showMuqriaModal, setShowMuqriaModal] = useState(false);
  const [guestCode, setGuestCode] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestLoading, setGuestLoading] = useState(false);
  const [guestError, setGuestError] = useState('');
  const [guestPhase, setGuestPhase] = useState('form'); // form | waiting | approved | rejected | error
  const [guestData, setGuestData] = useState(null);
  const pollRef = useRef(null);
  const pollBusyRef = useRef(false);

  const formRef = useRef(null);

  /* ---------- حماية التخمين: عدّاد القفل المؤقت ---------- */
  useEffect(() => {
    const g = readGuard();
    const left = Math.ceil((g.until - Date.now()) / 1000);
    if (left > 0) setLockLeft(left);
  }, []);

  useEffect(() => {
    if (lockLeft <= 0) return undefined;
    const t = setInterval(() => {
      const g = readGuard();
      const left = Math.ceil((g.until - Date.now()) / 1000);
      setLockLeft(left > 0 ? left : 0);
    }, 1000);
    return () => clearInterval(t);
  }, [lockLeft > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // يحفظ وقت انتهاء القفل القادم من السيرفر ويشغّل العدّاد
  const applyServerLock = (seconds) => {
    const secs = Math.max(1, Math.ceil(Number(seconds) || 45 * 60));
    writeGuard({ until: Date.now() + secs * 1000 });
    setLockLeft(secs);
  };

  const triggerShake = () => {
    const el = formRef.current;
    if (!el) return;
    el.classList.remove('lg-shake');
    // إعادة تشغيل الحركة
    void el.offsetWidth; // eslint-disable-line no-void
    el.classList.add('lg-shake');
  };

  const failWith = (msg) => {
    setError(msg);
    triggerShake();
  };

  /* ---------- تنظيف المؤقتات عند مغادرة الشاشة ---------- */
  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
  }, []);

  /* ---------- الضيف ---------- */
  const stopPolling = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    pollBusyRef.current = false;
  };

  const resetGuestState = () => {
    setGuestCode('');
    setGuestName('');
    setGuestError('');
    setGuestPhase('form');
    setGuestData(null);
    stopPolling();
  };

  const closeGuestModal = useCallback(() => {
    setShowGuestModal(false);
    resetGuestState();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submitGuestRequest = async () => {
    if (guestLoading) return;
    setGuestError('');
    const code = arabicToEnglishNumber(guestCode).trim();
    const name = sanitizeInput(guestName.trim());
    if (code.length < 4) { setGuestError('أدخل رقم الحصة بشكل صحيح'); return; }
    if (name.length < 2) { setGuestError('أدخل اسمك'); return; }

    setGuestLoading(true);
    try {
      const res = await callGuestApi('guest-request', { inviteCode: code, name });
      setGuestPhase('waiting');
      const startedAt = Date.now();
      pollRef.current = setInterval(async () => {
        if (pollBusyRef.current) return;
        if (Date.now() - startedAt > GUEST_WAIT_LIMIT_MS) {
          stopPolling();
          setGuestPhase('error');
          setGuestError('انتهت مهلة الانتظار. يمكنك إرسال طلب جديد.');
          return;
        }
        pollBusyRef.current = true;
        try {
          const st = await callGuestApi('guest-status', {
            requestId: res.requestId,
            pollToken: res.pollToken
          });
          if (st.status === 'approved') {
            stopPolling();
            const join = await callGuestApi('guest-join', {
              requestId: res.requestId,
              pollToken: res.pollToken
            });
            setGuestData({ ...join, requestId: res.requestId, pollToken: res.pollToken });
            setGuestPhase('approved');
          } else if (st.status === 'rejected') {
            stopPolling();
            setGuestPhase('rejected');
          } else if (st.active === false) {
            stopPolling();
            setGuestPhase('error');
            setGuestError('انتهت الحصة قبل الموافقة');
          }
        } catch (e) {
          /* تجاهل الأخطاء المؤقتة */
        } finally {
          pollBusyRef.current = false;
        }
      }, 2500);
    } catch (e) {
      setGuestError(e.message || 'تعذر إرسال الطلب');
    } finally {
      setGuestLoading(false);
    }
  };

  /* ---------- تسجيل الدخول (نفس المنطق السابق بدون أي تغيير في البيانات) ---------- */
  const handleAuth = async (e) => {
    e.preventDefault();
    if (loading) return;

    if (lockLeft > 0) {
      failWith(`تم إيقاف المحاولات مؤقتاً لحمايتك. يمكنك المحاولة بعد ${formatWait(lockLeft)}.`);
      return;
    }

    setError('');

    const cleanUsername = stripInvisible(arabicToEnglishNumber(username)).trim().toLowerCase();
    if (!cleanUsername) {
      failWith('يرجى إدخال اسم المستخدم');
      return;
    }
    if (!password) {
      failWith('يرجى إدخال كلمة المرور');
      return;
    }

    setLoading(true);

    try {
      const email = `${cleanUsername}@readandrise.com`;
      let firebaseUser = null;
      let docId = null;
      let profile = null;

      firebaseUser = await loginViaServer(cleanUsername, password, email);
      writeGuard({ until: 0 });

      const q = query(collection(db, 'profiles'), where('username', '==', cleanUsername));
      const querySnapshot = await getDocs(q);
      if (querySnapshot.empty) {
        failWith('بيانات الحساب غير موجودة في قاعدة البيانات. يرجى التواصل مع المعلم.');
        setLoading(false);
        return;
      }
      docId = querySnapshot.docs[0].id;
      profile = querySnapshot.docs[0].data();

      if (profile.isFrozen) {
        onFrozen({
          id: docId,
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          username: profile.username,
          role: profile.role,
          name: profile.name,
          phone: profile.phone,
          classIds: profile.classIds || []
        });
        setLoading(false);
        return;
      }

      if (profile.role === 'system_manager') {
        onLogin({
          id: docId,
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          role: profile.role,
          username: profile.username,
          name: profile.name,
          isProfileComplete: true,
          canPublishAnnouncements: profile.canPublishAnnouncements !== false
        });
        setLoading(false);
        return;
      }

      if (profile.role === 'supervisor') {
        if (!profile.isProfileComplete) {
          onCompleteProfile({
            id: docId,
            uid: firebaseUser.uid,
            email: firebaseUser.email,
            username: profile.username || cleanUsername,
            ...profile
          });
          setLoading(false);
          return;
        }
        onLogin({
          id: docId,
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          role: profile.role,
          username: profile.username,
          name: profile.name,
          gender: profile.gender,
          age: profile.age,
          phone: profile.phone,
          classIds: [],
          isProfileComplete: true,
          canPublishAnnouncements: profile.canPublishAnnouncements !== false
        });
        setLoading(false);
        return;
      }

      if (!profile.isProfileComplete) {
        onCompleteProfile({
          id: docId,
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          username: profile.username || cleanUsername,
          ...profile
        });
        setLoading(false);
        return;
      }

      onLogin({
        id: docId,
        uid: firebaseUser.uid,
        email: firebaseUser.email,
        role: profile.role,
        username: profile.username,
        name: profile.name,
        gender: profile.gender,
        age: profile.age,
        phone: profile.phone,
        classIds: profile.classIds || [],
        isProfileComplete: true
      });
    } catch (err) {
      logError(err);
      if (err.code === 'rr/locked') {
        applyServerLock(err.retryAfterSec);
        setError('');
        triggerShake();
      } else if (err.code === 'auth/invalid-credential') {
        const left = Number(err.remaining);
        const hint = left > 0 && left <= 2 ? `\nتبقّى لك ${attemptsWord(left)} قبل الإيقاف المؤقت لمدة 45 دقيقة.` : '';
        failWith('اسم المستخدم أو كلمة المرور غير صحيحة. يرجى التحقق والمحاولة مرة أخرى.' + hint);
      } else if (err.code === 'auth/too-many-requests') {
        failWith('تم حظر الحساب مؤقتاً بسبب كثرة المحاولات. يرجى المحاولة بعد قليل.');
      } else if (err.code === 'auth/user-disabled') {
        failWith('هذا الحساب معطّل. يرجى التواصل مع الإدارة.');
      } else if (err.code === 'rr/no-profile') {
        failWith('بيانات الحساب غير موجودة في قاعدة البيانات. يرجى التواصل مع المعلم.');
      } else if (err.code === 'auth/network-request-failed') {
        failWith('فشل الاتصال بالإنترنت. تحقق من اتصالك وحاول مجدداً.');
      } else {
        failWith('تعذّر تسجيل الدخول الآن. يرجى المحاولة بعد قليل أو التواصل مع الإدارة.');
      }
    } finally {
      setLoading(false);
    }
  };

  /* ---------- استعادة بيانات الدخول (نفس التحقق السابق) ---------- */
  const closeResetModal = useCallback(() => {
    setShowResetModal(false);
    setResetError('');
  }, []);

  const handleResetRequest = async () => {
    if (resetLoading) return;
    setResetError('');
    const name = sanitizeInput(resetName.trim());
    const gender = sanitizeInput(resetGender.trim());
    const age = sanitizeInput(arabicToEnglishNumber(resetAge.trim()));
    const rawPhone = sanitizeInput(arabicToEnglishNumber(resetPhone.trim()));
    const serial = sanitizeInput(arabicToEnglishNumber(resetSerial.trim()));

    if (!name || !gender || !age || !rawPhone || !serial) {
      setResetError('جميع الحقول مطلوبة.');
      return;
    }

    const phoneDigits = rawPhone.replace(/[^\d]/g, '');
    const phone = phoneDigits.startsWith('00') ? phoneDigits.substring(2) : phoneDigits;
    if (phone.startsWith('0')) {
      setResetError('يرجى إدخال رقم الهاتف مع رمز الدولة بدون صفر بادئ.\nمثال: 9627XXXXXXXX');
      return;
    }
    if (phone.length < 10 || phone.length > 15) {
      setResetError('رقم الهاتف غير صالح. يرجى إدخال الرقم مع رمز الدولة (10 إلى 15 رقماً).');
      return;
    }

    const ageNum = parseInt(age, 10);
    if (isNaN(ageNum) || ageNum < 1 || ageNum > 99) {
      setResetError('العمر يجب أن يكون رقماً بين 1 و 99.');
      return;
    }

    if (serial.length < 4) {
      setResetError('الرقم التسلسلي غير صالح (على الأقل 4 أرقام).');
      return;
    }

    setResetLoading(true);
    try {
      await createPasswordResetRequest({
        submittedName: name,
        submittedGender: gender,
        submittedAge: ageNum,
        submittedPhone: phone,
        submittedSerialNumber: serial
      });

      toast.success(
        'تم إرسال طلبك. سيتم إرسال تفاصيل إعادة تعيين بيانات الدخول عبر واتساب إلى الرقم المسجل بالرقم التسلسلي في حال الموافقة على الطلب.',
        { duration: 9000 }
      );
      setShowResetModal(false);
      setResetName('');
      setResetGender('');
      setResetAge('');
      setResetPhone('');
      setResetSerial('');
    } catch (err) {
      logError(err);
      setResetError('فشل إرسال الطلب: ' + (err.message || 'خطأ غير معروف'));
    } finally {
      setResetLoading(false);
    }
  };

  const guestCanClose = guestPhase !== 'waiting';
  const resetDialogRef = useDialog(showResetModal, closeResetModal);
  const guestDialogRef = useDialog(showGuestModal && guestPhase !== 'approved', closeGuestModal, guestCanClose);

  const onPasswordKey = (e) => {
    if (e.getModifierState) setCapsOn(e.getModifierState('CapsLock'));
  };

  const locked = lockLeft > 0;

  /* =========================================================
     الواجهة
     ========================================================= */
  return (
    <div className="lg-root" dir="rtl">
      <main className="lg-form-panel">
        <div className="lg-mobile-art" aria-hidden="true">
          <BrandArt />
        </div>
        <div className="lg-form-wrap">
          {/* شعار الجوال والآيباد */}
          <div className="lg-mobile-brand lg-in" style={{ '--i': 0 }}>
            <span className="lg-logo-chip">
              <img src="/images/logo.png" alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            </span>
            <span className="lg-wordmark">
              <b>اقرآ وارتق</b>
              <span>المنصة الإلكترونية</span>
            </span>
          </div>

          <div className="lg-head lg-in" style={{ '--i': 1 }}>
            <h1 className="lg-title">تسجيل الدخول</h1>
            <p className="lg-sub">أدخل بيانات حسابك للمتابعة إلى حصصك ودروسك.</p>
          </div>

          <form onSubmit={handleAuth} noValidate aria-busy={loading}>
            <div className="lg-fields" ref={formRef}>
              <div className="lg-in" style={{ '--i': 2 }}>
                <Field
                  id="lg-username"
                  label="اسم المستخدم"
                  icon={<LuUser />}
                  type="text"
                  dir="ltr"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  maxLength={64}
                  readOnly={loading}
                />
              </div>

              <div className="lg-in" style={{ '--i': 3 }}>
                <Field
                  id="lg-password"
                  label="كلمة المرور"
                  icon={<LuLock />}
                  hasTrailing
                  type={showPassword ? 'text' : 'password'}
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={onPasswordKey}
                  onKeyUp={onPasswordKey}
                  onBlur={() => setCapsOn(false)}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  maxLength={128}
                  readOnly={loading}
                  trailing={(
                    <button
                      type="button"
                      className="lg-trail"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                      aria-pressed={showPassword}
                    >
                      <Ico>{showPassword ? <LuEyeOff /> : <LuEye />}</Ico>
                    </button>
                  )}
                />
              </div>

              {capsOn && (
                <p className="lg-hint" role="status">
                  <Ico><LuTriangleAlert /></Ico>
                  <span>زر الحروف الكبيرة (Caps Lock) مفعّل.</span>
                </p>
              )}

              {(error || locked) && (
                <div className="lg-alert" role="alert">
                  <Ico><LuCircleAlert /></Ico>
                  <span>
                    {locked
                      ? `تم إيقاف المحاولات مؤقتاً لحمايتك. يمكنك المحاولة بعد ${formatWait(lockLeft)}.`
                      : error}
                  </span>
                </div>
              )}

              <div className="lg-in" style={{ '--i': 4 }}>
                <button type="submit" className="lg-btn lg-btn-primary" disabled={loading || locked}>
                  {loading ? (
                    <>
                      <Ico className="lg-spin"><LuLoaderCircle /></Ico>
                      <span>جاري التحقق...</span>
                    </>
                  ) : (
                    <>
                      <span>تسجيل الدخول</span>
                      <Ico className="lg-arrow"><LuArrowLeft /></Ico>
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>

          <div className="lg-in" style={{ '--i': 5, marginTop: 14 }}>
            <div className="lg-row">
              <button type="button" className="lg-link" onClick={() => setShowResetModal(true)}>
                <Ico><LuKeyRound /></Ico>
                <span>نسيت كلمة المرور أو اسم المستخدم؟</span>
              </button>
            </div>

            <div className="lg-divider" aria-hidden="true">أو</div>

            <button
              type="button"
              className="lg-btn lg-btn-ghost"
              onClick={() => { resetGuestState(); setShowGuestModal(true); }}
            >
              <Ico><LuVideo /></Ico>
              <span>الدخول إلى حصة كضيف</span>
            </button>

            <button
              type="button"
              className="lg-btn lg-btn-ghost"
              onClick={() => setShowMuqriaModal(true)}
            >
              <Ico><LuVideo /></Ico>
              <span>الدخول إلى مقرئة برمز</span>
            </button>
          </div>

          <footer className="lg-foot lg-in" style={{ '--i': 6 }}>
            <button type="button" className="lg-link" onClick={() => setShowSupport(true)}>
              <Ico><LuLifeBuoy /></Ico>
              <span>تحتاج مساعدة؟ الدعم الفني</span>
            </button>
            <p className="lg-copy">جميع الحقوق محفوظة © 2026 لصالح المبرمج همام هاني محمد علي</p>
          </footer>
        </div>
      </main>

      <BrandPanel />

      <SupportDialog open={showSupport} onClose={() => setShowSupport(false)} />

      {/* نافذة استعادة بيانات الدخول */}
      {showResetModal && (
        <div className="lg-overlay fixed inset-0 flex items-center justify-center" onClick={closeResetModal}>
          <div
            className="lg-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lg-reset-title"
            tabIndex={-1}
            ref={resetDialogRef}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="lg-dialog-head">
              <span className="lg-dialog-ico"><LuKeyRound /></span>
              <h3 className="lg-dialog-title" id="lg-reset-title">استعادة بيانات الدخول</h3>
              <button type="button" className="lg-close" onClick={closeResetModal} aria-label="إغلاق">
                <Ico><LuX /></Ico>
              </button>
            </div>

            <p className="lg-dialog-text">
              أدخل بياناتك للتحقق. سيصل طلبك إلى المشرفين لمراجعته، وفي حال الموافقة ستصلك بيانات الدخول الجديدة عبر واتساب.
            </p>

            <div className="lg-stack">
              <Field
                id="lg-reset-name"
                label="الاسم الكامل"
                type="text"
                value={resetName}
                onChange={(e) => setResetName(e.target.value)}
                autoComplete="off"
                maxLength={80}
              />

              <div>
                <span className="lg-small-label" id="lg-gender-label">الجنس</span>
                <div className="lg-seg" role="radiogroup" aria-labelledby="lg-gender-label">
                  {['ذكر', 'أنثى'].map((g) => (
                    <button
                      key={g}
                      type="button"
                      role="radio"
                      aria-checked={resetGender === g}
                      className={`lg-seg-btn ${resetGender === g ? 'is-on' : ''}`}
                      onClick={() => setResetGender(g)}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lg-two">
                <Field
                  id="lg-reset-age"
                  label="العمر"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  value={resetAge}
                  onChange={(e) => setResetAge(e.target.value)}
                  autoComplete="off"
                  maxLength={3}
                />
                <Field
                  id="lg-reset-serial"
                  label="الرقم التسلسلي"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  value={resetSerial}
                  onChange={(e) => setResetSerial(e.target.value)}
                  autoComplete="off"
                  maxLength={12}
                />
              </div>

              <div>
                <Field
                  id="lg-reset-phone"
                  label="رقم الهاتف للتواصل"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  value={resetPhone}
                  onChange={(e) => setResetPhone(e.target.value)}
                  autoComplete="off"
                  maxLength={20}
                />
                <p className="lg-field-note">مثال: 9627XXXXXXXX — أدخل الرقم مع رمز الدولة، بدون + وبدون صفر بادئ.</p>
              </div>

              <div className="lg-notice">
                <Ico><LuInfo /></Ico>
                <span>بعد إرسال الطلب سيراجعه المشرفون، وفي حال الموافقة ستصلك بيانات الدخول الجديدة عبر واتساب على الرقم المسجل في النظام.</span>
              </div>

              {resetError && (
                <div className="lg-alert" role="alert">
                  <Ico><LuCircleAlert /></Ico>
                  <span>{resetError}</span>
                </div>
              )}

              <div className="lg-actions">
                <button type="button" className="lg-btn lg-btn-quiet" onClick={closeResetModal}>إلغاء</button>
                <button type="button" className="lg-btn lg-btn-primary" onClick={handleResetRequest} disabled={resetLoading}>
                  {resetLoading ? (
                    <>
                      <Ico className="lg-spin"><LuLoaderCircle /></Ico>
                      <span>جاري الإرسال...</span>
                    </>
                  ) : (
                    <span>إرسال الطلب</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* الدخول إلى مقرئة برمز من 8 أرقام */}
      {showMuqriaModal && <MuqriaJoinModal onClose={() => setShowMuqriaModal(false)} />}

      {/* نافذة الدخول كضيف */}
      {showGuestModal && guestPhase !== 'approved' && (
        <div
          className="lg-overlay fixed inset-0 flex items-center justify-center"
          onClick={() => { if (guestCanClose) closeGuestModal(); }}
        >
          <div
            className="lg-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lg-guest-title"
            tabIndex={-1}
            ref={guestDialogRef}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="lg-dialog-head">
              <span className="lg-dialog-ico"><LuVideo /></span>
              <h3 className="lg-dialog-title" id="lg-guest-title">الدخول كضيف</h3>
              {guestCanClose && (
                <button type="button" className="lg-close" onClick={closeGuestModal} aria-label="إغلاق">
                  <Ico><LuX /></Ico>
                </button>
              )}
            </div>

            {guestPhase === 'form' && (
              <div className="lg-stack">
                <Field
                  id="lg-guest-code"
                  label="رقم الحصة"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  value={guestCode}
                  onChange={(e) => setGuestCode(e.target.value)}
                  autoComplete="off"
                  maxLength={20}
                />
                <Field
                  id="lg-guest-name"
                  label="اسمك"
                  type="text"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  autoComplete="off"
                  maxLength={60}
                />

                <div className="lg-notice">
                  <Ico><LuTriangleAlert /></Ico>
                  <span>الضيف لا يستطيع التحدث أو فتح الكاميرا أو استخدام الدردشة. يمكنك الاستماع فقط ثم الخروج.</span>
                </div>

                {guestError && (
                  <div className="lg-alert" role="alert">
                    <Ico><LuCircleAlert /></Ico>
                    <span>{guestError}</span>
                  </div>
                )}

                <div className="lg-actions">
                  <button type="button" className="lg-btn lg-btn-quiet" onClick={closeGuestModal}>إلغاء</button>
                  <button type="button" className="lg-btn lg-btn-primary" onClick={submitGuestRequest} disabled={guestLoading}>
                    {guestLoading ? (
                      <>
                        <Ico className="lg-spin"><LuLoaderCircle /></Ico>
                        <span>جاري الإرسال...</span>
                      </>
                    ) : (
                      <span>إرسال الطلب</span>
                    )}
                  </button>
                </div>
              </div>
            )}

            {guestPhase === 'waiting' && (
              <div className="lg-state">
                <span className="lg-state-ico is-wait"><LuClock /></span>
                <p>تم إرسال طلبك للمعلم. بانتظار الموافقة...</p>
                <button type="button" className="lg-link" onClick={closeGuestModal}>إلغاء الطلب</button>
              </div>
            )}

            {guestPhase === 'rejected' && (
              <div className="lg-state">
                <span className="lg-state-ico is-bad"><LuCircleX /></span>
                <p>تم رفض طلب الدخول.</p>
                <button type="button" className="lg-btn lg-btn-quiet" onClick={closeGuestModal}>إغلاق</button>
              </div>
            )}

            {guestPhase === 'error' && (
              <div className="lg-state">
                <span className="lg-state-ico is-bad"><LuTriangleAlert /></span>
                <p>{guestError}</p>
                <button type="button" className="lg-btn lg-btn-quiet" onClick={closeGuestModal}>إغلاق</button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* الغرفة للضيف بعد الموافقة */}
      {guestPhase === 'approved' && guestData && (
        <GuestRoom
          data={guestData}
          onClose={() => {
            setGuestPhase('form');
            setGuestData(null);
            setShowGuestModal(false);
            resetGuestState();
          }}
        />
      )}
    </div>
  );
};

export default Login;
