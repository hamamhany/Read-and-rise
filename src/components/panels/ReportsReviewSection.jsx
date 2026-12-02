import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { FaExclamationTriangle, FaEye, FaTimes, FaPaperPlane, FaBan, FaDownload, FaSpinner } from 'react-icons/fa';
import { db } from '../../firebase';
import {
  collection, query, where, onSnapshot, doc, updateDoc, serverTimestamp,
  getDocs, runTransaction, limit
} from 'firebase/firestore';
import { MESSAGE_REQUEST_TYPES, REPORT_STATUS } from '../../constants';
import { createMessageRequest } from '../../services/messageRequests';
import { createAccountClosureRequest } from '../../services/reviewRequests';
import { issueWarning } from '../../services/warnings';
import { getActiveWarnings } from '../../utils/helpers';
import { sendNotificationToTeacher } from '../../utils/notifications';
import { useConfirm } from '../common/ConfirmContext';
import { LuInfo, LuMegaphone, LuTriangleAlert } from 'react-icons/lu';

const CLAIM_DURATION_MS = 10 * 60 * 1000;

const ReportsReviewSection = ({ user }) => {
  const confirm = useConfirm();
  const [reports, setReports] = useState([]);
  const [selected, setSelected] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [actionMode, setActionMode] = useState(null);
  const [description, setDescription] = useState('');
  const [closureReason, setClosureReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [hasEverLoaded, setHasEverLoaded] = useState(false);

  // استعلام بسيط جداً — type فقط (فهرس تلقائي)
  //    الفلترة (reportStatus / claimedBy) من جهة العميل — يتجنب مشاكل الفهارس
  useEffect(() => {
    const q = query(
      collection(db, 'messageRequests'),
      where('type', '==', 'report')
    );
    const unsub = onSnapshot(q, (snap) => {
      const claimed = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(d => (d.reportStatus || d.status || 'pending') === 'pending' && d.claimedBy === user.id);
      setReports(claimed);
    }, (err) => {
      console.warn('reports snapshot error:', err.message);
    });
    return () => unsub();
  }, [user.id]);

  const loadReports = async () => {
    setIsLoading(true);
    try {
      // استعلام بسيط — type فقط
      const snap = await getDocs(
        query(collection(db, 'messageRequests'), where('type', '==', 'report'))
      );
      const now = Date.now();
      const candidates = [];
      for (const d of snap.docs) {
        const data = d.data();
        if ((data.reportStatus || data.status || 'pending') !== 'pending') continue;  // فلترة على العميل (يدعم البلاغات القديمة)
        if (data.claimedBy === user.id) continue;       // المحجوز عليه من قبلنا
        const claimAge = data.claimedAt?.toMillis?.() ? now - data.claimedAt.toMillis() : Infinity;
        const isLocked = data.claimedBy && claimAge < CLAIM_DURATION_MS;
        if (!isLocked) candidates.push(d);
      }

      // ترتيب من الأحدث للأقدم
      candidates.sort((a, b) => {
        const aT = a.data().createdAt?.toMillis?.() || 0;
        const bT = b.data().createdAt?.toMillis?.() || 0;
        return bT - aT;
      });

      let claimedCount = 0;
      for (const d of candidates.slice(0, 10)) {
        if (claimedCount >= 5) break;
        try {
          await runTransaction(db, async (trans) => {
            const ref = doc(db, 'messageRequests', d.id);
            const tSnap = await trans.get(ref);
            const tData = tSnap.data();
            if (!tData || (tData.reportStatus || tData.status || 'pending') !== 'pending') throw new Error('resolved');
            const tNow = Date.now();
            const tClaimAge = tData.claimedAt?.toMillis?.() ? tNow - tData.claimedAt.toMillis() : Infinity;
            const tLocked = tData.claimedBy && tData.claimedBy !== user.id && tClaimAge < CLAIM_DURATION_MS;
            if (tLocked) throw new Error('locked');
            trans.update(ref, {
              reportStatus: 'pending',
              claimedBy: user.id,
              claimedByName: user.name || user.username || 'مشرف',
              claimedAt: serverTimestamp()
            });
          });
          claimedCount++;
        } catch (e) { /* skip */ }
      }

      setHasEverLoaded(true);
      if (claimedCount === 0) {
        toast('لا توجد بلاغات جديدة متاحة حالياً.', { icon: <LuInfo /> });
      } else {
        toast.success(`تم تحميل ${claimedCount} بلاغ جديد.`);
      }
    } catch (e) {
      console.error(e);
      toast.error('فشل تحميل البلاغات: ' + e.message);
    } finally {
      setIsLoading(false);
    }
  };

  const openReport = (r) => {
    setSelected(r);
    setActionMode(null);
    setDescription('');
    setClosureReason('');
    setShowModal(true);
  };

  const closeModal = () => {
    setShowModal(false);
    setSelected(null);
    setActionMode(null);
  };

  const resolveReport = async (actionMessage = 'تم اتخاذ إجراء بشأن البلاغ') => {
    if (!selected) return;
    try {
      await updateDoc(doc(db, 'messageRequests', selected.id), {
        reportStatus: REPORT_STATUS.RESOLVED,
        resolvedBy: user.id,
        resolvedByName: user.name || user.username || 'مشرف',
        resolvedAt: serverTimestamp()
      });

      if (selected.requestedBy) {
        await sendNotificationToTeacher(
          selected.requestedBy,
          'تحديث بشأن بلاغك',
          `تمت مراجعة بلاغك ضد الطالب (${selected.targetName}). الإجراء المتخذ: ${actionMessage}`,
          'report_update',
          selected.id
        );
      }
    } catch (err) {
      console.error('Error resolving report:', err);
    }
  };

  const handleNotice = async () => {
    if (!description.trim()) return toast.error('يرجى كتابة نص التنبيه');
    setIsSubmitting(true);
    try {
      await createMessageRequest({
        type: MESSAGE_REQUEST_TYPES.NOTICE,
        targetType: 'student',
        targetId: selected.targetId,
        targetName: selected.targetName,
        targetPhone: selected.targetPhone,
        targetClass: selected.targetClass,
        requestedBy: user.id,
        requestedByName: user.name || user.username || 'مشرف',
        payload: { description: description.trim() }
      });
      await resolveReport('تم حفظ وإرسال تنبيه تحذيري للطالب');
      toast.success('تم حفظ التنبيه التحذيري');
      closeModal();
    } catch (e) { toast.error('فشل: ' + e.message); }
    finally { setIsSubmitting(false); }
  };

  const handleWarning = async () => {
    if (!description.trim()) return toast.error('يرجى كتابة سبب الإنذار');
    setIsSubmitting(true);
    try {
      const result = await issueWarning(selected.targetId, description.trim());
      await createMessageRequest({
        type: MESSAGE_REQUEST_TYPES.WARNING,
        targetType: 'student',
        targetId: selected.targetId,
        targetName: selected.targetName,
        targetPhone: selected.targetPhone,
        targetClass: selected.targetClass,
        requestedBy: user.id,
        requestedByName: user.name || user.username || 'مشرف',
        payload: { warningNumber: result.warningNumber, description: description.trim() }
      });
      await resolveReport(`تم إصدار الإنذار رقم ${result.warningNumber} للطالب`);
      toast.success(`تم إصدار الإنذار رقم ${result.warningNumber} وحفظه للإرسال`);
      closeModal();
    } catch (e) { toast.error('فشل: ' + e.message); }
    finally { setIsSubmitting(false); }
  };

  const handleClosure = async () => {
    if (!closureReason.trim()) return toast.error('يرجى كتابة سبب الإغلاق بالعربية الفصحى');
    const ok = await confirm('تحويل للتصويت', 'هذا الطلب سيُحوّل إلى 4 مشرفين للتصويت. هل تريد المتابعة؟');
    if (!ok) return;
    setIsSubmitting(true);
    try {
      await createAccountClosureRequest({
        studentId: selected.targetId,
        studentName: selected.targetName,
        studentPhone: selected.targetPhone,
        studentClass: selected.targetClass,
        reason: closureReason.trim(),
        createdBy: user.id,
        createdByName: user.name || user.username || 'مشرف'
      });
      await resolveReport('تم تحويل الطالب لطلب إغلاق الحساب وحظره نهائياً (بانتظار التصويت)');
      toast.success('تم إنشاء طلب إغلاق الحساب — سيُرسل إلى 4 مشرفين للتصويت');
      closeModal();
    } catch (e) { toast.error('فشل: ' + e.message); }
    finally { setIsSubmitting(false); }
  };

  const handleIgnore = async () => {
    const ok = await confirm('تجاهل البلاغ', 'تجاهل هذا البلاغ وإغلاقه؟');
    if (!ok) return;
    setIsSubmitting(true);
    try {
      await resolveReport('تم تجاهل البلاغ من قبل المشرف');
      toast.success('تم تجاهل البلاغ');
      closeModal();
    } catch (e) {
      toast.error('فشل: ' + e.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedActiveWarnings = selected
    ? getActiveWarnings(selected.targetActiveWarnings || [])
    : [];

  // يبقى القسم ظاهراً مع زر التحميل ما دام لا توجد بلاغات محجوزة (حتى تصل بلاغات جديدة لاحقاً)
  if (reports.length === 0) {
    return (
      <div className="bg-gray-800/60 p-6 rounded-2xl border border-red-500/20 text-center">
        <h3 className="text-xl font-semibold text-red-300 flex items-center gap-2 mb-3 justify-center">
          <FaExclamationTriangle /> البلاغات المعلّقة
        </h3>
        <p className="text-gray-400 text-sm mb-4">
          لا يتم تحميل البلاغات تلقائياً. اضغط الزر لتحميل حتى 5 بلاغات محجوزة لك (لن يستلمها مشرف آخر لمدة 10 دقائق).
        </p>
        <button
          onClick={loadReports}
          disabled={isLoading}
          className="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-6 py-3 rounded-xl font-bold inline-flex items-center gap-2"
        >
          {isLoading ? <FaSpinner className="animate-spin" /> : <FaDownload />}
          {isLoading ? 'جاري التحميل...' : 'تحميل البلاغات'}
        </button>
      </div>
    );
  }

  return (
    <div className="bg-gray-800/60 p-6 rounded-2xl border border-red-500/20">
      <div className="flex justify-between items-center flex-wrap gap-3 mb-4">
        <h3 className="text-xl font-semibold text-red-300 flex items-center gap-2">
          <FaExclamationTriangle /> بلاغاتك المحجوزة ({reports.length})
        </h3>
        <button
          onClick={loadReports}
          disabled={isLoading}
          className="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm flex items-center gap-2"
        >
          {isLoading ? <FaSpinner className="animate-spin" /> : <FaDownload />}
          {isLoading ? 'جاري التحميل...' : 'تحميل 5 بلاغات جديدة'}
        </button>
      </div>

      {reports.length === 0 ? (
        <p className="text-gray-400 text-center py-4">لا توجد بلاغات محجوزة لك حالياً — اضغط الزر لتحميل بلاغات جديدة.</p>
      ) : (
        <div className="space-y-3 max-h-[500px] overflow-y-auto">
          {reports.map(r => (
            <div key={r.id} className="p-4 bg-black/30 rounded-xl border border-gray-700">
              <div className="flex justify-between items-start gap-3 flex-wrap">
                <div className="flex-1 min-w-0">
                  <p className="text-white text-sm">
                    <strong>ضد:</strong> {r.targetName} {r.targetClass && <span className="text-gray-400 text-xs">({r.targetClass})</span>}
                  </p>
                  <p className="text-xs text-gray-400 mt-1"><strong>مقدم البلاغ:</strong> {r.requestedByName || 'معلم'}</p>
                  <p className="text-xs text-red-200 mt-1"><strong>السبب:</strong> {r.payload?.reason || 'غير محدد'}</p>
                  <p className="text-[10px] text-gray-500 mt-1">
                    {r.createdAt?.toDate?.() ? new Date(r.createdAt.toDate()).toLocaleString('ar-EG') : ''}
                  </p>
                </div>
                <button onClick={() => openReport(r)} className="text-xs bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg flex items-center gap-1">
                  <FaEye /> مراجعة واتخاذ إجراء
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showModal && selected && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={closeModal}>
          <div className="bg-gray-900 p-6 rounded-3xl max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-red-500/30" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-bold text-red-300">مراجعة البلاغ</h3>
              <button onClick={closeModal} className="text-gray-400 hover:text-white text-2xl"><FaTimes /></button>
            </div>

            <div className="bg-gray-800/50 p-4 rounded-xl mb-4 space-y-2">
              <p className="text-sm text-gray-300"><strong>ضد:</strong> {selected.targetName}</p>
              <p className="text-sm text-gray-300"><strong>الشعبة:</strong> {selected.targetClass}</p>
              <p className="text-sm text-gray-300"><strong>مقدم البلاغ:</strong> {selected.requestedByName}</p>
              <p className="text-sm text-red-200"><strong>السبب:</strong> {selected.payload?.reason}</p>
            </div>

            {!actionMode && (
              <div className="space-y-3">
                <button onClick={() => setActionMode('notice')} className="w-full p-3 bg-yellow-600/20 hover:bg-yellow-600/30 border border-yellow-500/40 rounded-xl text-yellow-200 text-sm">
                  <LuMegaphone className="inline-block align-middle" /> تنبيه تحذيري (أخف من الإنذار)
                </button>
                <button onClick={() => setActionMode('warning')} className="w-full p-3 bg-orange-600/20 hover:bg-orange-600/30 border border-orange-500/40 rounded-xl text-orange-200 text-sm">
                  <LuTriangleAlert className="inline-block align-middle" /> إصدار إنذار رسمي
                </button>
                <button onClick={() => setActionMode('closure')} className="w-full p-3 bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 rounded-xl text-red-200 text-sm">
                  <FaBan className="inline me-2" /> إغلاق الحساب وحظر الرقم نهائياً (يحتاج موافقة 4 مشرفين)
                </button>
                <button onClick={handleIgnore} disabled={isSubmitting} className="w-full p-2 bg-gray-700 hover:bg-gray-600 rounded-xl text-gray-300 text-xs">
                  تجاهل البلاغ وإغلاقه
                </button>
              </div>
            )}

            {actionMode === 'notice' && (
              <div className="space-y-3">
                <label className="text-sm text-gray-300">نص التنبيه</label>
                <textarea className="w-full bg-gray-800 text-right p-3 border border-gray-600 rounded-lg text-white resize-none h-28" placeholder="اكتب نص التنبيه التحذيري..." value={description} onChange={e => setDescription(e.target.value)} />
                <div className="flex gap-2">
                  <button onClick={handleNotice} disabled={isSubmitting} className="flex-1 bg-yellow-600 hover:bg-yellow-700 text-white py-2 rounded-lg">
                    <FaPaperPlane className="inline me-1" /> حفظ التنبيه
                  </button>
                  <button onClick={() => setActionMode(null)} className="bg-gray-600 hover:bg-gray-700 px-4 rounded-lg text-white">رجوع</button>
                </div>
              </div>
            )}

            {actionMode === 'warning' && (
              <div className="space-y-3">
                <div className="bg-amber-500/10 p-3 rounded-lg border border-amber-500/30 text-xs text-amber-200">
                  عدد الإنذارات النشطة الحالي: <strong>{selectedActiveWarnings.length}</strong> / 3
                  {selectedActiveWarnings.length >= 3 && <p className="text-red-300 mt-1"><LuTriangleAlert className="inline-block align-middle" /> الطالب لديه 3 إنذارات نشطة. استخدم خيار الإغلاق.</p>}
                </div>
                <label className="text-sm text-gray-300">سبب الإنذار (سيُرسل لولي الأمر)</label>
                <textarea className="w-full bg-gray-800 text-right p-3 border border-gray-600 rounded-lg text-white resize-none h-28" placeholder="اكتب السبب بالعربية الفصحى..." value={description} onChange={e => setDescription(e.target.value)} />
                <div className="flex gap-2">
                  <button onClick={handleWarning} disabled={isSubmitting || selectedActiveWarnings.length >= 3} className="flex-1 bg-orange-600 hover:bg-orange-700 text-white py-2 rounded-lg disabled:opacity-50">
                    إصدار إنذار #{selectedActiveWarnings.length + 1}
                  </button>
                  <button onClick={() => setActionMode(null)} className="bg-gray-600 hover:bg-gray-700 px-4 rounded-lg text-white">رجوع</button>
                </div>
              </div>
            )}

            {actionMode === 'closure' && (
              <div className="space-y-3">
                <div className="bg-red-500/10 p-3 rounded-lg border border-red-500/30 text-xs text-red-200">
                  <LuTriangleAlert className="inline-block align-middle" /> هذا القرار سيُرسل إلى 4 مشرفين آخرين للتصويت. لا يُنفذ فوراً.
                </div>
                <label className="text-sm text-gray-300">سبب الإغلاق (بالعربية الفصحى)</label>
                <textarea className="w-full bg-gray-800 text-right p-3 border border-gray-600 rounded-lg text-white resize-none h-32" placeholder="اكتب السبب بالتفصيل..." value={closureReason} onChange={e => setClosureReason(e.target.value)} />
                <div className="flex gap-2">
                  <button onClick={handleClosure} disabled={isSubmitting} className="flex-1 bg-red-600 hover:bg-red-700 text-white py-2 rounded-lg">
                    <FaBan className="inline me-1" /> إرسال طلب الإغلاق للتصويت
                  </button>
                  <button onClick={() => setActionMode(null)} className="bg-gray-600 hover:bg-gray-700 px-4 rounded-lg text-white">رجوع</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ReportsReviewSection;