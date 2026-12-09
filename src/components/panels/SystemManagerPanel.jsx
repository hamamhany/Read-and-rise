// src/components/panels/SystemManagerPanel.jsx
import React, { useState, useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import {
  FaGlobe, FaSignOutAlt, FaUserShield, FaExclamationTriangle, FaWhatsapp,
  FaTimesCircle, FaUsers, FaTrashAlt, FaBell, FaPaperPlane,
  FaChalkboardTeacher, FaBroadcastTower, FaHourglassHalf,
  FaBan, FaChevronLeft, FaCopy, FaCheckCircle, FaRedoAlt, FaEye, FaLayerGroup,
  FaChevronDown, FaChevronUp, FaSyncAlt, FaDownload,
  FaBullhorn, FaPlus, FaSearch, FaUserGraduate, FaUserTie, FaTimes,
  FaFolderOpen, FaSpinner, FaUpload, FaClock, FaLink, FaUserClock
} from 'react-icons/fa';
import { db } from '../../firebase';
import {
  collection, query, onSnapshot, doc, serverTimestamp,
  orderBy, where, writeBatch, getCountFromServer, updateDoc,
  getDoc, setDoc, getDocs
} from 'firebase/firestore';
import { auth } from '../../services/firebaseAuth';
import { requestNotificationPermission, setupOnMessageListener, ensurePushRegistration, showDeviceNotification } from '../../utils/pushNotifications';
import { messaging } from '../../firebase';
import {
  MESSAGE_REQUEST_TYPE_LABELS, MESSAGE_REQUEST_STATUS, MESSAGE_REQUEST_TYPES,
  ANNOUNCEMENT_AUDIENCE, ANNOUNCEMENT_AUDIENCE_LABELS, SEND_ONLY_REQUEST_TYPES
} from '../../constants';
import {
  updateMessageRequestStatus, deleteMessageRequest,
  cleanupOldApprovedRequests, resendRejectedRequest
} from '../../services/messageRequests';
import {
  sendWarningMessage, sendNoticeMessage, sendActivationMessage, sendFreezeMessage,
  sendUnfreezeMessage, sendDeleteMessage, sendResetPasswordMessage,
  sendDataUpdateApprovalMessage, sendDataUpdateRejectionMessage,
  sendGeneralMessageToStudent, sendReportMessage, sendAbsenceWarningMessage,
  sendAutoFreezeMessage, sendAutoDeleteMessage, sendPasswordResetApprovalMessage,
  sendPasswordResetRejectionMessage, sendUnactivatedAccountReminderMessage,
  sendUnactivatedAccountDeletedMessage,
  sendRegistrationApprovedMessage, sendRegistrationRejectedMessage, sendRegistrationDeletedMessage,
  sendTeacherAssignmentMessage, sendTeacherReliefMessage
} from '../../utils/whatsapp';
import { deleteUserCompletely } from '../../services/accountDeletion';
import { readGlobalNextLesson, writeGlobalNextLesson } from '../../services/nextLesson';
import { updateClassGender, deleteClassById, moveStudentToClass, setStudentClasses } from '../../services/classes';
import {
  approveAnnouncement, rejectAnnouncement,
  createTargetedAnnouncement, moderateAnnouncementContent
} from '../../services/announcements';
import SystemManagerReviewsSection from './SystemManagerReviewsSection';
import ManagerSupportReviewsSection from './ManagerSupportReviewsSection';
import RequestTrackerSection from './RequestTrackerSection';
import SupervisorsManagerModal from './SupervisorsManagerModal';
import SupervisorPermissionsModal from './SupervisorPermissionsModal';
import StudentsManagerModal from './StudentsManagerModal';
import BlacklistModal from './BlacklistModal';
import SectionsManagerModal from './SectionsManagerModal';
import RegistrationLinksModal from './RegistrationLinksModal';
import TeachersWithoutClassesModal from './TeachersWithoutClassesModal';
import CountUp from '../common/CountUp';
import { useConfirm, usePrompt } from '../common/ConfirmContext';
import { sanitizeInput, arabicToEnglishNumber } from '../../utils/helpers';
import { LuCircleCheck, LuCircleX, LuGlobe, LuGraduationCap, LuHourglass, LuInfo, LuMegaphone, LuPin, LuSchool, LuShield, LuTriangleAlert, LuUsers, LuX } from 'react-icons/lu';

const computeNextGlobalLesson = (allTimes) => {
  const now = new Date();
  let nearest = null;
  for (const lt of allTimes) {
    if (!lt.time) continue;
    let d = null;
    if (lt.type === 'once') {
      const dd = new Date(lt.date);
      if (!isNaN(dd.getTime())) {
        dd.setHours(lt.time.hours, lt.time.minutes, 0, 0);
        if (dd > now) d = dd;
      }
    } else if (lt.type === 'recurring') {
      const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
      const dayIndex = days.indexOf(lt.day);
      if (dayIndex === -1) continue;
      let diff = dayIndex - now.getDay();
      if (diff < 0) diff += 7;
      if (diff === 0) {
        const t = new Date(now); t.setHours(lt.time.hours, lt.time.minutes, 0, 0);
        if (t <= now) diff = 7;
      }
      const dd = new Date(now);
      dd.setDate(now.getDate() + diff);
      dd.setHours(lt.time.hours, lt.time.minutes, 0, 0);
      d = dd;
    } else if (lt.type === 'monthly') {
      const md = parseInt(lt.monthDay);
      if (!md) continue;
      let dd = new Date(now.getFullYear(), now.getMonth(), md);
      dd.setHours(lt.time.hours, lt.time.minutes, 0, 0);
      if (dd <= now) { dd = new Date(now.getFullYear(), now.getMonth() + 1, md); dd.setHours(lt.time.hours, lt.time.minutes, 0, 0); }
      d = dd;
    }
    if (d && (!nearest || d < nearest)) nearest = d;
  }
  return nearest;
};

// أقرب موعد مع معرّف صاحبه (لحفظه في المستند العام)
const computeNearestWithTeacher = (allTimes) => {
  const now = new Date();
  let best = null;
  const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  for (const lt of allTimes) {
    if (!lt.time) continue;
    let d = null;
    if (lt.type === 'once') {
      const dd = new Date(lt.date);
      if (!isNaN(dd.getTime())) { dd.setHours(lt.time.hours, lt.time.minutes, 0, 0); if (dd > now) d = dd; }
    } else if (lt.type === 'recurring') {
      const idx = days.indexOf(lt.day);
      if (idx === -1) continue;
      let diff = idx - now.getDay(); if (diff < 0) diff += 7;
      const dd = new Date(now); dd.setDate(now.getDate() + diff); dd.setHours(lt.time.hours, lt.time.minutes, 0, 0);
      if (dd <= now) dd.setDate(dd.getDate() + 7);
      d = dd;
    } else if (lt.type === 'monthly') {
      const md = parseInt(lt.monthDay); if (!md) continue;
      let dd = new Date(now.getFullYear(), now.getMonth(), md, lt.time.hours, lt.time.minutes, 0, 0);
      if (dd <= now) dd = new Date(now.getFullYear(), now.getMonth() + 1, md, lt.time.hours, lt.time.minutes, 0, 0);
      d = dd;
    }
    if (d && (!best || d < best.date)) best = { date: d, teacherId: lt.teacherId || '' };
  }
  return best;
};

const computeActiveLectures = (allTimes) => {
  const now = new Date();
  let count = 0;
  for (const lt of allTimes) {
    if (!lt.time) continue;
    let start = null;
    if (lt.type === 'once') {
      const dd = new Date(lt.date);
      if (!isNaN(dd.getTime())) { dd.setHours(lt.time.hours, lt.time.minutes, 0, 0); start = dd; }
    } else if (lt.type === 'recurring') {
      const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
      const dayIndex = days.indexOf(lt.day);
      if (dayIndex !== now.getDay()) continue;
      const dd = new Date(now); dd.setHours(lt.time.hours, lt.time.minutes, 0, 0); start = dd;
    } else if (lt.type === 'monthly') {
      const md = parseInt(lt.monthDay);
      if (md !== now.getDate()) continue;
      const dd = new Date(now); dd.setHours(lt.time.hours, lt.time.minutes, 0, 0); start = dd;
    }
    if (start) {
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      if (now >= start && now < end) count++;
    }
  }
  return count;
};

const ACTION_TYPES = ['class_gender_change', 'class_delete', 'student_class_transfer'];

const ManagerClassPickerModal = ({ isOpen, onClose, selectedIds, onConfirm }) => {
  const [classes, setClasses] = useState([]);
  const [sections, setSections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tempSelected, setTempSelected] = useState(selectedIds || []);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setTempSelected(selectedIds || []);
    setLoading(true);
    Promise.all([
      getDocs(collection(db, 'classes')),
      getDocs(collection(db, 'sections'))
    ]).then(([clsSnap, secSnap]) => {
      setClasses(clsSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => c.sectionId));
      setSections(secSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLoading(false);
    }).catch(() => setLoading(false));
    // eslint-disable-next-line
  }, [isOpen]);

  if (!isOpen) return null;

  const sectionsMap = Object.fromEntries(sections.map(s => [s.id, s]));
  const filteredClasses = classes.filter(c => {
    if (!searchTerm) return true;
    return (c.name || '').toLowerCase().includes(searchTerm.toLowerCase());
  }).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));

  const toggle = (id) => {
    setTempSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-[80] p-4" onClick={onClose}>
      <div className="bg-white dark:bg-gray-900 rounded-3xl w-full max-w-2xl max-h-[90vh] flex flex-col border border-purple-300 dark:border-purple-500/30" onClick={e => e.stopPropagation()} dir="rtl">
        <div className="flex justify-between items-center p-5 border-b border-slate-200 dark:border-gray-700">
          <div>
            <h3 className="text-xl font-bold text-slate-900 dark:text-white">اختيار الشعب</h3>
            <p className="text-xs text-slate-500 dark:text-gray-400">{tempSelected.length} شعبة مختارة</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 dark:text-gray-400 dark:hover:text-white text-2xl"><FaTimes /></button>
        </div>

        <div className="p-4 border-b border-slate-200 dark:border-gray-700">
          <div className="relative">
            <FaSearch className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-gray-500 text-sm" />
            <input
              type="text"
              placeholder="بحث عن شعبة..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-slate-50 dark:bg-gray-800 text-right pr-9 pl-3 py-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white text-sm"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-1">
          {loading ? (
            <div className="text-center py-6">
              <FaSpinner className="animate-spin text-2xl text-gray-400 mx-auto mb-2" />
              <p className="text-slate-400 dark:text-gray-500 text-sm">جاري التحميل...</p>
            </div>
          ) : filteredClasses.length === 0 ? (
            <p className="text-center text-slate-400 dark:text-gray-500 py-6">لا توجد شعب مطابقة</p>
          ) : filteredClasses.map(cls => {
            const isSelected = tempSelected.includes(cls.id);
            const sectionName = sectionsMap[cls.sectionId]?.name || '';
            return (
              <button
                key={cls.id}
                onClick={() => toggle(cls.id)}
                className={`w-full p-3 rounded-lg border flex items-center gap-3 text-right transition ${
                  isSelected
                    ? 'bg-purple-500/15 border-purple-500 dark:bg-purple-500/20'
                    : 'bg-slate-50 dark:bg-gray-800/60 border-slate-200 dark:border-gray-700 hover:border-purple-400/50'
                }`}
              >
                <input type="checkbox" checked={isSelected} readOnly className="accent-purple-500 pointer-events-none" />
                <div className="flex-1 min-w-0">
                  <p className="text-slate-900 dark:text-white font-bold text-sm truncate">{cls.name}</p>
                  {sectionName && <p className="text-xs text-slate-500 dark:text-gray-400 mt-0.5">{sectionName}</p>}
                </div>
              </button>
            );
          })}
        </div>

        <div className="p-4 border-t border-slate-200 dark:border-gray-700 flex gap-2">
          <button onClick={onClose} className="flex-1 bg-slate-200 dark:bg-gray-700 hover:bg-slate-300 dark:hover:bg-gray-600 text-slate-900 dark:text-white py-2 rounded-lg text-sm">إلغاء</button>
          <button onClick={() => { onConfirm(tempSelected); onClose(); }} disabled={tempSelected.length === 0} className="flex-1 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white py-2 rounded-lg text-sm font-bold">
            تأكيد ({tempSelected.length})
          </button>
        </div>
      </div>
    </div>
  );
};

