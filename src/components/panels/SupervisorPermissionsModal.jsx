// src/components/panels/SupervisorPermissionsModal.jsx
// المدير: تعديل صلاحيات كل مشرف (تفعيل/إيقاف) من مكان واحد
import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { collection, query, where, getDocs, doc, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase';

export const PERMISSION_DEFS = [
  { key: 'registrations', label: 'الموافقة على تسجيل الطلاب', hint: 'يرى طلبات التسجيل الجديدة ويوافق عليها أو يرفضها' },
  { key: 'support', label: 'الدعم الفني', hint: 'يرى تذاكر الدعم ويستلمها ويصله إشعار رسائلها' },
  { key: 'reports', label: 'مراجعة البلاغات', hint: 'يرى بلاغات الطلاب والمعلمين' },
  { key: 'resets', label: 'طلبات إعادة تعيين كلمة المرور', hint: 'ينفذ طلبات استعادة كلمات المرور' }
];

const withDefaults = (p = {}) => ({
  registrations: p.registrations !== false,
  support: p.support !== false,
  reports: p.reports !== false,
  resets: p.resets !== false
});

const SupervisorPermissionsModal = ({ isOpen, onClose }) => {
  const [loading, setLoading] = useState(false);
  const [supervisors, setSupervisors] = useState([]);   // [{ id, name, permissions }]
  const [savingId, setSavingId] = useState('');

  useEffect(() => {
    if (!isOpen) return undefined;
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const snap = await getDocs(query(collection(db, 'profiles'), where('role', '==', 'supervisor')));
        if (!alive) return;
        const list = snap.docs.map((d) => {
          const x = d.data();
          return { id: d.id, name: x.name || x.nickname || x.username || 'مشرف', permissions: withDefaults(x.permissions) };
        }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
        setSupervisors(list);
      } catch (e) {
        toast.error('تعذر تحميل المشرفين: ' + (e.message || ''));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [isOpen]);

  const toggle = async (sup, key) => {
    if (savingId) return;
    const next = { ...sup.permissions, [key]: !sup.permissions[key] };
    setSavingId(sup.id + key);
    // نعرض التغيير فوراً ونتراجع إن فشل الحفظ
    setSupervisors((prev) => prev.map((s) => (s.id === sup.id ? { ...s, permissions: next } : s)));
    try {
      await updateDoc(doc(db, 'profiles', sup.id), { permissions: next });
      toast.success(`${next[key] ? 'تم تفعيل' : 'تم إيقاف'} الصلاحية لـ ${sup.name}`);
    } catch (e) {
      setSupervisors((prev) => prev.map((s) => (s.id === sup.id ? { ...s, permissions: sup.permissions } : s)));
      toast.error('تعذر حفظ الصلاحية: ' + (e.message || ''));
    } finally {
      setSavingId('');
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose} dir="rtl">
      <div
        className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-2xl max-h-[92vh] overflow-y-auto p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-bold text-slate-800 dark:text-white">صلاحيات المشرفين</h3>
          <button type="button" onClick={onClose} className="text-slate-500 hover:text-slate-800 dark:text-gray-400 dark:hover:text-white text-2xl leading-none">×</button>
        </div>
        <p className="text-sm text-slate-500 dark:text-gray-400">
          اضغط على الصلاحية لتفعيلها أو إيقافها. يظهر التغيير للمشرف بعد إعادة فتح لوحته.
        </p>

        {loading && <p className="text-slate-500 dark:text-gray-400 text-center py-8">جاري التحميل...</p>}
        {!loading && supervisors.length === 0 && (
          <p className="text-slate-500 dark:text-gray-400 text-center py-8">لا يوجد مشرفون.</p>
        )}

        {supervisors.map((sup) => (
          <div key={sup.id} className="rounded-xl border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-700/40 p-4">
            <p className="font-bold text-slate-800 dark:text-white mb-3">{sup.name}</p>
            <div className="space-y-2">
              {PERMISSION_DEFS.map((def) => {
                const on = !!sup.permissions[def.key];
                return (
                  <button
                    key={def.key}
                    type="button"
                    onClick={() => toggle(sup, def.key)}
                    disabled={!!savingId}
                    className="w-full flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-right bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 hover:border-emerald-400 disabled:opacity-60"
                  >
                    <span>
                      <span className="block text-sm font-semibold text-slate-800 dark:text-white">{def.label}</span>
                      <span className="block text-xs text-slate-500 dark:text-gray-400">{def.hint}</span>
                    </span>
                    <span className={`shrink-0 text-xs font-bold px-3 py-1 rounded-full ${on ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'}`}>
                      {on ? 'مفعّلة' : 'موقوفة'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default SupervisorPermissionsModal;
