import React, { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { muqriaMine, muqriaJoin, muqriaEnd } from '../../services/liveSessions';
import MuqriaRoom from './MuqriaRoom';
import { useConfirm } from './ConfirmContext';

const POLL_MS = 30 * 1000;

export const formatCountdown = (ms) => {
  if (ms <= 0) return '00:00:00';
  const total = Math.floor(ms / 1000);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d > 0 ? `${d} يوم ` : ''}${pad(h)}:${pad(m)}:${pad(s)}`;
};

/**
 * خانة "مقرئتي" — تظهر فقط للمعلم/المشرف الذي وُكّلت إليه مقرئة فعلاً.
 * تعرض: اسم المقرئة + الوقت المتبقي + رمز الدخول (8 أرقام) + زر الدخول.
 */
const MuqriaBox = () => {
  const confirm = useConfirm();
  const [items, setItems] = useState([]);
  const [now, setNow] = useState(Date.now());
  const [room, setRoom] = useState(null);
  const [joiningId, setJoiningId] = useState('');
  const offsetRef = useRef(0); // فرق الساعة بين السيرفر وجهازي

  const load = useCallback(async () => {
    try {
      const res = await muqriaMine();
      offsetRef.current = (res.serverNowMs || Date.now()) - Date.now();
      setItems(Array.isArray(res.responsible) ? res.responsible : []);
    } catch (e) {
      /* خطأ مؤقت: نبقي ما هو معروض */
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    const onVis = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, [load]);

  useEffect(() => {
    if (items.length === 0) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [items.length]);

  const handleEnter = async (m) => {
    if (joiningId) return;
    setJoiningId(m.id);
    try {
      const data = await muqriaJoin(m.id);
      setRoom({ ...data, moderator: true });
    } catch (e) {
      toast.error(e.message || 'تعذر الدخول إلى المقرئة');
    } finally {
      setJoiningId('');
    }
  };

  const handleEnd = async (m) => {
    const ok = await confirm('إنهاء المقرئة', `سيتم إنهاء مقرئة "${m.name}" نهائياً ولن يستطيع أحد الدخول برمزها. هل أنت متأكد؟`);
    if (!ok) return;
    try {
      await muqriaEnd(m.id);
      toast.success('تم إنهاء المقرئة.');
      load();
    } catch (e) {
      toast.error(e.message || 'تعذر إنهاء المقرئة');
    }
  };

  const copyCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success('تم نسخ الرمز.');
    } catch (e) {
      toast.error('تعذر النسخ، انسخ الرمز يدوياً.');
    }
  };

  if (items.length === 0 && !room) return null;
  const serverNow = now + offsetRef.current;

  return (
    <>
      {items.map((m) => {
        const left = m.startAtMs - serverNow;
        const started = left <= 0;
        return (
          <div
            key={m.id}
            className="mb-6 rounded-2xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 p-5 shadow-sm"
            dir="rtl"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 mb-1">مقرئتك</p>
                <h3 className="text-xl font-bold text-slate-800 dark:text-white">{m.name}</h3>
              </div>
              <div className="text-center">
                <p className="text-xs text-slate-500 dark:text-gray-400 mb-1">
                  {started ? 'الحالة' : 'الوقت المتبقي على البدء'}
                </p>
                <p className={`font-mono font-bold text-2xl ${started ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-800 dark:text-white'}`} dir="ltr">
                  {started ? 'بدأت — الغرفة مفتوحة' : formatCountdown(left)}
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-xl px-4 py-2">
                <span className="text-xs text-slate-500 dark:text-gray-400">رمز الدخول</span>
                <span className="font-mono font-bold text-xl tracking-[0.25em] text-slate-800 dark:text-white" dir="ltr">{m.code}</span>
                <button type="button" onClick={() => copyCode(m.code)} className="text-xs bg-slate-200 dark:bg-slate-600 hover:bg-slate-300 dark:hover:bg-slate-500 text-slate-700 dark:text-white px-3 py-1 rounded-lg">
                  نسخ
                </button>
              </div>

              <button
                type="button"
                onClick={() => handleEnter(m)}
                disabled={joiningId === m.id}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-6 py-2.5 rounded-xl font-bold"
              >
                {joiningId === m.id ? 'جاري الدخول...' : (started ? 'دخول الغرفة' : 'دخول مبكر للغرفة')}
              </button>
              <button
                type="button"
                onClick={() => handleEnd(m)}
                className="bg-red-100 hover:bg-red-200 dark:bg-red-900/30 dark:hover:bg-red-900/50 text-red-700 dark:text-red-300 px-4 py-2.5 rounded-xl font-bold"
              >
                إنهاء
              </button>
            </div>
          </div>
        );
      })}

      {room && (
        <MuqriaRoom
          data={room}
          onClose={() => { setRoom(null); load(); }}
        />
      )}
    </>
  );
};

export default MuqriaBox;
