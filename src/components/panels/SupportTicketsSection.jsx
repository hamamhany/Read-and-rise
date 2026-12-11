import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import {
  FaHeadset, FaSpinner, FaEye, FaChevronDown, FaArrowCircleLeft,
  FaCheckCircle, FaCheckSquare, FaSquare
} from 'react-icons/fa';
import { subscribeToUnassignedTickets, subscribeToSupervisorTickets, transferToManager } from '../../services/support';
import { SUPPORT_TICKET_STATUS } from '../../constants';
import { doc, writeBatch, serverTimestamp } from 'firebase/firestore';
import { db } from '../../firebase';
import SupportChat from '../common/SupportChat';
import Portal from '../common/Portal';
import { LuFileText, LuLightbulb, LuX } from 'react-icons/lu';

const SupportTicketsSection = ({ user }) => {
  const [unassigned, setUnassigned] = useState([]);
  const [mine, setMine] = useState([]);
  const [showExplorer, setShowExplorer] = useState(false);
  const [displayedCount, setDisplayedCount] = useState(5);
  const [selectedTicketId, setSelectedTicketId] = useState(null);

  const [selectedIds, setSelectedIds] = useState([]);
  const [loadingAction, setLoadingAction] = useState(false);

  useEffect(() => {
    // أي خطأ في جلب التذاكر (فهرس ناقص، صلاحيات...) كان يخفي القسم بصمت — الآن يظهر للمشرف
    let warned = false;
    const onErr = (err) => {
      console.error('support tickets listener failed:', err);
      if (warned) return;
      warned = true;
      toast.error('تعذر تحميل تذاكر الدعم: ' + (err && err.message ? err.message : 'خطأ غير معروف'), { duration: 20000 });
    };
    const u1 = subscribeToUnassignedTickets(setUnassigned, onErr);
    const u2 = subscribeToSupervisorTickets(user.id, setMine, onErr);
    return () => { u1(); u2(); };
  }, [user.id]);

  const handleOpenExplorer = () => {
    setDisplayedCount(5);
    setSelectedIds([]);
    setShowExplorer(true);
  };

  const loadMore = () => {
    setDisplayedCount(prev => prev + 5);
  };

  const toggleSelect = (id, e) => {
    e.stopPropagation();
    setSelectedIds(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id);
      if (prev.length >= 5) {
        toast.error('الحد الأقصى لتحديد التذاكر هو 5 في المرة الواحدة');
        return prev;
      }
      return [...prev, id];
    });
  };

  const handleBatchAction = async (action) => {
    if (selectedIds.length === 0) return;
    setLoadingAction(true);

    const idsToOpen = [...selectedIds];

    try {
      // التحويل: يستخدم transferToManager الحقيقية → تظهر كتذكرة بانتظار حل عند المدير
      if (action === 'transfer') {
        for (const id of idsToOpen) {
          await transferToManager(id, user.name || user.username || 'مشرف');
        }
        toast.success('تم تحويل التذاكر للمدير — ستظهر عنده كتذكرة بانتظار الحل');
        setSelectedIds([]);
        setShowExplorer(false);
        return;
      }

      const batch = writeBatch(db);

      idsToOpen.forEach(id => {
        const ref = doc(db, 'supportTickets', id);
        if (action === 'claim') {
          batch.update(ref, {
            assignedSupervisorId: user.id,
            assignedSupervisorName: user.name || user.username || 'مشرف',
            assignedAt: serverTimestamp(),
            status: SUPPORT_TICKET_STATUS.IN_PROGRESS,
            updatedAt: serverTimestamp(),
            unreadForSupervisor: false
          });
        } else if (action === 'close') {
          batch.update(ref, {
            status: SUPPORT_TICKET_STATUS.AUTO_CLOSED,
            closedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
      });

      await batch.commit();

      if (action === 'claim') {
        toast.success('تم استلام التذاكر المحددة');
        setSelectedIds([]);
        setShowExplorer(false);
        if (idsToOpen.length > 0) {
          setSelectedTicketId(idsToOpen[0]);
        }
        return;
      }
      if (action === 'close') toast.success('تم إغلاق التذاكر');

      setSelectedIds([]);
      setShowExplorer(false);
    } catch (error) {
      toast.error('فشل تنفيذ الإجراء: ' + error.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const displayedTickets = unassigned.slice(0, displayedCount);
  const hasMore = displayedCount < unassigned.length;

  if (
    unassigned.length === 0 &&
    mine.length === 0 &&
    !selectedTicketId &&
    !showExplorer
  ) return null;

  return (
    <div className="bg-gray-800/60 p-6 rounded-2xl border border-cyan-500/20">
      <h3 className="text-xl font-semibold text-cyan-300 flex items-center gap-2 mb-4">
        <FaHeadset /> تذاكر الدعم الفني
      </h3>

      {mine.length > 0 && (
        <div className="mb-4">
          <p className="text-sm text-cyan-200 font-bold mb-2">تذاكري النشطة ({mine.length})</p>
          <div className="space-y-2">
            {mine.map(t => (
              <div key={t.id} className="p-3 bg-black/30 rounded-lg border border-gray-700 flex justify-between items-center gap-2">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1 flex-wrap">
                    <p className="text-white text-sm font-medium truncate">{t.studentName}</p>
                    {t.status === SUPPORT_TICKET_STATUS.NEEDS_COMPLETION && (
                      <span className="text-[10px] bg-yellow-500/20 text-yellow-300 px-1.5 py-0.5 rounded whitespace-nowrap">
                        <LuFileText className="inline-block align-middle" /> بحاجة إلى إكمال
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-400">
                    {t.status === SUPPORT_TICKET_STATUS.SUPERVISOR_ENDED ? 'بانتظار تأكيد الطالب'
                      : t.status === SUPPORT_TICKET_STATUS.AWAITING_RATING ? 'بانتظار التقييم'
                      : t.status === SUPPORT_TICKET_STATUS.NEEDS_COMPLETION ? 'بحاجة إلى إكمال المحادثة'
                      : t.status === SUPPORT_TICKET_STATUS.REPORTED ? 'محوّلة للمراجعة'
                      : 'جارية'}
                  </p>
                </div>
                <div className="flex gap-1">
                  <button onClick={() => setSelectedTicketId(t.id)} className="text-xs bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg"><FaEye /> فتح</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {unassigned.length > 0 && (
        <div className="mt-4 text-center">
          <button
            onClick={handleOpenExplorer}
            className="bg-cyan-600 hover:bg-cyan-700 text-white px-6 py-2 rounded-lg font-bold w-full"
          >
            استكشاف التذاكر الجديدة ({unassigned.length})
          </button>
        </div>
      )}

      {showExplorer && (
        <Portal>
<div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[70] flex items-center justify-center p-4" onClick={() => setShowExplorer(false)}>
          <div className="bg-gray-900 rounded-3xl w-full max-w-2xl max-h-[90vh] flex flex-col border border-cyan-500/30" onClick={e => e.stopPropagation()}>

            <div className="flex justify-between items-center p-4 border-b border-gray-700">
              <h3 className="text-lg font-bold text-cyan-300">التذاكر غير المحجوزة ({unassigned.length})</h3>
              <button onClick={() => setShowExplorer(false)} className="text-gray-400 hover:text-white text-2xl"><LuX className="inline-block align-middle" /></button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <p className="text-xs text-gray-400 mb-2"><LuLightbulb className="inline-block align-middle" /> اضغط على المربع لتحديد التذاكر (بحد أقصى 5)، أو اضغط على التذكرة لفتحها وقراءتها.</p>

              {displayedTickets.map(t => {
                const isSelected = selectedIds.includes(t.id);
                return (
                  <div
                    key={t.id}
                    className={`p-3 rounded-xl border flex items-center gap-3 transition-colors cursor-pointer ${isSelected ? 'bg-cyan-900/30 border-cyan-500' : 'bg-black/30 border-gray-700 hover:border-gray-500'}`}
                    onClick={() => setSelectedTicketId(t.id)}
                  >
                    <div
                      onClick={(e) => toggleSelect(t.id, e)}
                      className="text-2xl text-cyan-400 hover:scale-110 transition-transform p-1"
                    >
                      {isSelected ? <FaCheckSquare /> : <FaSquare className="text-gray-500" />}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1 flex-wrap">
                        <p className="text-white text-sm font-medium truncate">{t.studentName}</p>
                        {t.status === SUPPORT_TICKET_STATUS.NEEDS_COMPLETION && (
                          <span className="text-[10px] bg-yellow-500/20 text-yellow-300 px-1.5 py-0.5 rounded whitespace-nowrap">
                            <LuFileText className="inline-block align-middle" /> بحاجة إلى إكمال
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-400 truncate">{t.messages?.[0]?.text}</p>
                    </div>

                    <button
                      onClick={(e) => { e.stopPropagation(); setSelectedTicketId(t.id); setShowExplorer(false); }}
                      className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg text-xs flex items-center gap-1"
                    >
                      <FaEye /> فتح
                    </button>
                  </div>
                );
              })}

              {hasMore && (
                <button
                  onClick={loadMore}
                  className="w-full py-2 text-cyan-400 hover:text-cyan-300 text-sm font-bold flex items-center justify-center gap-1 mt-2"
                >
                  <FaChevronDown /> تحميل 5 المزيد
                </button>
              )}
              {!hasMore && unassigned.length > 0 && (
                <p className="text-center text-gray-500 text-xs py-2">لقد وصلت إلى نهاية القائمة</p>
              )}
            </div>

            {selectedIds.length > 0 && (
              <div className="p-4 border-t border-gray-700 bg-gray-800 flex flex-wrap justify-between items-center gap-2">
                <span className="text-sm font-bold text-cyan-200">
                  تم تحديد {selectedIds.length} تذكرة
                </span>
                <div className="flex gap-2 flex-wrap">
                  <button
                    onClick={() => handleBatchAction('claim')}
                    disabled={loadingAction}
                    className="bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                  >
                    <FaCheckCircle /> استلام
                  </button>
                  <button
                    onClick={() => handleBatchAction('transfer')}
                    disabled={loadingAction}
                    className="bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                  >
                    <FaArrowCircleLeft /> تحويل للمدير
                  </button>
                </div>
              </div>
            )}

          </div>
        </div>
</Portal>
      )}

      {selectedTicketId && (
        <Portal>
<SupportChat
          user={user}
          ticketId={selectedTicketId}
          viewerMode="supervisor"
          fullPage
          onClose={() => setSelectedTicketId(null)}
        />
</Portal>
      )}
    </div>
  );
};

export default SupportTicketsSection;