const SystemManagerPanel = ({ user, onLogout }) => {
  const confirm = useConfirm();
  const prompt = usePrompt();

  const [messageRequests, setMessageRequests] = useState([]);
  const [pendingAnnouncements, setPendingAnnouncements] = useState([]);
  const [allLessonTimes, setAllLessonTimes] = useState([]);
  const [nextGlobalLesson, setNextGlobalLesson] = useState(null);
  const [activeLecturesCount, setActiveLecturesCount] = useState(0);
  const [liveCountdown, setLiveCountdown] = useState({ d: 0, h: 0, m: 0, s: 0 });

  const [studentsCount, setStudentsCount] = useState(0);
  const [supervisorsCount, setSupervisorsCount] = useState(0);
  const [teachersCount, setTeachersCount] = useState(0);
  const [blacklistCount, setBlacklistCount] = useState(0);
  const [sectionsCount, setSectionsCount] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);

  const [requestsOpen, setRequestsOpen] = useState(false);
  const [requestsLoaded, setRequestsLoaded] = useState(false);
  const [requestsLoading, setRequestsLoading] = useState(false);

  const [announcementsOpen, setAnnouncementsOpen] = useState(false);
  const [announcementsLoaded, setAnnouncementsLoaded] = useState(false);

  const [lessonTimesLoaded, setLessonTimesLoaded] = useState(false);
  const [nextLessonLoaded, setNextLessonLoaded] = useState(false);
  const refetchingNextRef = useRef(false);
  const [loadingLessonTimes, setLoadingLessonTimes] = useState(false);

  const [loading, setLoading] = useState(true);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotificationsModal, setShowNotificationsModal] = useState(false);
  const [notificationIdsAtOpen, setNotificationIdsAtOpen] = useState([]);
  const [notificationsActive, setNotificationsActive] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted' && !!messaging
  );

  const [requestFilter, setRequestFilter] = useState('pending');

  const [showSupervisorsModal, setShowSupervisorsModal] = useState(false);
  const [showPermissionsModal, setShowPermissionsModal] = useState(false);
  const [showStudentsModal, setShowStudentsModal] = useState(false);
  const [showBlacklistModal, setShowBlacklistModal] = useState(false);
  const [showSectionsModal, setShowSectionsModal] = useState(false);
  const [showRegLinksModal, setShowRegLinksModal] = useState(false);
  const [showIdleTeachersModal, setShowIdleTeachersModal] = useState(false);

  const [openRequestModal, setOpenRequestModal] = useState(null);
  const [processingAction, setProcessingAction] = useState(false);

  const [showManagerAnnModal, setShowManagerAnnModal] = useState(false);
  const [managerAnnTitle, setManagerAnnTitle] = useState('');
  const [managerAnnBody, setManagerAnnBody] = useState('');
  const [managerAnnCharCount, setManagerAnnCharCount] = useState(0);
  const [managerAnnAudience, setManagerAnnAudience] = useState(ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
  const [managerAnnTargetClasses, setManagerAnnTargetClasses] = useState([]);
  const [managerAnnPublishType, setManagerAnnPublishType] = useState('now');
  const [managerAnnDelayHours, setManagerAnnDelayHours] = useState('');
  const [managerAnnDelayMinutes, setManagerAnnDelayMinutes] = useState('');
  const [managerAnnDelayError, setManagerAnnDelayError] = useState('');
  const [managerModerating, setManagerModerating] = useState(false);
  const [showManagerClassPicker, setShowManagerClassPicker] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const secsCount = await getCountFromServer(collection(db, 'sections'));
        setSectionsCount(secsCount.data().count);
      } catch (e) { console.warn('sections count failed:', e); }
    })();
  }, []);

  useEffect(() => {
    if (!user) return;
    const notifRef = collection(db, 'notifications', user.id, 'userNotifications');
    const qNotif = query(notifRef, orderBy('createdAt', 'desc'));
    const unsubscribeNotif = onSnapshot(qNotif, (snapshot) => {
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setNotifications(list);
      setUnreadCount(list.filter(n => !n.read).length);
    });
    return () => unsubscribeNotif();
  }, [user.id]);

  useEffect(() => {
    const unsub = setupOnMessageListener((payload) => {
      if (showDeviceNotification(payload)) return;
      toast.custom(() => (
        <div className="bg-white dark:bg-gray-800 text-slate-900 dark:text-white p-4 rounded-xl border border-amber-500 shadow-xl max-w-sm mx-auto">
          <strong className="block text-lg">{payload.notification?.title || payload.data?.title}</strong>
          <p className="text-sm text-slate-600 dark:text-gray-200">{payload.notification?.body || payload.data?.body}</p>
        </div>
      ), { duration: 5000 });
    });
    return () => unsub();
  }, []);

  // تسجيل جهاز هذا المستخدم لاستقبال إشعارات الهاتف تلقائياً (بدون الحاجة للضغط على الجرس)
  useEffect(() => ensurePushRegistration(user.id), [user.id]);

  useEffect(() => {
    cleanupOldApprovedRequests().catch(err => console.warn('cleanup initial failed:', err));
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [s, sup, t, bl, pc, pr] = await Promise.all([
          getCountFromServer(query(collection(db, 'profiles'), where('role', '==', 'student'))),
          getCountFromServer(query(collection(db, 'profiles'), where('role', '==', 'supervisor'))),
          getCountFromServer(query(collection(db, 'profiles'), where('role', '==', 'teacher'))),
          getCountFromServer(collection(db, 'blacklist')),
          getCountFromServer(query(collection(db, 'messageRequests'), where('status', '==', 'pending'))),
          getCountFromServer(query(collection(db, 'messageRequests'), where('status', '==', 'pending'), where('type', '==', 'report')))
        ]);
        setStudentsCount(s.data().count);
        setSupervisorsCount(sup.data().count);
        setTeachersCount(t.data().count);
        setBlacklistCount(bl.data().count);
        setPendingCount(Math.max(0, pc.data().count - pr.data().count));
      } catch (e) { console.warn('count load failed:', e); }
      finally { setLoading(false); }
    })();
  }, []);

  useEffect(() => {
    if (!requestsOpen) return;
    setRequestsLoading(true);
    const q = query(collection(db, 'messageRequests'), orderBy('createdAt', 'desc'));
    const unsub = onSnapshot(q, (snapshot) => {
      setMessageRequests(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
      setRequestsLoaded(true);
      setRequestsLoading(false);
    }, (err) => {
      console.warn('requests load failed:', err);
      setRequestsLoading(false);
    });
    return () => unsub();
  }, [requestsOpen]);

  useEffect(() => {
    if (!announcementsOpen) return;
    const q = query(collection(db, 'announcements'), orderBy('createdAt', 'desc'));
    const unsub = onSnapshot(q, (snap) => {
      const all = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setPendingAnnouncements(all.filter(a => a.status === 'pending_approval'));
      setAnnouncementsLoaded(true);
    }, (err) => {
      console.warn('announcements load failed:', err);
    });
    return () => unsub();
  }, [announcementsOpen]);

  const loadLessonTimes = async () => {
    if (lessonTimesLoaded || loadingLessonTimes) return;
    setLoadingLessonTimes(true);
    try {
      const snap = await getDocs(collection(db, 'teachers'));
      const times = [];
      snap.docs.forEach(docSnap => {
        const data = docSnap.data();
        (data.lessonTimes || []).forEach(t => times.push({ teacherId: docSnap.id, ...t }));
      });
      setAllLessonTimes(times);
      setLessonTimesLoaded(true);
    } catch (e) {
      toast.error('فشل تحميل أوقات الدروس: ' + e.message);
    } finally {
      setLoadingLessonTimes(false);
    }
  };

  // الحصة القادمة: قراءة مستند واحد. إن كان قديماً/غير موجود → إعادة بناء مرة واحدة ثم حفظه
  const loadNextLesson = async () => {
    if (refetchingNextRef.current) return;
    refetchingNextRef.current = true;
    try {
      const stored = await readGlobalNextLesson();
      if (stored && stored.at > Date.now()) {
        setNextGlobalLesson(new Date(stored.at));
      } else {
        const snap = await getDocs(collection(db, 'teachers'));
        const times = [];
        snap.docs.forEach(d => (d.data().lessonTimes || []).forEach(t => times.push({ teacherId: d.id, ...t })));
        const best = computeNearestWithTeacher(times);
        if (best) {
          setNextGlobalLesson(best.date);
          await writeGlobalNextLesson(best.date.getTime(), best.teacherId);
        } else {
          setNextGlobalLesson(null);
        }
      }
    } catch (e) {
      console.warn('next lesson load failed:', e);
    } finally {
      setNextLessonLoaded(true);
      refetchingNextRef.current = false;
    }
  };

  useEffect(() => {
    loadNextLesson();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (allLessonTimes.length === 0) { setActiveLecturesCount(0); return; }
    const tick = () => {
      setActiveLecturesCount(computeActiveLectures(allLessonTimes));
    };
    tick();
    const interval = setInterval(tick, 30000);
    return () => clearInterval(interval);
  }, [allLessonTimes]);

  useEffect(() => {
    if (!nextGlobalLesson) { setLiveCountdown({ d: 0, h: 0, m: 0, s: 0 }); return; }
    const tick = () => {
      const diff = nextGlobalLesson.getTime() - Date.now();
      if (diff <= 0) {
        setLiveCountdown({ d: 0, h: 0, m: 0, s: 0 });
        // انتهى الموعد المحفوظ → نحدّثه مرة واحدة
        setTimeout(() => { loadNextLesson(); }, 2000);
        return;
      }
      setLiveCountdown({
        d: Math.floor(diff / (1000 * 60 * 60 * 24)),
        h: Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60)),
        m: Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60)),
        s: Math.floor((diff % (1000 * 60)) / 1000)
      });
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [nextGlobalLesson]);

  const handleOpenNotifications = async () => {
    setNotificationIdsAtOpen(notifications.map(n => n.id));
    setShowNotificationsModal(true);
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      setNotificationsActive(true); return;
    }
    const ok = await requestNotificationPermission(user.id);
    setNotificationsActive(ok);
  };

  const handleCloseNotifications = async () => {
    setShowNotificationsModal(false);
    try {
      if (notificationIdsAtOpen.length > 0) {
        const batch = writeBatch(db);
        notificationIdsAtOpen.forEach(id => {
          batch.delete(doc(db, 'notifications', user.id, 'userNotifications', id));
        });
        await batch.commit();
      }
    } catch (err) { console.warn('فشل حذف الإشعارات:', err); }
    setNotificationIdsAtOpen([]);
  };

  const buildMessageText = (request) => {
    const studentObj = {
      name: request.targetName || '',
      phone: request.targetPhone || '',
      classes: request.targetClass ? request.targetClass.split(', ').map(n => ({ name: n })) : [],
      age: request.payload?.age,
      gender: request.payload?.gender,
      username: request.payload?.username || '',
      serialNumber: request.payload?.serialNumber || '',
      tempPassword: request.payload?.password
    };
    const currentDate = new Date().toLocaleDateString('ar-EG', { timeZone: 'Asia/Amman' });
    switch (request.type) {
      case 'activation':
        return `الموضوع: تأكيد تفعيل حسابك في المنصة الإلكترونية - اقرأ وارتق\n\nعزيزي الطالب ${studentObj.name}،\nالرقم التسلسلي: ${studentObj.serialNumber || 'غير مسجل'}\n  اسم المستخدم: ${request.payload?.username}\nكلمة المرور: ${request.payload?.password}\n\nسجّل الدخول من: https://read-and-rise-two.vercel.app/`;
      case 'warning':
        return `إنذار رقم ${request.payload?.warningNumber} — ${request.targetName}\nالسبب: ${request.payload?.description}\nالرقم التسلسلي: ${request.payload?.serialNumber || 'غير مسجل'}`;
      case 'notice':
        return `تنبيه تحذيري — ${request.targetName}\n${request.payload?.description}`;
      case 'general':
        return `الموضوع: ${request.payload?.subject}\n\n${request.payload?.body}`;
      case 'report':
        return `بلاغ ضد الطالب ${request.targetName}\nالسبب: ${request.payload?.reason}`;
      case 'freeze':
        return `تجميد حساب — ${request.targetName}\nالسبب: ${request.payload?.reason || 'تجاوز القوانين'}\n\nالتاريخ: ${currentDate}`;
      case 'unfreeze':
        return `فك تجميد الحساب — ${request.targetName}\n\nالتاريخ: ${currentDate}`;
      case 'delete':
        return `إشعار حذف الحساب — ${request.targetName}\nالرقم التسلسلي: ${request.payload?.serialNumber || 'غير مسجل'}`;
      case 'password_reset_approval':
        return `استعادة بيانات الدخول — ${request.targetName}\nاسم المستخدم: ${request.payload?.username}\nكلمة المرور: ${request.payload?.password}\nالرقم التسلسلي: ${request.payload?.serialNumber || '—'}`;
      case 'password_reset_rejection':
        return `رفض طلب استعادة بيانات الدخول — ${request.targetName}`;
      case 'absence_warning':
        return `إنذار غياب — ${request.targetName}\nعدد الحصص المتغيب عنها: ${request.payload?.absenceCount || 10}`;
      case 'auto_freeze':
        return `تجميد تلقائي — ${request.targetName}\nعدد الحصص المتغيب عنها: ${request.payload?.absenceCount || 13}`;
      case 'auto_delete':
        return `حذف تلقائي — ${request.targetName}`;
      case 'data_update_approval':
        return `موافقة على تعديل البيانات — ${request.targetName}`;
      case 'data_update_rejection':
        return `رفض تعديل البيانات — ${request.targetName}\nالسبب: ${request.payload?.reason || ''}`;
      case 'unactivated_account_reminder':
        return `تنبيه عدم تفعيل الحساب — ${request.targetName}\nالرقم التسلسلي: ${request.payload?.serialNumber || '—'}\nاسم المستخدم: ${request.payload?.username || '—'}\nكلمة المرور: ${request.payload?.password || '—'}`;
      case 'unactivated_account_deleted':
        return `حذف حساب غير مفعّل — ${request.targetName}\nالرقم التسلسلي: ${request.payload?.serialNumber || '—'}`;
      default:
        return `رسالة إلى ${request.targetName}`;
    }
  };

  const executeRequestAction = async (request) => {
    switch (request.type) {
      case 'freeze':
        await updateDoc(doc(db, 'profiles', request.targetId), {
          isFrozen: true, frozenAt: serverTimestamp(),
          freezeReason: request.payload?.reason || '', updatedAt: serverTimestamp()
        });
        break;
      case 'unfreeze':
        await updateDoc(doc(db, 'profiles', request.targetId), {
          isFrozen: false, frozenAt: null, updatedAt: serverTimestamp()
        });
        break;
      case 'delete':
        await deleteUserCompletely(request.targetId, { blacklistReason: request.payload?.reason || 'حذف بواسطة المدير' });
        break;
      case 'auto_delete':
      case 'unactivated_account_deleted':
        break;
      case 'password_reset_approval': {
        const idToken = await auth.currentUser.getIdToken();
        const res = await fetch('/api/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
          body: JSON.stringify({
            userId: request.targetId,
            newUsername: request.payload?.username,
            newPassword: request.payload?.password
          })
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || 'فشل تحديث بيانات الدخول');
        }
        break;
      }
      case 'class_gender_change': {
        await updateClassGender(request.payload.classId, request.payload.newGender);
        const transfers = request.payload.transfers || [];
        for (const t of transfers) {
          if (t.toClassId) {
            await moveStudentToClass(t.studentId, request.payload.classId, t.toClassId);
            await setDoc(doc(collection(db, 'notifications', t.studentId, 'userNotifications')), {
              title: 'تغيير الشعبة',
              body: `تم نقلك من شعبة "${request.payload.className}" إلى "${t.toClassName || ''}" بسبب تغيير جنس الشعبة.`,
              type: 'class_transfer', createdAt: serverTimestamp(), read: false
            });
          }
        }
        break;
      }
      case 'class_delete':
        await deleteClassById(request.payload.classId);
        break;
      case 'student_class_transfer':
        if (Array.isArray(request.payload.finalClassIds)) {
          await setStudentClasses(request.payload.studentId, request.payload.finalClassIds);
        } else {
          await moveStudentToClass(request.payload.studentId, request.payload.fromClassId, request.payload.toClassId);
        }
        await setDoc(doc(collection(db, 'notifications', request.payload.studentId, 'userNotifications')), {
          title: 'تغيير الشعبة',
          body: Array.isArray(request.payload.finalClassIds)
            ? `تم تعديل شعبك.${request.payload.addedClassIds?.length ? ` أُضيفت: ${request.payload.toClassName}.` : ''}${request.payload.removedClassIds?.length ? ` أُزيلت: ${request.payload.fromClassName}.` : ''}`
            : `تم نقلك من شعبة "${request.payload.fromClassName}" إلى "${request.payload.toClassName}".`,
          type: 'class_transfer', createdAt: serverTimestamp(), read: false
        });
        break;
      default:
        break;
    }
  };

  const handleSendWhatsApp = async (request) => {
    try {
      const studentObj = {
        name: request.targetName || '',
        phone: request.targetPhone || '',
        classes: request.targetClass ? request.targetClass.split(', ').map(n => ({ name: n })) : [],
        age: request.payload?.age,
        gender: request.payload?.gender,
        username: request.payload?.username || '',
        serialNumber: request.payload?.serialNumber || '',
        tempPassword: request.payload?.password
      };

      let success = true;
      switch (request.type) {
        case 'warning': success = sendWarningMessage(studentObj, request.payload.warningNumber, request.payload.description); break;
        case 'notice': success = sendNoticeMessage(studentObj, request.payload.description); break;
        case 'general': success = sendGeneralMessageToStudent(studentObj, request.payload.subject, request.payload.body); break;
        case 'report': success = sendReportMessage(studentObj, request.payload.reason, request.targetClass); break;
        case 'freeze': success = sendFreezeMessage(studentObj, request.payload?.reason || ''); break;
        case 'unfreeze': success = sendUnfreezeMessage(studentObj); break;
        case 'delete': success = sendDeleteMessage(studentObj); break;
        case 'reset_password': success = sendResetPasswordMessage(studentObj, request.payload.newPassword); break;
        case 'activation': success = sendActivationMessage(studentObj, request.payload.username, request.payload.password); break;
        case 'data_update_approval': success = sendDataUpdateApprovalMessage(studentObj, {}); break;
        case 'data_update_rejection': success = sendDataUpdateRejectionMessage(studentObj, request.payload?.reason); break;
        case 'absence_warning': success = sendAbsenceWarningMessage(studentObj, request.payload?.absenceCount || 10); break;
        case 'auto_freeze': success = sendAutoFreezeMessage(studentObj, request.payload?.absenceCount || 13); break;
        case 'auto_delete': success = sendAutoDeleteMessage(studentObj); break;
        case 'password_reset_approval': success = sendPasswordResetApprovalMessage(studentObj, request.payload?.username, request.payload?.password); break;
        case 'password_reset_rejection': success = sendPasswordResetRejectionMessage(studentObj); break;
        case 'unactivated_account_reminder': success = sendUnactivatedAccountReminderMessage(studentObj); break;
        case 'unactivated_account_deleted': success = sendUnactivatedAccountDeletedMessage(studentObj); break;
        case 'registration_approved': success = sendRegistrationApprovedMessage(request); break;
        case 'registration_rejected': success = sendRegistrationRejectedMessage(request); break;
        case 'registration_deleted': success = sendRegistrationDeletedMessage(request); break;
        case 'teacher_assignment': success = sendTeacherAssignmentMessage(request); break;
        case 'teacher_relief': success = sendTeacherReliefMessage(request); break;
        default:
          toast.error('نوع طلب غير معروف.');
          return;
      }
      if (!success) toast.error('لم يتم فتح واتساب.');
    } catch (e) {
      toast.error('فشل: ' + e.message);
    }
  };

  const handleMarkSent = async (request) => {
    setProcessingAction(true);
    try {
      await executeRequestAction(request);
      await deleteMessageRequest(request.id);
      toast.success('تم تنفيذ الإجراء وحذف الطلب نهائياً');
      setOpenRequestModal(null);
    } catch (e) {
      toast.error('فشل التنفيذ: ' + e.message);
    } finally {
      setProcessingAction(false);
    }
  };

  const handleRejectRequest = async (requestId) => {
    const reason = await prompt('رفض الطلب', 'سبب الرفض (اختياري):', '');
    if (reason === null) return;
    try {
      await updateMessageRequestStatus(requestId, MESSAGE_REQUEST_STATUS.REJECTED, user.id, reason || '');
      toast.success('تم رفض الطلب.');
      setOpenRequestModal(null);
    } catch (err) { toast.error('فشل الرفض: ' + err.message); }
  };

  const handleResendRejected = async (requestId) => {
    try {
      await resendRejectedRequest(requestId);
      toast.success('تم إرجاع الطلب لقائمة الانتظار');
    } catch (err) { toast.error('فشل: ' + err.message); }
  };

  const handleDeleteRequest = async (requestId) => {
    const ok = await confirm('حذف الطلب', 'هل أنت متأكد من حذف هذا الطلب نهائياً؟');
    if (!ok) return;
    try {
      await deleteMessageRequest(requestId);
      toast.success('تم حذف الطلب.');
    } catch (err) { toast.error('فشل الحذف: ' + err.message); }
  };

  const handleApproveAnnouncement = async (ann) => {
    const audLabel = ann.audienceLabel || ANNOUNCEMENT_AUDIENCE_LABELS[ann.audience] || 'الجميع';
    const ok = await confirm('نشر الإعلان', `نشر "${ann.title}" إلى: ${audLabel}؟`);
    if (!ok) return;
    try {
      await approveAnnouncement(ann.id, user.id, user.name || 'مدير');
      toast.success(`تم نشر الإعلان إلى: ${audLabel}`);
    } catch (e) {
      toast.error('فشل: ' + e.message);
    }
  };

  const handleRejectAnnouncement = async (ann) => {
    const reason = await prompt('رفض الإعلان', 'سبب الرفض:', '');
    if (reason === null) return;
    try {
      await rejectAnnouncement(ann.id, reason);
      toast.success('تم رفض الإعلان.');
    } catch (e) { toast.error('فشل: ' + e.message); }
  };

  const handleCreateManagerAnnouncement = async () => {
    const title = sanitizeInput(managerAnnTitle);
    const body = sanitizeInput(managerAnnBody);
    if (!title || !body) { toast.error('يرجى إدخال العنوان والمحتوى.'); return; }
    if (body.length > 10000) { toast.error('نص الإشعار طويل جداً (الحد الأقصى 10000 حرف).'); return; }
    if (managerAnnAudience === ANNOUNCEMENT_AUDIENCE.CLASSES && managerAnnTargetClasses.length === 0) {
      toast.error('اختر شعبة واحدة على الأقل');
      return;
    }

    let scheduledFor = null;
    if (managerAnnPublishType === 'schedule') {
      const h = parseInt(arabicToEnglishNumber(managerAnnDelayHours));
      const m = parseInt(arabicToEnglishNumber(managerAnnDelayMinutes));
      if (isNaN(h) || h < 0 || isNaN(m) || m < 0 || m > 59) {
        setManagerAnnDelayError('يرجى إدخال ساعات صحيحة (0-24) ودقائق (0-59)');
        return;
      }
      if (h === 0 && m === 0) { setManagerAnnDelayError('يرجى إدخال وقت أكبر من صفر'); return; }
      if (h > 24) { setManagerAnnDelayError('الحد الأقصى 24 ساعة.'); return; }
      setManagerAnnDelayError('');
      scheduledFor = new Date(Date.now() + h * 3600000 + m * 60000);
    }

    setManagerModerating(true);
    try {
      toast.loading('جاري فحص المحتوى بواسطة سند...', { id: 'sanad-mgr' });
      const moderationResult = await moderateAnnouncementContent(title, body);
      toast.dismiss('sanad-mgr');

      await createTargetedAnnouncement({
        title, body, scheduledFor,
        requestedBy: user.id,
        requestedByName: user.name || user.username || 'مدير',
        requestedByRole: 'system_manager',
        audience: managerAnnAudience,
        targetClassIds: managerAnnAudience === ANNOUNCEMENT_AUDIENCE.CLASSES ? managerAnnTargetClasses : [],
        moderationResult
      });

      if (moderationResult.safe && !moderationResult.error) {
        toast.success(scheduledFor ? 'المحتوى آمن — سيُنشر في الموعد' : 'المحتوى آمن — تم النشر');
      } else {
        toast.success('تم حفظ الإعلان بانتظار مراجعة');
      }

      setManagerAnnTitle(''); setManagerAnnBody(''); setManagerAnnCharCount(0);
      setManagerAnnPublishType('now'); setManagerAnnDelayHours(''); setManagerAnnDelayMinutes('');
      setManagerAnnDelayError(''); setManagerAnnAudience(ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
      setManagerAnnTargetClasses([]); setShowManagerAnnModal(false);
    } catch (e) {
      toast.dismiss('sanad-mgr');
      toast.error('فشل: ' + e.message);
    } finally {
      setManagerModerating(false);
    }
  };

  const filteredRequests = messageRequests.filter(r => {
    if (r.type === 'report') return false;
    if (requestFilter === 'all') return true;
    return r.status === requestFilter;
  });

  const pad2 = (n) => String(n).padStart(2, '0');

  const getAudienceBadge = (ann) => {
    const aud = ann.audience || 'all_students';
    const label = ann.audienceLabel || ANNOUNCEMENT_AUDIENCE_LABELS[aud] || 'الجميع';
    const AudIcon = ({ all_system: LuGlobe, all_students: LuUsers, all_teachers: LuGraduationCap, all_supervisors: LuShield, classes: LuSchool })[aud] || LuMegaphone;
    const colors = {
      all_system: 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40',
      all_students: 'text-cyan-700 dark:text-cyan-300 bg-cyan-50 dark:bg-cyan-950/40',
      all_teachers: 'text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40',
      all_supervisors: 'text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/40',
      classes: 'text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/40'
    };
    return (
      <span className={`text-xs px-2 py-0.5 rounded-full ${colors[aud] || colors.all_students}`}>
        <AudIcon className="inline-block align-middle" /> {label}
        {aud === 'classes' && ann.targetClassIds?.length > 0 && ` (${ann.targetClassIds.length})`}
      </span>
    );
  };

  if (loading) return <div className="text-center text-slate-500 dark:text-gray-400 p-8">جاري التحميل...</div>;

  return (
    <div className="container-center min-h-screen p-4 relative" dir="rtl">
      <div className="bg-white/90 dark:bg-gray-900/80 p-8 max-w-5xl w-full space-y-6 z-10 border border-gray-200 dark:border-gray-700 rounded-3xl backdrop-blur-sm shadow-xl">
        <div className="flex justify-between items-center flex-wrap gap-4 border-b border-gray-300 dark:border-gray-700 pb-4">
          <div>
            <h2 className="text-3xl font-bold text-amber-600 dark:text-amber-400 flex items-center gap-2">
              <FaUserShield /> لوحة مدير النظام
            </h2>
            <p className="text-slate-600 dark:text-gray-400 text-sm mt-1">مرحباً بك: {user.name || user.username}</p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={handleOpenNotifications} className="relative bg-slate-200 dark:bg-gray-700 hover:bg-slate-300 dark:hover:bg-gray-600 text-slate-800 dark:text-white p-2 rounded-full text-2xl transition shadow-lg">
              <FaBell />
              {unreadCount > 0 && <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center">{unreadCount}</span>}
              {notificationsActive && <span className="absolute bottom-0 right-0 w-3 h-3 bg-green-400 rounded-full border-2 border-white dark:border-gray-900 animate-pulse" />}
            </button>
            <button onClick={onLogout} className="bg-red-600 hover:bg-red-700 text-white p-2 rounded-full text-2xl transition shadow-lg"><FaSignOutAlt /></button>
          </div>
        </div>

        <div className="bg-gradient-to-br from-purple-50 to-fuchsia-50 dark:from-purple-900/30 dark:to-fuchsia-900/20 p-5 rounded-2xl border-2 border-purple-300 dark:border-purple-500/40">
          <div className="flex justify-between items-center flex-wrap gap-3">
            <div>
              <h3 className="text-xl font-semibold text-purple-800 dark:text-purple-200 flex items-center gap-2">
                <FaBullhorn /> إشعار جديد
              </h3>
              <p className="text-sm text-purple-700 dark:text-purple-300 mt-1">أرسل إعلاناً مستهدفاً (يمر بفحص سند)</p>
            </div>
            <button onClick={() => setShowManagerAnnModal(true)} className="bg-purple-600 hover:bg-purple-700 text-white py-2 px-5 rounded-lg font-bold flex items-center gap-2">
              <FaPlus /> إشعار جديد
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-gradient-to-br from-red-100 to-red-50 dark:from-red-900/50 dark:to-red-900/20 p-6 rounded-2xl border border-red-200 dark:border-red-500/30 shadow-xl">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-red-500 to-rose-600 flex items-center justify-center shadow-lg"><FaExclamationTriangle className="text-white text-xl" /></div>
              <div><p className="text-xs text-red-600 dark:text-red-300 uppercase tracking-widest font-semibold">طلبات معلّقة</p><h3 className="text-sm font-bold text-red-900 dark:text-red-100">قيد المراجعة</h3></div>
            </div>
            <p className="text-4xl font-black text-slate-900 dark:text-white"><CountUp value={pendingCount} /></p>
          </div>

          <div className="bg-gradient-to-br from-emerald-100 to-emerald-50 dark:from-emerald-900/50 dark:to-emerald-900/20 p-6 rounded-2xl border border-emerald-200 dark:border-emerald-500/30 shadow-xl">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-green-600 flex items-center justify-center shadow-lg"><FaUsers className="text-white text-xl" /></div>
              <div><p className="text-xs text-emerald-600 dark:text-emerald-300 uppercase tracking-widest font-semibold">الطلاب</p><h3 className="text-sm font-bold text-emerald-900 dark:text-emerald-100">إجمالي المسجلين</h3></div>
            </div>
            <p className="text-4xl font-black text-slate-900 dark:text-white"><CountUp value={studentsCount} /></p>
          </div>

          <div className="bg-gradient-to-br from-indigo-100 to-indigo-50 dark:from-indigo-900/50 dark:to-indigo-900/20 p-6 rounded-2xl border border-indigo-200 dark:border-indigo-500/30 shadow-xl">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500 to-blue-600 flex items-center justify-center shadow-lg"><FaUserShield className="text-white text-xl" /></div>
              <div><p className="text-xs text-indigo-600 dark:text-indigo-300 uppercase tracking-widest font-semibold">المشرفين</p><h3 className="text-sm font-bold text-indigo-900 dark:text-indigo-100">الحسابات النشطة</h3></div>
            </div>
            <p className="text-4xl font-black text-slate-900 dark:text-white"><CountUp value={supervisorsCount} /></p>
          </div>

          <div className="bg-gradient-to-br from-blue-100 to-blue-50 dark:from-blue-900/50 dark:to-blue-900/20 p-6 rounded-2xl border border-blue-200 dark:border-blue-500/30 shadow-xl">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-500 to-cyan-600 flex items-center justify-center shadow-lg"><FaChalkboardTeacher className="text-white text-xl" /></div>
              <div><p className="text-xs text-blue-600 dark:text-blue-300 uppercase tracking-widest font-semibold">المعلمين</p><h3 className="text-sm font-bold text-blue-900 dark:text-blue-100">في النظام</h3></div>
            </div>
            <p className="text-4xl font-black text-slate-900 dark:text-white"><CountUp value={teachersCount} /></p>
          </div>

          <div className="bg-gradient-to-br from-purple-100 to-purple-50 dark:from-purple-900/50 dark:to-purple-900/20 p-6 rounded-2xl border border-purple-200 dark:border-purple-500/30 shadow-xl">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-purple-500 to-fuchsia-600 flex items-center justify-center shadow-lg"><FaBroadcastTower className="text-white text-xl" /></div>
              <div><p className="text-xs text-purple-600 dark:text-purple-300 uppercase tracking-widest font-semibold">محاضرات</p><h3 className="text-sm font-bold text-purple-900 dark:text-purple-100">نشطة الآن</h3></div>
            </div>
            {lessonTimesLoaded ? (
              <p className="text-4xl font-black text-slate-900 dark:text-white"><CountUp value={activeLecturesCount} /></p>
            ) : (
              <button onClick={loadLessonTimes} disabled={loadingLessonTimes} className="text-sm text-purple-700 dark:text-purple-300 hover:text-purple-900 dark:hover:text-purple-100 font-bold inline-flex items-center gap-2 disabled:opacity-50">
                {loadingLessonTimes ? 'جاري التحميل...' : <><FaDownload /> تحميل</>}
              </button>
            )}
          </div>

          <div className="bg-gradient-to-br from-amber-100 to-amber-50 dark:from-amber-900/50 dark:to-amber-900/20 p-6 rounded-2xl border border-amber-200 dark:border-amber-500/30 shadow-xl">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-500 to-yellow-600 flex items-center justify-center shadow-lg"><FaHourglassHalf className="text-white text-xl" /></div>
              <div><p className="text-xs text-amber-600 dark:text-amber-300 uppercase tracking-widest font-semibold">الحصة القادمة</p></div>
            </div>
            {!nextLessonLoaded ? (
              <p className="text-sm text-amber-700 dark:text-amber-300 font-bold">جاري التحميل...</p>
            ) : nextGlobalLesson ? (
              <p className="text-3xl font-black text-slate-900 dark:text-white tabular-nums" dir="ltr">
                {liveCountdown.d > 0 && <span className="text-amber-600 dark:text-amber-200">{liveCountdown.d}d </span>}
                {pad2(liveCountdown.h)}:{pad2(liveCountdown.m)}:{pad2(liveCountdown.s)}
              </p>
            ) : <p className="text-2xl font-black text-slate-400 dark:text-gray-500 text-center">—</p>}
          </div>
        </div>

        <div className="bg-blue-50 dark:bg-gray-800/60 rounded-2xl border border-blue-200 dark:border-blue-500/30 overflow-hidden">
          <button onClick={() => setAnnouncementsOpen(v => !v)} className="w-full p-6 flex justify-between items-center gap-3 hover:bg-blue-100/50 dark:hover:bg-gray-700/30 transition text-right">
            <h3 className="text-xl font-semibold text-blue-700 dark:text-blue-300 flex items-center gap-2">
              <FaBroadcastTower /> إعلانات بانتظار موافقتك {announcementsLoaded && `(${pendingAnnouncements.length})`}
            </h3>
            {announcementsOpen ? <FaChevronUp className="text-blue-600 dark:text-blue-300" /> : <FaChevronDown className="text-blue-600 dark:text-blue-300" />}
          </button>

          {announcementsOpen && (
            <div className="p-6 pt-0">
              {!announcementsLoaded ? (
                <div className="text-center py-6 text-gray-400">
                  <FaSyncAlt className="animate-spin text-2xl mx-auto mb-2" />
                  <p className="text-sm">جاري التحميل...</p>
                </div>
              ) : pendingAnnouncements.length === 0 ? (
                <p className="text-slate-500 dark:text-gray-400 text-center py-4">لا توجد إعلانات معلقة.</p>
              ) : (
                <div className="space-y-3 max-h-96 overflow-y-auto">
                  {pendingAnnouncements.map(ann => (
                    <div key={ann.id} className="p-4 bg-white dark:bg-black/30 rounded-xl border border-blue-200 dark:border-blue-500/20">
                      <div className="flex justify-between items-start gap-2 flex-wrap mb-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap mb-1">
                            <p className="text-slate-900 dark:text-white font-bold">{ann.title}</p>
                            {getAudienceBadge(ann)}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-gray-400">
                            من: {ann.requestedByName || 'مشرف'}
                            {ann.requestedByRole && ` (${ann.requestedByRole === 'teacher' ? 'معلم' : ann.requestedByRole === 'supervisor' ? 'مشرف' : 'مدير'})`}
                          </p>
                          <p className="text-sm text-slate-700 dark:text-gray-300 mt-2 whitespace-pre-wrap">{ann.body}</p>
                          {ann.moderation?.reason && (
                            <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 px-2 py-1 rounded mt-2 inline-block border border-amber-300 dark:border-amber-500/30">
                              <LuTriangleAlert className="inline-block align-middle" /> سبب الإيقاف: {ann.moderation.reason}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex gap-2 mt-2 flex-wrap">
                        <button onClick={() => handleApproveAnnouncement(ann)} className="bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold">
                          <FaCheckCircle className="inline me-1" /> نشر
                        </button>
                        <button onClick={() => handleRejectAnnouncement(ann)} className="bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold">
                          <FaTimesCircle className="inline me-1" /> رفض
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <SystemManagerReviewsSection user={user} />
        <ManagerSupportReviewsSection user={user} />
        <RequestTrackerSection user={user} />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <button onClick={() => setShowSectionsModal(true)} className="bg-teal-50 dark:bg-gradient-to-br dark:from-teal-900/40 dark:to-cyan-900/20 p-5 rounded-2xl border border-teal-200 dark:border-teal-500/30 hover:border-teal-400 dark:hover:border-teal-400/60 text-right shadow-lg transition-colors">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-teal-500 to-cyan-600 flex items-center justify-center shadow-lg"><FaLayerGroup className="text-white text-xl" /></div>
                <div><p className="text-slate-900 dark:text-white font-bold">إدارة الأقسام</p><p className="text-xs text-teal-600 dark:text-teal-300 mt-0.5">{sectionsCount} قسم</p></div>
              </div>
              <FaChevronLeft className="text-teal-500 dark:text-teal-300" />
            </div>
          </button>

          <button onClick={() => setShowSupervisorsModal(true)} className="bg-indigo-50 dark:bg-gradient-to-br dark:from-indigo-900/40 dark:to-blue-900/20 p-5 rounded-2xl border border-indigo-200 dark:border-indigo-500/30 hover:border-indigo-400 dark:hover:border-indigo-400/60 text-right shadow-lg transition-colors">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500 to-blue-600 flex items-center justify-center shadow-lg"><FaUserShield className="text-white text-xl" /></div>
                <div><p className="text-slate-900 dark:text-white font-bold">إدارة المشرفين</p><p className="text-xs text-indigo-600 dark:text-indigo-300 mt-0.5">{supervisorsCount} مشرف</p></div>
              </div>
              <FaChevronLeft className="text-indigo-500 dark:text-indigo-300" />
            </div>
          </button>

          <button onClick={() => setShowPermissionsModal(true)} className="bg-amber-50 dark:bg-gradient-to-br dark:from-amber-900/40 dark:to-orange-900/20 p-5 rounded-2xl border border-amber-200 dark:border-amber-500/30 hover:border-amber-400 dark:hover:border-amber-400/60 text-right shadow-lg transition-colors">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center shadow-lg"><FaUserShield className="text-white text-xl" /></div>
                <div><p className="text-slate-900 dark:text-white font-bold">تعديل صلاحيات المشرفين</p><p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">التسجيل · الدعم · البلاغات · كلمات المرور</p></div>
              </div>
              <FaChevronLeft className="text-amber-600 dark:text-amber-300" />
            </div>
          </button>

          <button onClick={() => setShowStudentsModal(true)} className="bg-blue-50 dark:bg-gradient-to-br dark:from-blue-900/40 dark:to-cyan-900/20 p-5 rounded-2xl border border-blue-200 dark:border-blue-500/30 hover:border-blue-400 dark:hover:border-blue-400/60 text-right shadow-lg transition-colors">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-500 to-cyan-600 flex items-center justify-center shadow-lg"><FaUsers className="text-white text-xl" /></div>
                <div><p className="text-slate-900 dark:text-white font-bold">إدارة الطلاب</p><p className="text-xs text-blue-600 dark:text-blue-300 mt-0.5">{studentsCount} طالب</p></div>
              </div>
              <FaChevronLeft className="text-blue-500 dark:text-blue-300" />
            </div>
          </button>

          <button onClick={() => setShowRegLinksModal(true)} className="bg-violet-50 dark:bg-gradient-to-br dark:from-violet-900/40 dark:to-fuchsia-900/20 p-5 rounded-2xl border border-violet-200 dark:border-violet-500/30 hover:border-violet-400 dark:hover:border-violet-400/60 text-right shadow-lg transition-colors">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-500 to-fuchsia-600 flex items-center justify-center shadow-lg"><FaLink className="text-white text-xl" /></div>
                <div><p className="text-slate-900 dark:text-white font-bold">إضافة طلاب بالتسجيل الفردي</p><p className="text-xs text-violet-600 dark:text-violet-300 mt-0.5">إنشاء وإدارة روابط التسجيل</p></div>
              </div>
              <FaChevronLeft className="text-violet-500 dark:text-violet-300" />
            </div>
          </button>

          <button onClick={() => setShowIdleTeachersModal(true)} className="bg-emerald-50 dark:bg-gradient-to-br dark:from-emerald-900/40 dark:to-green-900/20 p-5 rounded-2xl border border-emerald-200 dark:border-emerald-500/30 hover:border-emerald-400 dark:hover:border-emerald-400/60 text-right shadow-lg transition-colors">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-green-600 flex items-center justify-center shadow-lg"><FaUserClock className="text-white text-xl" /></div>
                <div><p className="text-slate-900 dark:text-white font-bold">المعلمون بدون شعب</p><p className="text-xs text-emerald-600 dark:text-emerald-300 mt-0.5">التفاصيل وسجل التعديلات</p></div>
              </div>
              <FaChevronLeft className="text-emerald-500 dark:text-emerald-300" />
            </div>
          </button>

          <button onClick={() => setShowBlacklistModal(true)} className="bg-red-50 dark:bg-gradient-to-br dark:from-red-900/40 dark:to-rose-900/20 p-5 rounded-2xl border border-red-200 dark:border-red-500/30 hover:border-red-400 dark:hover:border-red-400/60 text-right shadow-lg transition-colors">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-red-500 to-rose-600 flex items-center justify-center shadow-lg"><FaBan className="text-white text-xl" /></div>
                <div><p className="text-slate-900 dark:text-white font-bold">القائمة السوداء</p><p className="text-xs text-red-600 dark:text-red-300 mt-0.5">{blacklistCount} رقم محظور</p></div>
              </div>
              <FaChevronLeft className="text-red-500 dark:text-red-300" />
            </div>
          </button>
        </div>

        <div className="bg-amber-50 dark:bg-gray-800/60 rounded-2xl border border-amber-200 dark:border-amber-500/30 overflow-hidden">
          <button onClick={() => setRequestsOpen(v => !v)} className="w-full p-6 flex justify-between items-center gap-3 hover:bg-amber-100/50 dark:hover:bg-gray-700/30 transition text-right">
            <div className="text-right">
              <h3 className="text-xl font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-2">
                <FaPaperPlane /> طلبات الرسائل والإجراءات {requestsLoaded && `(${filteredRequests.length})`}
              </h3>
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                {pendingCount > 0 ? `${pendingCount} طلب بانتظار المراجعة` : 'لا توجد طلبات معلقة حالياً'}
              </p>
            </div>
            {requestsOpen ? <FaChevronUp className="text-amber-600 dark:text-amber-300" /> : <FaChevronDown className="text-amber-600 dark:text-amber-300" />}
          </button>

          {requestsOpen && (
            <div className="px-6 pb-6 pt-0">
              {requestsLoading && !requestsLoaded ? (
                <div className="text-center py-6 text-gray-400">
                  <FaSyncAlt className="animate-spin text-2xl mx-auto mb-2" />
                  <p className="text-sm">جاري تحميل الطلبات...</p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2 mb-4">
                    <button onClick={() => setRequestFilter('pending')} className={`px-3 py-1 rounded-lg text-xs transition-colors ${requestFilter === 'pending' ? 'bg-amber-600 text-white' : 'bg-slate-200 dark:bg-gray-700 text-slate-700 dark:text-gray-300'}`}>قيد المراجعة ({messageRequests.filter(r => r.status === 'pending' && r.type !== 'report').length})</button>
                    <button onClick={() => setRequestFilter('approved')} className={`px-3 py-1 rounded-lg text-xs transition-colors ${requestFilter === 'approved' ? 'bg-green-600 text-white' : 'bg-slate-200 dark:bg-gray-700 text-slate-700 dark:text-gray-300'}`}>معتمدة</button>
                    <button onClick={() => setRequestFilter('rejected')} className={`px-3 py-1 rounded-lg text-xs transition-colors ${requestFilter === 'rejected' ? 'bg-red-600 text-white' : 'bg-slate-200 dark:bg-gray-700 text-slate-700 dark:text-gray-300'}`}>مرفوضة</button>
                    <button onClick={() => setRequestFilter('all')} className={`px-3 py-1 rounded-lg text-xs transition-colors ${requestFilter === 'all' ? 'bg-blue-600 text-white' : 'bg-slate-200 dark:bg-gray-700 text-slate-700 dark:text-gray-300'}`}>الكل</button>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-gray-500 mb-3"><LuPin className="inline-block align-middle" /> اضغط "فتح" لمراجعة الطلب — إرسال (فاتح واتساب) / تم الإرسال (تنفيذ + مسح) / رفض</p>

                  {filteredRequests.length === 0 ? (
                    <p className="text-slate-500 dark:text-gray-400 text-center py-6">لا توجد طلبات في هذا التصنيف.</p>
                  ) : (
                    <div className="space-y-3 max-h-[600px] overflow-y-auto">
                      {filteredRequests.map(request => {
                        const isPending = request.status === 'pending';
                        const isApproved = request.status === 'approved';
                        const isRejected = request.status === 'rejected';
                        const isActionType = ACTION_TYPES.includes(request.type);
                        const statusBadge = isPending ? (
                          <span className="text-xs bg-amber-500/20 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full"><LuHourglass className="inline-block align-middle" /> قيد المراجعة</span>
                        ) : isApproved ? (
                          <span className="text-xs bg-green-500/20 text-green-700 dark:text-green-300 px-2 py-0.5 rounded-full"><LuCircleCheck className="inline-block align-middle" /> تم</span>
                        ) : (
                          <span className="text-xs bg-red-500/20 text-red-700 dark:text-red-300 px-2 py-0.5 rounded-full"><LuCircleX className="inline-block align-middle" /> مرفوض</span>
                        );

                        return (
                          <div key={request.id} className="p-4 bg-white dark:bg-black/30 rounded-xl border border-gray-200 dark:border-gray-700 space-y-2">
                            <div className="flex flex-wrap justify-between items-start gap-2">
                              <div className="flex-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-amber-600 dark:text-amber-300 font-bold text-sm">{MESSAGE_REQUEST_TYPE_LABELS[request.type] || request.type}</span>
                                  {statusBadge}
                                </div>
                                <p className="text-slate-900 dark:text-white text-sm mt-1">
                                  <strong>{request.targetName}</strong>
                                  {request.targetClass && <span className="text-slate-500 dark:text-gray-400 text-xs mr-2">({request.targetClass})</span>}
                                </p>
                                <p className="text-xs text-slate-500 dark:text-gray-400 mt-0.5">مقدم من: {request.requestedByName || 'مشرف'}</p>
                                <p className="text-[10px] text-slate-400 dark:text-gray-500 mt-1">
                                  {request.createdAt?.toDate?.() ? new Date(request.createdAt.toDate()).toLocaleString('ar-EG') : ''}
                                </p>
                              </div>
                              <div className="flex flex-col gap-2">
                                {isPending && (
                                  <>
                                    {isActionType ? (
                                      <button onClick={async () => {
                                        const ok = await confirm('تنفيذ الإجراء', 'تنفيذ هذا الإجراء مباشرة؟');
                                        if (!ok) return;
                                        setProcessingAction(true);
                                        try {
                                          await executeRequestAction(request);
                                          await deleteMessageRequest(request.id);
                                          toast.success('تم التنفيذ');
                                        } catch (e) { toast.error('فشل: ' + e.message); }
                                        finally { setProcessingAction(false); }
                                      }} disabled={processingAction} className="text-xs bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg">
                                        <LuCircleCheck className="inline-block align-middle" /> موافقة وتنفيذ
                                      </button>
                                    ) : (
                                      <button onClick={() => setOpenRequestModal(request)} className="text-xs bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg">
                                        <FaEye className="inline me-1" /> فتح
                                      </button>
                                    )}
                                    <button onClick={() => handleRejectRequest(request.id)} className="text-xs bg-orange-600 hover:bg-orange-700 text-white px-3 py-1.5 rounded-lg">
                                      <FaTimesCircle className="inline me-1" /> رفض
                                    </button>
                                  </>
                                )}
                                {isRejected && (
                                  <button onClick={() => handleResendRejected(request.id)} className="text-xs bg-purple-600 hover:bg-purple-700 text-white px-3 py-1.5 rounded-lg">
                                    <FaRedoAlt className="inline me-1" /> إعادة للقائمة
                                  </button>
                                )}
                                {isApproved && (
                                  <button onClick={() => handleDeleteRequest(request.id)} className="text-xs bg-slate-500 hover:bg-slate-600 dark:bg-gray-600 dark:hover:bg-gray-700 text-white px-3 py-1.5 rounded-lg">
                                    <FaTrashAlt className="inline me-1" /> حذف
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {showManagerAnnModal && (
        <div className="fixed inset-0 bg-black/60 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowManagerAnnModal(false)}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-2xl w-full border border-purple-300 dark:border-purple-500/30 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-semibold text-purple-700 dark:text-purple-300">
                <FaBullhorn className="inline-block me-2" /> إشعار جديد من المدير
              </h3>
              <button onClick={() => setShowManagerAnnModal(false)} className="text-slate-400 hover:text-slate-700 dark:text-gray-400 dark:hover:text-white text-2xl"><FaTimes /></button>
            </div>

            <div className="bg-purple-500/10 border border-purple-300 dark:border-purple-500/20 rounded-lg p-2 text-xs text-purple-800 dark:text-purple-200 mb-3">
              <LuInfo className="inline-block align-middle" /> يتم فحص المحتوى تلقائياً بواسطة <strong>سند</strong> قبل الإرسال.
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm text-slate-700 dark:text-gray-300 mb-1">العنوان <span className="text-red-700 dark:text-red-400">*</span></label>
                <input type="text" className="w-full bg-white dark:bg-gray-800 text-right p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white" value={managerAnnTitle} onChange={(e) => setManagerAnnTitle(e.target.value)} />
              </div>

              <div>
                <label className="block text-sm text-slate-700 dark:text-gray-300 mb-1">المحتوى <span className="text-red-700 dark:text-red-400">*</span></label>
                <textarea className="w-full bg-white dark:bg-gray-800 text-right p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white resize-none h-32" value={managerAnnBody} onChange={(e) => { if (e.target.value.length <= 10000) { setManagerAnnBody(e.target.value); setManagerAnnCharCount(e.target.value.length); } else { toast.error('الحد الأقصى 10000 حرف'); } }} />
                <div className="text-xs text-slate-500 dark:text-gray-400 mt-1 text-left">{managerAnnCharCount} / 10000</div>
              </div>

              <div>
                <label className="block text-sm text-slate-700 dark:text-gray-300 mb-2">الجمهور المستهدف</label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { value: ANNOUNCEMENT_AUDIENCE.ALL_SYSTEM, icon: FaGlobe, label: 'جميع النظام' },
                    { value: ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS, icon: FaUserGraduate, label: 'جميع الطلاب' },
                    { value: ANNOUNCEMENT_AUDIENCE.ALL_TEACHERS, icon: FaChalkboardTeacher, label: 'جميع المعلمين' },
                    { value: ANNOUNCEMENT_AUDIENCE.ALL_SUPERVISORS, icon: FaUserTie, label: 'جميع المشرفين' },
                    { value: ANNOUNCEMENT_AUDIENCE.CLASSES, icon: FaLayerGroup, label: 'شعب محددة' }
                  ].map(opt => {
                    const Icon = opt.icon;
                    const selected = managerAnnAudience === opt.value;
                    return (
                      <button key={opt.value} type="button" onClick={() => setManagerAnnAudience(opt.value)}
                        className={`p-3 rounded-lg border-2 transition flex items-center gap-2 text-sm font-bold ${
                          selected ? 'border-purple-500 bg-purple-500/15 text-purple-800 dark:text-purple-200' : 'border-slate-200 dark:border-gray-700 text-slate-600 dark:text-gray-300 hover:border-purple-400/50'
                        }`}>
                        <Icon /> {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {managerAnnAudience === ANNOUNCEMENT_AUDIENCE.CLASSES && (
                <div>
                  <button type="button" onClick={() => setShowManagerClassPicker(true)}
                    className="w-full py-2.5 rounded-md font-bold flex items-center justify-center gap-2 border-2 border-dashed border-purple-400 dark:border-purple-500/60 text-purple-700 dark:text-purple-300 bg-purple-50/50 dark:bg-purple-500/5 hover:bg-purple-100/70 dark:hover:bg-purple-500/15 transition">
                    <FaFolderOpen /> اختيار الشعب
                    {managerAnnTargetClasses.length > 0 && (
                      <span className="bg-purple-600 text-white text-xs font-bold px-2 py-0.5 rounded-full min-w-[22px]">{managerAnnTargetClasses.length}</span>
                    )}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap gap-4 items-center">
                <label className="flex items-center gap-2 text-slate-700 dark:text-gray-300">
                  <input type="radio" value="now" checked={managerAnnPublishType === 'now'} onChange={() => setManagerAnnPublishType('now')} className="accent-purple-500" />
                  <FaUpload className="inline-block me-1" /> نشر فوراً
                </label>
                <label className="flex items-center gap-2 text-slate-700 dark:text-gray-300">
                  <input type="radio" value="schedule" checked={managerAnnPublishType === 'schedule'} onChange={() => setManagerAnnPublishType('schedule')} className="accent-purple-500" />
                  <FaClock className="inline-block me-1" /> نشر مجدول
                </label>
              </div>

              {managerAnnPublishType === 'schedule' && (
                <div className="flex flex-wrap gap-4 items-center">
                  <div><label className="block text-sm text-slate-700 dark:text-gray-300">ساعات</label><input type="text" inputMode="numeric" className="w-20 bg-white dark:bg-gray-800 text-center p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white" value={managerAnnDelayHours} onChange={(e) => setManagerAnnDelayHours(arabicToEnglishNumber(e.target.value))} placeholder="0" /></div>
                  <div><label className="block text-sm text-slate-700 dark:text-gray-300">دقائق</label><input type="text" inputMode="numeric" className="w-20 bg-white dark:bg-gray-800 text-center p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white" value={managerAnnDelayMinutes} onChange={(e) => setManagerAnnDelayMinutes(arabicToEnglishNumber(e.target.value))} placeholder="0" /></div>
                  {managerAnnDelayError && <p className="text-red-700 dark:text-red-400 text-xs">{managerAnnDelayError}</p>}
                  <p className="text-xs text-slate-500 dark:text-gray-400">(الحد الأقصى 24 ساعة)</p>
                </div>
              )}

              <div className="flex gap-3">
                <button onClick={handleCreateManagerAnnouncement} disabled={managerModerating}
                  className="bg-purple-600 hover:bg-purple-700 disabled:opacity-50 px-6 py-2 rounded-md text-white font-bold flex items-center gap-2">
                  {managerModerating ? <><FaSpinner className="animate-spin" /> جاري الفحص...</> : 'فحص وإرسال'}
                </button>
                <button onClick={() => {
                  setShowManagerAnnModal(false);
                  setManagerAnnTitle(''); setManagerAnnBody(''); setManagerAnnCharCount(0);
                  setManagerAnnPublishType('now'); setManagerAnnDelayHours(''); setManagerAnnDelayMinutes('');
                  setManagerAnnDelayError(''); setManagerAnnAudience(ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
                  setManagerAnnTargetClasses([]);
                }} className="bg-slate-200 dark:bg-gray-600 hover:bg-slate-300 dark:hover:bg-gray-700 px-6 py-2 rounded-md text-slate-900 dark:text-white">إلغاء</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ManagerClassPickerModal
        isOpen={showManagerClassPicker}
        onClose={() => setShowManagerClassPicker(false)}
        selectedIds={managerAnnTargetClasses}
        onConfirm={(ids) => setManagerAnnTargetClasses(ids)}
      />

      {openRequestModal && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm z-[70] flex items-center justify-center p-4" onClick={() => !processingAction && setOpenRequestModal(null)}>
          <div className="bg-white dark:bg-gray-900 rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col border border-amber-300 dark:border-amber-500/30 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center p-4 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-lg font-bold text-amber-600 dark:text-amber-300">
                {MESSAGE_REQUEST_TYPE_LABELS[openRequestModal.type] || openRequestModal.type}
              </h3>
              <button onClick={() => setOpenRequestModal(null)} className="text-slate-400 hover:text-slate-700 dark:text-gray-400 dark:hover:text-white text-xl"><LuX className="inline-block align-middle" /></button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div className="bg-slate-50 dark:bg-gray-800/60 p-3 rounded-xl border border-gray-200 dark:border-transparent">
                <p className="text-xs text-slate-500 dark:text-gray-400 mb-1">المستلم:</p>
                <p className="text-slate-900 dark:text-white font-bold">{openRequestModal.targetName}</p>
                <div className="flex items-center gap-2 mt-2">
                  <p className="text-sm text-cyan-600 dark:text-cyan-300 font-mono flex-1" dir="ltr">{openRequestModal.targetPhone || '—'}</p>
                  {openRequestModal.targetPhone && (
                    <button onClick={() => { navigator.clipboard.writeText(openRequestModal.targetPhone); toast.success('تم نسخ الرقم'); }}
                      className="text-cyan-600 dark:text-cyan-400 hover:text-cyan-700 dark:hover:text-cyan-300 p-1.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20">
                      <FaCopy />
                    </button>
                  )}
                </div>
              </div>

              <div className="bg-slate-50 dark:bg-gray-800/60 p-3 rounded-xl border border-gray-200 dark:border-transparent">
                <div className="flex items-center justify-between mb-1">
                  <p className="text-xs text-slate-500 dark:text-gray-400">نص الرسالة:</p>
                  <button onClick={() => { navigator.clipboard.writeText(buildMessageText(openRequestModal)); toast.success('تم نسخ الرسالة'); }}
                    className="text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-300 p-1.5 rounded bg-amber-500/10 hover:bg-amber-500/20">
                    <FaCopy />
                  </button>
                </div>
                <p className="text-sm text-slate-700 dark:text-gray-200 whitespace-pre-wrap break-words max-h-60 overflow-y-auto bg-white dark:bg-black/30 p-2 rounded border border-gray-200 dark:border-gray-700">
                  {buildMessageText(openRequestModal)}
                </p>
              </div>

              <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 rounded-lg p-2 text-xs text-blue-700 dark:text-blue-200">
                <LuInfo className="inline-block align-middle" /> اضغط "إرسال" لفتح واتساب. بعد الإتمام، اضغط "تم الإرسال" لتنفيذ الإجراء وحذف الطلب.
              </div>
            </div>

            <div className="p-4 border-t border-gray-200 dark:border-gray-700 space-y-2">
              <button onClick={() => handleSendWhatsApp(openRequestModal)} className="w-full bg-green-600 hover:bg-green-700 text-white py-2.5 rounded-xl font-bold flex items-center justify-center gap-2">
                <FaWhatsapp /> إرسال (فتح واتساب)
              </button>
              <button onClick={() => handleMarkSent(openRequestModal)} disabled={processingAction} className="w-full bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                <FaCheckCircle /> {processingAction ? 'جاري التنفيذ...' : 'تم الإرسال (تنفيذ وحذف الطلب)'}
              </button>
              {!SEND_ONLY_REQUEST_TYPES.includes(openRequestModal.type) && (
              <button onClick={() => handleRejectRequest(openRequestModal.id)} disabled={processingAction} className="w-full bg-red-600 hover:bg-red-700 text-white py-2 rounded-xl font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                <FaTimesCircle /> رفض
              </button>
              )}
            </div>
          </div>
        </div>
      )}

      <SupervisorPermissionsModal isOpen={showPermissionsModal} onClose={() => setShowPermissionsModal(false)} />
      <SupervisorsManagerModal isOpen={showSupervisorsModal} onClose={() => setShowSupervisorsModal(false)} user={user} onCountChange={setSupervisorsCount} />
      <StudentsManagerModal isOpen={showStudentsModal} onClose={() => setShowStudentsModal(false)} user={user} onCountChange={setStudentsCount} />
      <SectionsManagerModal isOpen={showSectionsModal} onClose={() => setShowSectionsModal(false)} user={user} onCountChange={setSectionsCount} mode="manager" />
      <RegistrationLinksModal isOpen={showRegLinksModal} onClose={() => setShowRegLinksModal(false)} user={user} />
      <TeachersWithoutClassesModal isOpen={showIdleTeachersModal} onClose={() => setShowIdleTeachersModal(false)} />
      <BlacklistModal isOpen={showBlacklistModal} onClose={() => setShowBlacklistModal(false)} onCountChange={setBlacklistCount} />

      {showNotificationsModal && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={handleCloseNotifications}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-lg w-full max-h-[70vh] overflow-y-auto border border-gray-200 dark:border-gray-700 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-semibold text-amber-600 dark:text-amber-300"><FaBell className="inline-block me-2" /> الإشعارات</h3>
              <button onClick={handleCloseNotifications} className="text-slate-400 hover:text-slate-700 dark:text-gray-400 dark:hover:text-white text-2xl"><LuX className="inline-block align-middle" /></button>
            </div>
            {notifications.length === 0 ? (
              <p className="text-slate-500 dark:text-gray-400 text-center py-4">لا توجد إشعارات</p>
            ) : (
              <div className="space-y-3">
                {notifications.map((n) => (
                  <div key={n.id} className="p-3 rounded-xl border bg-slate-50 dark:bg-gray-800/60 border-blue-200 dark:border-blue-500/40">
                    <div className="flex justify-between items-start">
                      <h4 className="text-slate-900 dark:text-white font-medium">{n.title}</h4>
                      <span className="text-xs text-slate-500 dark:text-gray-400">{n.createdAt?.toDate?.() ? new Date(n.createdAt.toDate()).toLocaleString('ar-EG') : ''}</span>
                    </div>
                    <p className="text-sm text-slate-700 dark:text-gray-300 mt-1">{n.body}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SystemManagerPanel;
