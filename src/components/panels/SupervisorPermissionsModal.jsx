// src/components/panels/SupervisorPermissionsModal.jsx
// نافذة منبثقة لتعديل صلاحيات مشرف واحد (تُفتح من زر "تعديل الصلاحيات" جنبه في إدارة المشرفين)
import React, { useState } from 'react';
import toast from 'react-hot-toast';
import Portal from '../common/Portal';
import { doc, updateDoc } from 'firebase/firestore';
import { FaTimes, FaUserCog } from 'react-icons/fa';
import { db } from '../../firebase';

export const PERMISSION_DEFS = [
  { key: 'registrations', label: 'الموافقة على تسجيل الطلاب' },
  { key: 'support', label: 'الدعم الفني' },
  { key: 'reports', label: 'الرد على البلاغات' },
  { key: 'resets', label: 'طلبات استعادة بيانات الدخول' }
];

const withDefaults = (p = {}) => ({
  registrations: p.registrations !== false,
  support: p.support !== false,
  reports: p.reports !== false,
  resets: p.resets !== false
});

const SupervisorPermissionsModal = ({ supervisor, onClose, onSaved }) => {
  const [perms, setPerms] = useState(() => withDefaults(supervisor.permissions));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await updateDoc(doc(db, 'profiles', supervisor.id), { permissions: perms });
      toast.success(`تم حفظ صلاحيات ${supervisor.name}`);
      if (onSaved) onSaved(supervisor.id, perms);
    } catch (e) {
      toast.error('تعذر حفظ الصلاحيات: ' + (e.message || ''));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Portal>
<div className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-4" onClick={onClose} dir="rtl">
      <div
        className="bg-gray-800 border border-gray-600 rounded-2xl w-full max-w-sm p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-white font-bold flex items-center gap-2"><FaUserCog /> صلاحيات {supervisor.name}</h3>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-white text-xl"><FaTimes /></button>
        </div>

        <div className="bg-gray-700/50 p-3 rounded-lg border border-gray-600 space-y-2">
          {PERMISSION_DEFS.map((def) => (
            <label key={def.key} className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={!!perms[def.key]}
                onChange={(e) => setPerms({ ...perms, [def.key]: e.target.checked })}
                className="w-4 h-4 accent-indigo-500"
              />
              {def.label}
            </label>
          ))}
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white py-2 rounded-lg text-sm font-bold"
          >
            {saving ? 'جاري الحفظ...' : 'حفظ'}
          </button>
          <button type="button" onClick={onClose} className="bg-gray-600 hover:bg-gray-700 text-white px-4 py-2 rounded-lg text-sm">
            إلغاء
          </button>
        </div>
        <p className="text-xs text-gray-400">يظهر التغيير للمشرف بعد إعادة فتح لوحته.</p>
      </div>
    </div>
</Portal>
  );
};

export default SupervisorPermissionsModal;
