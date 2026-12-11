import React, { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import Portal from '../common/Portal';
import { muqriaLookup, muqriaCreate, muqriaMine, muqriaEnd } from '../../services/liveSessions';
import { formatCountdown } from '../common/MuqriaBox';
import { useConfirm } from '../common/ConfirmContext';
import { arabicToEnglishNumber } from '../../utils/helpers';

const UNITS = [
  { id: 'minutes', label: 'دقيقة', mult: 1 },
  { id: 'hours', label: 'ساعة', mult: 60 },
  { id: 'days', label: 'يوم', mult: 1440 }
];

const fmtTime = (ms) => {
  try {
    return new Intl.DateTimeFormat('ar-EG', { dateStyle: 'full', timeStyle: 'short' }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toLocaleString();
  }
};

const MuqriaCreateModal = ({ isOpen, onClose }) => {
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const [serial, setSerial] = useState('');
  const [responsible, setResponsible] = useState(null); // { id, name, role }
  const [lookupState, setLookupState] = useState('idle'); // idle | loading | found | error
  const [lookupError, setLookupError] = useState('');
  const [amount, setAmount] = useState('30');
  const [unit, setUnit] = useState('minutes');
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(null);
  const [mine, setMine] = useState([]);
  const [now, setNow] = useState(Date.now());
  const lookupSeq = useRef(0);
  const offsetRef = useRef(0);

  const loadMine = useCallback(async () => {
    try {
      const res = await muqriaMine();
      offsetRef.current = (res.serverNowMs || Date.now()) - Date.now();
      setMine(Array.isArray(res.created) ? res.created : []);
    } catch (e) { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    loadMine();
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [isOpen, loadMine]);

  // البحث عن المسؤول تلقائياً بعد توقف الكتابة
  useEffect(() => {
    setResponsible(null);
    setLookupError('');
    const q = arabicToEnglishNumber(serial).trim();
    if (q.length < 4) { setLookupState('idle'); return undefined; }
    setLookupState('loading');
    const seq = ++lookupSeq.current;
    const t = setTimeout(async () => {
      try {
        const res = await muqriaLookup(q);
        if (seq !== lookupSeq.current) return;
        setResponsible(res.responsible);
        setLookupState('found');
      } catch (e) {
        if (seq !== lookupSeq.current) return;
        setLookupState('error');
        setLookupError(e.message || 'تعذر البحث');
      }
    }, 600);
    return () => clearTimeout(t);
  }, [serial]);

  const resetForm = () => {
    setName(''); setSerial(''); setResponsible(null); setLookupState('idle');
    setAmount('30'); setUnit('minutes');
  };

  const delayMinutes = (() => {
    const n = Math.floor(Number(arabicToEnglishNumber(amount)));
    const mult = (UNITS.find((u) => u.id === unit) || UNITS[0]).mult;
    return Number.isFinite(n) && n > 0 ? n * mult : 0;
  })();

  const handleCreate = async () => {
    if (saving) return;
    if (name.trim().length < 2) return toast.error('اكتب اسم المقرئة.');
    if (!responsible) return toast.error('اكتب الرقم التسلسلي للمسؤول حتى يظهر اسمه.');
    if (delayMinutes < 1) return toast.error('حدّد بعد كم وقت تبدأ المقرئة.');

    let confirmSupervisor = false;
    if (responsible.role === 'supervisor') {
      const ok = await confirm(
        'تنبيه: المسؤول مشرف',
        `أنت توكّل المقرئة إلى المشرف "${responsible.name}" وليس إلى معلم. هل أنت متأكد أنك تريد المتابعة؟`
      );
      if (!ok) return;
      confirmSupervisor = true;
    }

    setSaving(true);
    try {
      const res = await muqriaCreate({
        name: name.trim(),
        query: arabicToEnglishNumber(serial).trim(),
        delayMinutes,
        confirmSupervisor
      });
      setCreated(res.muqria);
      toast.success('تم إنشاء المقرئة وإشعار المسؤول.');
      resetForm();
      loadMine();
    } catch (e) {
      toast.error(e.message || 'تعذر إنشاء المقرئة');
    } finally {
      setSaving(false);
    }
  };

  const handleEnd = async (m) => {
    const ok = await confirm('إنهاء المقرئة', `إنهاء مقرئة "${m.name}" نهائياً؟`);
    if (!ok) return;
    try {
      await muqriaEnd(m.id);
      toast.success('تم إنهاء المقرئة.');
      if (created && created.id === m.id) setCreated(null);
      loadMine();
    } catch (e) {
      toast.error(e.message || 'تعذر الإنهاء');
    }
  };

  const copy = async (code) => {
    try { await navigator.clipboard.writeText(code); toast.success('تم نسخ الرمز.'); }
    catch (e) { toast.error('تعذر النسخ.'); }
  };

  if (!isOpen) return null;
  const serverNow = now + offsetRef.current;
  const inputCls = 'w-full bg-slate-50 dark:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded-xl px-4 py-3 text-slate-800 dark:text-white outline-none focus:border-emerald-500';

  return (
    <Portal>
<div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose} dir="rtl">
      <div
        className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-bold text-slate-800 dark:text-white">إنشاء مقرئة</h3>
          <button type="button" onClick={onClose} className="text-slate-500 hover:text-slate-800 dark:text-gray-400 dark:hover:text-white text-2xl leading-none">×</button>
        </div>

        <div>
          <label className="block text-sm font-semibold text-slate-600 dark:text-gray-300 mb-1">اسم المقرئة</label>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="مثال: مقرئة الفجر" />
        </div>

        <div>
          <label className="block text-sm font-semibold text-slate-600 dark:text-gray-300 mb-1">المسؤول (الرقم التسلسلي)</label>
          <input
            className={`${inputCls} font-mono`}
            dir="ltr"
            inputMode="numeric"
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
            maxLength={40}
            autoComplete="off"
            placeholder="اكتب الرقم التسلسلي للمعلم"
          />
          <div className="mt-2 min-h-[1.5rem] text-sm">
            {lookupState === 'loading' && <span className="text-slate-500 dark:text-gray-400">جاري البحث...</span>}
            {lookupState === 'error' && <span className="text-red-600 dark:text-red-400">{lookupError}</span>}
            {lookupState === 'found' && responsible && (
              <span className="text-emerald-700 dark:text-emerald-300 font-bold">
                {responsible.name}{' '}
                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${responsible.role === 'supervisor' ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'}`}>
                  {responsible.role === 'supervisor' ? 'مشرف' : 'معلم'}
                </span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-gray-400 mt-1">
            للمشرف (ليس له رقم تسلسلي): اكتب اسم المستخدم الخاص به. وسيظهر لك تنبيه قبل التوكيل.
          </p>
        </div>

        <div>
          <label className="block text-sm font-semibold text-slate-600 dark:text-gray-300 mb-1">تبدأ بعد</label>
          <div className="flex gap-2">
            <input
              className={`${inputCls} font-mono`}
              dir="ltr"
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              maxLength={5}
            />
            <select className={`${inputCls} max-w-[8rem]`} value={unit} onChange={(e) => setUnit(e.target.value)}>
              {UNITS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
            </select>
          </div>
          {delayMinutes > 0 && (
            <p className="text-xs text-slate-500 dark:text-gray-400 mt-1">تبدأ حوالي: {fmtTime(Date.now() + delayMinutes * 60000)}</p>
          )}
        </div>

        <button
          type="button"
          onClick={handleCreate}
          disabled={saving}
          className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white py-3 rounded-xl font-bold"
        >
          {saving ? 'جاري الإنشاء...' : 'إنشاء المقرئة'}
        </button>

        {created && (
          <div className="rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 p-4 text-center space-y-2">
            <p className="text-sm text-slate-600 dark:text-gray-300">تم إنشاء مقرئة "{created.name}". رمز الدخول:</p>
            <p className="font-mono font-bold text-3xl tracking-[0.3em] text-slate-800 dark:text-white" dir="ltr">{created.code}</p>
            <button type="button" onClick={() => copy(created.code)} className="text-sm bg-slate-200 dark:bg-slate-600 text-slate-700 dark:text-white px-4 py-1.5 rounded-lg">نسخ الرمز</button>
          </div>
        )}

        {mine.length > 0 && (
          <div className="pt-2 border-t border-slate-200 dark:border-slate-600 space-y-3">
            <h4 className="font-bold text-slate-700 dark:text-gray-200">المقرئات التي أنشأتها</h4>
            {mine.map((m) => {
              const left = m.startAtMs - serverNow;
              return (
                <div key={m.id} className="rounded-xl bg-slate-50 dark:bg-slate-700/50 p-3 text-sm space-y-1">
                  <div className="flex justify-between gap-2">
                    <span className="font-bold text-slate-800 dark:text-white">{m.name}</span>
                    <span className="text-slate-500 dark:text-gray-400">المسؤول: {m.responsibleName}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-slate-700 dark:text-gray-200" dir="ltr">
                      {left > 0 ? formatCountdown(left) : 'بدأت'}
                    </span>
                    <span className="font-mono tracking-widest text-slate-700 dark:text-gray-200" dir="ltr">{m.code}</span>
                  </div>
                  <div className="flex gap-2 pt-1">
                    <button type="button" onClick={() => copy(m.code)} className="text-xs bg-slate-200 dark:bg-slate-600 text-slate-700 dark:text-white px-3 py-1 rounded-lg">نسخ الرمز</button>
                    <button type="button" onClick={() => handleEnd(m)} className="text-xs bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 px-3 py-1 rounded-lg">إنهاء</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
</Portal>
  );
};

export default MuqriaCreateModal;
