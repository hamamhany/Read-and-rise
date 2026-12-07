// src/components/auth/MuqriaJoinModal.jsx
// الدخول إلى مقرئة برمز من 8 أرقام + الاسم (بدون حساب) — من شاشة البداية
import React, { useEffect, useRef, useState } from 'react';
import { LuVideo, LuX, LuLoaderCircle, LuClock, LuCircleAlert } from 'react-icons/lu';
import { muqriaGuestJoin } from '../../services/liveSessions';
import { arabicToEnglishNumber, sanitizeInput } from '../../utils/helpers';
import MuqriaRoom from '../common/MuqriaRoom';
import { formatCountdown } from '../common/MuqriaBox';

const Field = ({ id, label, ...rest }) => (
  <div className="lg-field lg-field--noico lg-field--plain">
    <input id={id} placeholder=" " className="lg-input" {...rest} />
    <label htmlFor={id} className="lg-label">{label}</label>
  </div>
);

const MuqriaJoinModal = ({ onClose }) => {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [phase, setPhase] = useState('form'); // form | waiting | room
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState(null);     // { muqriaName, startAtMs }
  const [roomData, setRoomData] = useState(null);
  const [now, setNow] = useState(Date.now());
  const offsetRef = useRef(0);
  const timerRef = useRef(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; if (timerRef.current) clearTimeout(timerRef.current); };
  }, []);

  useEffect(() => {
    if (phase !== 'waiting') return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const attempt = async (cleanCode, cleanName) => {
    try {
      const res = await muqriaGuestJoin(cleanCode, cleanName);
      if (!aliveRef.current) return;
      if (res.waiting) {
        offsetRef.current = (res.serverNowMs || Date.now()) - Date.now();
        setInfo({ muqriaName: res.muqriaName, startAtMs: res.startAtMs, reason: res.reason });
        setPhase('waiting');
        if (timerRef.current) clearTimeout(timerRef.current);
        if (res.reason === 'responsible') {
          // حان الموعد لكن المسؤول لم يدخل بعد: نعيد المحاولة كل 5 ثوانٍ
          timerRef.current = setTimeout(() => attempt(cleanCode, cleanName), 5000);
        } else {
          // قبل الموعد: نحاول مجدداً عند موعد البدء بالضبط (مع هامش صغير)
          const wait = Math.max(1500, res.startAtMs - (Date.now() + offsetRef.current) + 700);
          timerRef.current = setTimeout(() => attempt(cleanCode, cleanName), Math.min(wait, 60 * 1000));
        }
        return;
      }
      setRoomData({ ...res, moderator: false });
      setPhase('room');
    } catch (e) {
      if (!aliveRef.current) return;
      setPhase('form');
      setError(e.message || 'تعذر الدخول إلى المقرئة');
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  };

  const submit = async () => {
    if (loading) return;
    setError('');
    const cleanCode = arabicToEnglishNumber(code).replace(/\s+/g, '');
    const cleanName = sanitizeInput(name.trim());
    if (!/^\d{8}$/.test(cleanCode)) { setError('رمز المقرئة يتكون من 8 أرقام.'); return; }
    if (cleanName.length < 2) { setError('اكتب اسمك (حرفان على الأقل).'); return; }
    setLoading(true);
    attempt(cleanCode, cleanName);
  };

  if (phase === 'room' && roomData) {
    return <MuqriaRoom data={roomData} onClose={onClose} />;
  }

  const left = info ? info.startAtMs - (now + offsetRef.current) : 0;

  return (
    <div className="lg-overlay fixed inset-0 flex items-center justify-center" onClick={() => { if (phase !== 'waiting') onClose(); }}>
      <div className="lg-dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="lg-dialog-head">
          <span className="lg-dialog-ico"><LuVideo /></span>
          <h3 className="lg-dialog-title">الدخول إلى مقرئة</h3>
          <button type="button" className="lg-close" onClick={onClose} aria-label="إغلاق">
            <span className="lg-ico" aria-hidden="true"><LuX /></span>
          </button>
        </div>

        {phase === 'form' && (
          <div className="lg-stack">
            <Field
              id="lg-mq-code"
              label="رمز المقرئة (8 أرقام)"
              type="text"
              inputMode="numeric"
              dir="ltr"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="off"
              maxLength={12}
            />
            <Field
              id="lg-mq-name"
              label="اسمك"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              maxLength={50}
            />
            {error && (
              <div className="lg-alert" role="alert">
                <span className="lg-ico" aria-hidden="true"><LuCircleAlert /></span>
                <span>{error}</span>
              </div>
            )}
            <div className="lg-actions">
              <button type="button" className="lg-btn lg-btn-quiet" onClick={onClose}>إلغاء</button>
              <button type="button" className="lg-btn lg-btn-primary" onClick={submit} disabled={loading}>
                {loading ? (
                  <>
                    <span className="lg-ico lg-spin" aria-hidden="true"><LuLoaderCircle /></span>
                    <span>جاري الدخول...</span>
                  </>
                ) : (
                  <span>دخول</span>
                )}
              </button>
            </div>
          </div>
        )}

        {phase === 'waiting' && info && (
          <div className="lg-state">
            <span className="lg-state-ico is-wait"><LuClock /></span>
            {info.reason === 'responsible' ? (
              <>
                <p>مقرئة "{info.muqriaName}" — بانتظار دخول المسؤول إلى الغرفة.</p>
                <p>اترك هذه الشاشة مفتوحة وستدخل تلقائياً بمجرد دخوله.</p>
              </>
            ) : (
              <>
                <p>مقرئة "{info.muqriaName}" لم تبدأ بعد.</p>
                <p dir="ltr" style={{ fontWeight: 700, fontSize: '1.6rem', letterSpacing: '0.05em' }}>
                  {formatCountdown(left)}
                </p>
                <p>اترك هذه الشاشة مفتوحة وستدخل تلقائياً عند البدء.</p>
              </>
            )}
            <button type="button" className="lg-link" onClick={onClose}>إلغاء</button>
          </div>
        )}
      </div>
    </div>
  );
};

export default MuqriaJoinModal;
