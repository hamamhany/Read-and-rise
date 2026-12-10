import React, { useState, useEffect } from 'react';
import { ensurePushRegistration, showDeviceNotification } from '../../utils/pushNotifications';
import toast from 'react-hot-toast';
import {
  FaPen, FaClock, FaClipboardList, FaUser, FaBell, FaSignOutAlt,
  FaExclamationTriangle, FaCheckCircle, FaTimesCircle, FaEye,
  FaPlus, FaVideo, FaUsers, FaTrashAlt, FaPrint, FaPaperPlane, FaFileAlt,
  FaBullhorn, FaSpinner, FaUpload, FaTimes, FaFolderOpen, FaLayerGroup,
  FaUserGraduate
} from 'react-icons/fa';
import { useNavigate } from 'react-router-dom';
import { db, messaging } from '../../firebase';
import {
  doc, getDoc, setDoc, updateDoc, collection, query,
  where, getDocs, onSnapshot, serverTimestamp, arrayUnion, orderBy, writeBatch
} from 'firebase/firestore';
import { getToken, onMessage } from 'firebase/messaging';

import { useConfirm } from '../common/ConfirmContext';
import { CountdownTimer } from '../common/CountdownTimer';
import { ChoiceModal } from '../common/ChoiceModal';
import { AddAssignmentModal } from '../common/AddAssignmentModal';
import { AddLessonModal } from '../common/AddLessonModal';
import PrintStudentsModal from '../common/PrintStudentsModal';
import ReportModal from '../common/ReportModal';
import {
  generateId, sanitizeInput, fetchClassNames, getActiveWarnings,
  arabicToEnglishNumber
} from '../../utils/helpers';
import { createMessageRequest } from '../../services/messageRequests';
import { purgeClassesWithoutSection } from '../../services/classes';
import { getExamsByTeacher } from '../../services/exams';
import { sendNotificationToStudents, describeLessonTime } from '../../utils/notifications';
import MuqriaBox from '../common/MuqriaBox';
import { sendPush } from '../../utils/sendPush';
import {
  MESSAGE_REQUEST_TYPES,
  ANNOUNCEMENT_AUDIENCE, ANNOUNCEMENT_AUDIENCE_LABELS
} from '../../constants';
import {
  createTargetedAnnouncement, moderateAnnouncementContent,
  updateAnnouncement, deleteAnnouncement
} from '../../services/announcements';
import JitsiRoom, { enterFullscreen, exitFullscreen } from '../common/JitsiRoom';
import {
  startLiveSession, endLiveSession, subscribeToLiveSessions
} from '../../services/liveSessions';
import { syncGlobalNextLesson } from '../../services/nextLesson';
import { LuCircleCheck, LuCircleDot, LuGlobe, LuGraduationCap, LuHourglass, LuInfo, LuMail, LuMegaphone, LuPin, LuSave, LuSchool, LuShield, LuTriangleAlert, LuUsers, LuX } from 'react-icons/lu';

const TeacherPanel = ({ user, onLogout }) => {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [lessonTimes, setLessonTimes] = useState([]);
  const [lessonTick, setLessonTick] = useState(0);
  const [homeworks, setHomeworks] = useState([]);
  const [students, setStudents] = useState([]);
  const [classes, setClasses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [pendingReviews, setPendingReviews] = useState([]);

  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotificationsModal, setShowNotificationsModal] = useState(false);
  const [notificationIdsAtOpen, setNotificationIdsAtOpen] = useState([]);
  const [notificationsActive, setNotificationsActive] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted' && !!messaging
  );

  const [showStudentsModal, setShowStudentsModal] = useState(false);
  const [showAssignmentModal, setShowAssignmentModal] = useState(false);
  const [showLessonModal, setShowLessonModal] = useState(false);
  const [showAssignmentChoice, setShowAssignmentChoice] = useState(false);
  const [selectedAssignmentType, setSelectedAssignmentType] = useState(null);
  const [showGeneralMessageModal, setShowGeneralMessageModal] = useState(false);
  const [generalMessageSubject, setGeneralMessageSubject] = useState('');
  const [generalMessageText, setGeneralMessageText] = useState('');
  const [selectedStudentForMessage, setSelectedStudentForMessage] = useState(null);
  const [selectedClassForLesson, setSelectedClassForLesson] = useState('');
  const [showWarningModal, setShowWarningModal] = useState(false);
  const [selectedStudentForWarning, setSelectedStudentForWarning] = useState(null);
  const [warningDescription, setWarningDescription] = useState('');
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [selectedReviewStudent, setSelectedReviewStudent] = useState(null);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const [selectedStudentForReport, setSelectedStudentForReport] = useState(null);

  const [showApologyModal, setShowApologyModal] = useState(false);

  const [exams, setExams] = useState([]);
  const [lessonRoomClassId, setLessonRoomClassId] = useState(null);
  const [startingRoom, setStartingRoom] = useState(false);
  const [liveSessions, setLiveSessions] = useState([]);

  // الإعلانات العامة للمعلم
  const [announcements, setAnnouncements] = useState([]);
  const [showAnnouncementModal, setShowAnnouncementModal] = useState(false);
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [myProfile, setMyProfile] = useState(null);
  const [announcementTitle, setAnnouncementTitle] = useState('');
  const [announcementBody, setAnnouncementBody] = useState('');
  const [charCount, setCharCount] = useState(0);
  const [announcementAudience, setAnnouncementAudience] = useState(ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
  const [announcementTargetClasses, setAnnouncementTargetClasses] = useState([]);
  const [moderating, setModerating] = useState(false);
  const [editingAnnouncementId, setEditingAnnouncementId] = useState(null);

  const requestNotificationPermission = async () => {
    try {
      if (!('Notification' in window)) return false;
      if ('serviceWorker' in navigator) {
        try {
          await Promise.race([
            navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: '/firebase-cloud-messaging-push-scope' }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('SW timeout')), 5000))
          ]);
        } catch (e) { console.warn('SW register skipped:', e.message); }
      }
      let permission = Notification.permission;
      if (permission === 'denied') { toast.error('الإشعارات محظورة من إعدادات المتصفح'); return false; }
      if (permission === 'default') { permission = await Notification.requestPermission(); }
      if (permission !== 'granted') return false;
      if (!messaging) return true;
      const vapidKey = import.meta.env.VITE_VAPID_KEY;
      if (!vapidKey) return true;
      let token = null;
      try {
        token = await Promise.race([
          getToken(messaging, { vapidKey }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('getToken timeout')), 10000))
        ]);
      } catch (e) { return true; }
      if (token) {
        try { await updateDoc(doc(db, 'profiles', user.id), { fcmTokens: arrayUnion(token) }); }
        catch (e) { console.warn('Save token failed:', e.message); }
      }
      return true;
    } catch (err) { console.error('Notification error:', err); return false; }
  };

  useEffect(() => {
    if (!messaging) return;
    try {
      const unsub = onMessage(messaging, (payload) => {
        // نعرضه كإشعار على الجهاز؛ وإن تعذّر نعرض الرسالة داخل الصفحة
        if (showDeviceNotification(payload)) return;
        toast.custom(() => (
          <div className="bg-white dark:bg-gray-800 text-slate-900 dark:text-white p-4 rounded-xl border border-purple-300 dark:border-purple-500 shadow-xl max-w-sm mx-auto">
            <strong className="block text-lg">{payload.notification?.title || payload.data?.title}</strong>
            <p className="text-sm text-slate-700 dark:text-gray-200">{payload.notification?.body || payload.data?.body}</p>
          </div>
        ), { duration: 5000 });
      });
      return () => unsub();
    } catch (err) { console.warn('onMessage setup failed:', err); }
  }, []);

  // تسجيل جهاز هذا المستخدم لاستقبال إشعارات الهاتف تلقائياً (بدون الحاجة للضغط على الجرس)
  useEffect(() => ensurePushRegistration(user.id), [user.id]);

  const handleOpenNotifications = () => {
    setNotificationIdsAtOpen(notifications.map(n => n.id));
    setShowNotificationsModal(true);
    if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      requestNotificationPermission().then(ok => setNotificationsActive(ok)).catch(err => console.warn('Notification request failed:', err));
    }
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

  const openWarningModal = (s) => {
    const active = getActiveWarnings(s.warnings || []);
    setSelectedStudentForWarning({ ...s, warnings: active });
    setWarningDescription('');
    setShowWarningModal(true);
  };

  const confirmWarning = async () => {
    if (!selectedStudentForWarning) return;
    const desc = sanitizeInput(warningDescription);
    if (!desc.trim()) return toast.error('يرجى كتابة وصف المخالفة.');
    const student = selectedStudentForWarning;
    const activeWarnings = getActiveWarnings(student.warnings || []);
    const newWarningNumber = activeWarnings.length + 1;
    if (newWarningNumber > 3) return toast.error('الطالب لديه 3 إنذارات نشطة بالفعل.');

    try {
      await createMessageRequest({
        type: MESSAGE_REQUEST_TYPES.WARNING,
        targetType: 'student',
        targetId: student.id,
        targetName: student.name,
        targetPhone: student.phone || '',
        targetClass: student.classes?.map(c => c.name).join(', ') || 'غير محدد',
        requestedBy: user.id,
        requestedByName: user.name || user.username || 'معلم',
        payload: {
          warningNumber: newWarningNumber,
          description: desc.trim(),
          serialNumber: student.serialNumber || ''
        }
      });

      toast.success(`تم إرسال طلب الإنذار رقم ${newWarningNumber} للمدير للموافقة.`);
      setShowWarningModal(false);
      setSelectedStudentForWarning(null);
    } catch (err) {
      toast.error('فشل حفظ طلب الإنذار: ' + err.message);
    }
  };

  const openReviewModal = (s) => { setSelectedReviewStudent(s); setShowReviewModal(true); };

  const acceptReview = async (studentId) => {
    try {
      const docRef = doc(db, 'profiles', studentId);
      const docSnap = await getDoc(docRef);
      if (!docSnap.exists()) return;
      const student = docSnap.data();
      if (!student.pendingChanges) return;
      const newData = {
        name: student.pendingChanges.name ?? student.name,
        gender: student.pendingChanges.gender ?? student.gender,
        age: student.pendingChanges.age != null ? Number(student.pendingChanges.age) : student.age,
        phone: student.pendingChanges.phone ?? student.phone,
        infoVerified: true, pendingChanges: null, reviewResult: 'approved',
        reviewExpiry: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
        updatedAt: serverTimestamp()
      };
      await updateDoc(docRef, newData);

      await createMessageRequest({
        type: MESSAGE_REQUEST_TYPES.DATA_UPDATE_APPROVAL,
        targetType: 'student',
        targetId: studentId,
        targetName: newData.name || student.name || '',
        targetPhone: newData.phone || student.phone || '',
        targetClass: student.classes?.map(c => c.name).join(', ') || 'غير محدد',
        requestedBy: user.id,
        requestedByName: user.name || user.username || 'معلم',
        payload: {}
      });

      toast.success('تم قبول التغييرات.');
      setShowReviewModal(false);
    } catch (err) { toast.error('فشل القبول: ' + err.message); }
  };

  const rejectReview = async (studentId) => {
    const ok = await confirm('رفض التغييرات', 'هل أنت متأكد؟');
    if (!ok) return;
    try {
      const docRef = doc(db, 'profiles', studentId);
      const docSnap = await getDoc(docRef);
      if (!docSnap.exists()) return;
      const student = docSnap.data();
      await updateDoc(docRef, {
        pendingChanges: null, reviewResult: 'rejected',
        reviewExpiry: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
        infoVerified: true, updatedAt: serverTimestamp()
      });

      await createMessageRequest({
        type: MESSAGE_REQUEST_TYPES.DATA_UPDATE_REJECTION,
        targetType: 'student',
        targetId: studentId,
        targetName: student.name || '',
        targetPhone: student.phone || '',
        targetClass: student.classes?.map(c => c.name).join(', ') || 'غير محدد',
        requestedBy: user.id,
        requestedByName: user.name || user.username || 'معلم',
        payload: { reason: 'عدم مطابقة الوثائق الرسمية / الحاجة لتقديم إثبات رسمي آخر' }
      });

      toast.success('تم رفض التغييرات.');
      setShowReviewModal(false);
    } catch (err) { toast.error('فشل الرفض: ' + err.message); }
  };

  const saveHomeworkFromModal = async (data) => {
    const { date, time, section, text, is_draft } = data;
    let revealTime = null;
    if (!is_draft) {
      const combined = new Date(date);
      combined.setHours(time.hours, time.minutes, 0, 0);
      revealTime = combined.toISOString();
    }
    const newHwItem = {
      id: generateId(), text, section, reveal_time: revealTime,
      is_scheduled: !is_draft, is_draft: is_draft || false,
      created_at: new Date().toISOString()
    };
    try {
      await updateDoc(doc(db, 'teachers', user.id), {
        homeworks: arrayUnion(newHwItem), updatedAt: serverTimestamp()
      });
      toast.success(is_draft ? 'تم حفظ المسودة!' : 'تم نشر الواجب!');
      setShowAssignmentModal(false);
      setSelectedAssignmentType(null);
    } catch (err) { toast.error('فشل الحفظ: ' + err.message); }
  };

  // بصمة للموعد (لمعرفة أي المواعيد أُضيف حديثاً)
  const lessonSignature = (t) => [
    t.classId || '', t.type || '', t.date || '', t.day || '', t.monthDay || '',
    t.time ? `${t.time.hours}:${t.time.minutes}` : ''
  ].join('|');

  const saveLessonTimesFromModal = async (times) => {
    try {
      const timesWithId = times.map(t => ({ ...t, id: t.id || generateId() }));

      // تحديث فوري لشاشة المعلم قبل انتظار السيرفر
      const oldSigs = new Set((lessonTimes || []).map(lessonSignature));
      const addedTimes = timesWithId.filter(t => !oldSigs.has(lessonSignature(t)));
      const lastAdded = addedTimes.length > 0 ? addedTimes[addedTimes.length - 1] : null;

      setLessonTimes(timesWithId);
      // نعرض شعبة الموعد الجديد تلقائياً حتى يرى المعلم العداد يتحدث مباشرة
      if (lastAdded?.classId && classes.some(c => c.id === lastAdded.classId)) {
        setSelectedClassForLesson(lastAdded.classId);
      }
      setLessonTick(t => t + 1);

      setShowLessonModal(false);
      toast.success('تم تحديث المواعيد بنجاح!');

      await updateDoc(doc(db, 'teachers', user.id), {
        lessonTimes: timesWithId, updatedAt: serverTimestamp()
      });
      // يحدّث "الحصة القادمة" العامة إن كان موعدي أقرب (بدون انتظار)
      syncGlobalNextLesson(user.id, timesWithId);

      // إشعار طلاب كل شعبة بالمواعيد الجديدة (جرس + هاتف)
      const byClass = {};
      addedTimes.forEach((t) => { if (t.classId) (byClass[t.classId] = byClass[t.classId] || []).push(t); });
      Object.keys(byClass).forEach((cid) => {
        const cls = classes.find((c) => c.id === cid);
        const list = byClass[cid].map(describeLessonTime).filter(Boolean).join('، ');
        if (!list) return;
        sendPush(
          { classIds: [cid] },
          {
            title: 'تحديد موعد حصة',
            body: `تم تحديد موعد حصة جديد${cls?.name ? ` لشعبة ${cls.name}` : ''}: ${list}.`,
            type: 'lesson_scheduled'
          }
        );
      });
    } catch (err) { toast.error('فشل التحديث: ' + err.message); }
  };

  const deleteHomework = async (hwId) => {
    const ok = await confirm('حذف الواجب', 'حذف نهائي؟');
    if (!ok) return;
    try {
      const teacherRef = doc(db, 'teachers', user.id);
      const docSnap = await getDoc(teacherRef);
      if (docSnap.exists()) {
        const filtered = (docSnap.data().homeworks || []).filter(h => h.id !== hwId);
        await updateDoc(teacherRef, { homeworks: filtered, updatedAt: serverTimestamp() });
        toast.success('تم الحذف.');
      }
    } catch (err) { toast.error('فشل: ' + err.message); }
  };

  const handleSaveGeneralMessage = async () => {
    if (!selectedStudentForMessage) return;
    if (!generalMessageText.trim()) { toast.error('يرجى كتابة نص الرسالة.'); return; }
    try {
      await createMessageRequest({
        type: MESSAGE_REQUEST_TYPES.GENERAL,
        targetType: 'student',
        targetId: selectedStudentForMessage.id,
        targetName: selectedStudentForMessage.name || '',
        targetPhone: selectedStudentForMessage.phone || '',
        targetClass: selectedStudentForMessage.classes?.map(c => c.name).join(', ') || 'غير محدد',
        requestedBy: user.id,
        requestedByName: user.name || user.username || 'معلم',
        payload: {
          subject: sanitizeInput(generalMessageSubject) || 'إشعار رسمي',
          body: sanitizeInput(generalMessageText)
        }
      });
      toast.success('تم حفظ الرسالة كطلب معلّق.');
      setShowGeneralMessageModal(false);
      setGeneralMessageSubject('');
      setGeneralMessageText('');
      setSelectedStudentForMessage(null);
    } catch (err) {
      toast.error('فشل حفظ الرسالة: ' + err.message);
    }
  };

  useEffect(() => {
    getDoc(doc(db, 'profiles', user.id))
      .then((snap) => { if (snap.exists()) setMyProfile(snap.data()); })
      .catch((e) => console.warn('تعذر جلب ملف المعلم:', e.message));
  }, [user.id]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const teacherRef = doc(db, 'teachers', user.id);
        let teacherDoc = await getDoc(teacherRef);
        if (!teacherDoc.exists()) {
          await setDoc(teacherRef, { lessonTimes: [], homeworks: [], createdAt: serverTimestamp() });
        }
        const studentsSnapshot = await getDocs(query(collection(db, 'profiles'), where('role', '==', 'student')));
        let studentsList = studentsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        const allClassIds = studentsList.flatMap(s => s.classIds || []);
        const classMap = await fetchClassNames(allClassIds);
        studentsList = studentsList.map(s => ({
          ...s, warnings: s.warnings || [],
          classes: (s.classIds || []).map(id => ({ id, name: classMap[id] || null })).filter(c => c.name)
        }));
        setStudents(studentsList);

        try { await purgeClassesWithoutSection(); } catch (e) { console.warn('purge classes failed:', e); }
        const classesSnapshot = await getDocs(query(collection(db, 'classes'), where('teacherId', '==', user.id)));
        const classesList = classesSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(c => c.sectionId);
        setClasses(classesList);
        if (classesList.length > 0) setSelectedClassForLesson(classesList[0].id);

        const pendingSnapshot = await getDocs(query(collection(db, 'profiles'), where('role', '==', 'student'), where('pendingChanges', '!=', null)));
        let pendingList = pendingSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        const pendingClassMap = await fetchClassNames(pendingList.flatMap(s => s.classIds || []));
        pendingList = pendingList.map(s => ({
          ...s, classes: (s.classIds || []).map(id => ({ id, name: pendingClassMap[id] || null })).filter(c => c.name)
        }));
        setPendingReviews(pendingList);
      } catch (err) { setErrorMsg('فشل التحميل: ' + err.message); }
      finally { setLoading(false); }
    };

    fetchData();

    const teacherRef = doc(db, 'teachers', user.id);
    const unsubTeacher = onSnapshot(teacherRef, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        setLessonTimes(data.lessonTimes || []);
        setHomeworks(data.homeworks || []);
      }
    });

    const unsubStudents = onSnapshot(query(collection(db, 'profiles'), where('role', '==', 'student')), async (snapshot) => {
      let list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      const classMap = await fetchClassNames(list.flatMap(s => s.classIds || []));
      list = list.map(s => ({
        ...s, warnings: s.warnings || [],
        classes: (s.classIds || []).map(id => ({ id, name: classMap[id] || null })).filter(c => c.name)
      }));
      setStudents(list);
    });

    const unsubClasses = onSnapshot(query(collection(db, 'classes'), where('teacherId', '==', user.id)), (snapshot) => {
      setClasses(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(c => c.sectionId));
    });

    const unsubPending = onSnapshot(query(collection(db, 'profiles'), where('role', '==', 'student'), where('pendingChanges', '!=', null)), async (snapshot) => {
      let list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      const classMap = await fetchClassNames(list.flatMap(s => s.classIds || []));
      list = list.map(s => ({ ...s, classes: (s.classIds || []).map(id => ({ id, name: classMap[id] || null })).filter(c => c.name) }));
      setPendingReviews(list);
    });

    const unsubNotif = onSnapshot(query(collection(db, 'notifications', user.id, 'userNotifications'), orderBy('createdAt', 'desc')), (snapshot) => {
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setNotifications(list);
      setUnreadCount(list.filter(n => !n.read).length);
    });

    return () => { unsubTeacher(); unsubStudents(); unsubClasses(); unsubPending(); unsubNotif(); };
  }, [user.id]);

  // جلب الإعلانات العامة (المنشورة + المعلقة من هذا المعلم)
  useEffect(() => {
    const q = query(collection(db, 'announcements'), orderBy('createdAt', 'desc'));
    const unsub = onSnapshot(q, (snap) => {
      const all = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      const now = new Date();
      const filtered = all.filter(item => {
        if (item.status === 'rejected') return false;
        if (item.status === 'scheduled') {
          if (!item.scheduledFor) return false;
          const scheduled = new Date(item.scheduledFor.seconds * 1000);
          return scheduled > now;
        }
        // المعلم يرى: كل الإعلانات المنشورة + إعلاناته المعلقة فقط
        if (item.status === 'pending_approval') {
          return item.requestedBy === user.id;
        }
        return true;
      });
      setAnnouncements(filtered);
    });
    return () => unsub();
  }, [user.id]);

  const myClassIdsKey = classes.map(c => c.id).join(',');
  useEffect(() => {
    const ids = myClassIdsKey ? myClassIdsKey.split(',') : [];
    const unsub = subscribeToLiveSessions(ids, setLiveSessions);
    return () => unsub();
  }, [myClassIdsKey]);

  useEffect(() => {
    if (user.id) {
      getExamsByTeacher(user.id)
        .then(setExams)
        .catch(err => console.error("Error fetching exams:", err));
    }
  }, [user.id]);

  const getNextLessonTime = (classId) => {
    if (!lessonTimes || lessonTimes.length === 0) return null;
    const now = new Date();
    let nearest = null;
    for (const lt of lessonTimes) {
      if (classId) {
        if (lt.classId) { if (lt.classId !== classId) continue; }
        else if (classes.length > 1) continue; // موعد قديم بلا شعبة: لا يُعرض إن كان للمعلم أكثر من شعبة
      }
      if (!lt.time) continue;

      if (lt.type === 'once') {
        const d = new Date(lt.date);
        if (!isNaN(d.getTime()) && d > now && (!nearest || d < new Date(nearest.date))) {
          nearest = { ...lt, date: d.toISOString() };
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
        let next = new Date(now);
        next.setDate(now.getDate() + diff);
        next.setHours(lt.time.hours, lt.time.minutes, 0, 0);

        let dateStr = next.toISOString().split('T')[0];
        while (lt.cancelledDates?.includes(dateStr)) {
          next.setDate(next.getDate() + 7);
          dateStr = next.toISOString().split('T')[0];
        }

        if (!nearest || next < new Date(nearest.date)) nearest = { ...lt, date: next.toISOString() };
      } else if (lt.type === 'monthly') {
        const md = parseInt(lt.monthDay);
        if (!md) continue;
        let next = new Date(now.getFullYear(), now.getMonth(), md);
        next.setHours(lt.time.hours, lt.time.minutes, 0, 0);
        if (next <= now) {
          next = new Date(now.getFullYear(), now.getMonth() + 1, md);
          next.setHours(lt.time.hours, lt.time.minutes, 0, 0);
        }

        let dateStr = next.toISOString().split('T')[0];
        while (lt.cancelledDates?.includes(dateStr)) {
          next.setMonth(next.getMonth() + 1);
          dateStr = next.toISOString().split('T')[0];
        }

        if (!nearest || next < new Date(nearest.date)) nearest = { ...lt, date: next.toISOString() };
      }
    }
    return nearest;
  };

  const nextLesson = getNextLessonTime(selectedClassForLesson);

  // يُعيد حساب الحصة القادمة تلقائياً لحظة انتهاء الموعد الحالي (حتى لا يتجمد المؤقت)
  useEffect(() => {
    if (!nextLesson) return;
    const ms = new Date(nextLesson.date).getTime() - Date.now();
    const id = setTimeout(() => setLessonTick(t => t + 1), Math.min(Math.max(ms, 0) + 1000, 2147483000));
    return () => clearTimeout(id);
  }, [nextLesson?.date, nextLesson?.id, lessonTick]);

  // طلاب هذا المعلم فقط (من شعبه)
  const myClassIdSet = new Set(classes.map(c => c.id));
  const belongsToMe = (s) => (s.classIds || []).some(id => myClassIdSet.has(id));
  const myStudents = students.filter(belongsToMe);
  const myPendingReviews = pendingReviews.filter(belongsToMe);

  const handlePostponeLesson = async () => {
    if (!nextLesson) return toast.error('لا توجد حصة قادمة');
    setShowApologyModal(false);

    const nextDate = new Date(nextLesson.date);
    const followingDate = new Date(nextDate);

    if (nextLesson.type === 'recurring') {
      followingDate.setDate(followingDate.getDate() + 7);
    } else if (nextLesson.type === 'monthly') {
      followingDate.setMonth(followingDate.getMonth() + 1);
    } else {
      followingDate.setDate(followingDate.getDate() + 7);
    }

    try {
      const teacherRef = doc(db, 'teachers', user.id);
      const teacherDoc = await getDoc(teacherRef);
      if (teacherDoc.exists()) {
        const data = teacherDoc.data();
        const updatedTimes = (data.lessonTimes || []).map(lt => {
          if (lt.id === nextLesson.id) {
            const cancelled = lt.cancelledDates || [];
            const dateStr = nextDate.toISOString().split('T')[0];
            if (!cancelled.includes(dateStr)) cancelled.push(dateStr);
            return { ...lt, cancelledDates: cancelled };
          }
          return lt;
        });
        await updateDoc(teacherRef, { lessonTimes: updatedTimes });
        syncGlobalNextLesson(user.id, updatedTimes);
      }

      const dayNames = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
      const body = `تم إلغاء الحصة القادمة التي كانت بتاريخ ${nextDate.toLocaleDateString('ar-EG')} الموافق يوم ${dayNames[nextDate.getDay()]} وتحويلها إلى تاريخ ${followingDate.toLocaleDateString('ar-EG')}. يتمنا كادر الأكاديمية لكم التوفيق والنجاح`;

      await sendNotificationToStudents([selectedClassForLesson], 'إلغاء الحصة القادمة', body, 'class_cancellation');

      toast.success('تم تأجيل الحصة وإرسال الإشعار للطلاب');
    } catch (e) {
      toast.error('فشل: ' + e.message);
    }
  };

  const selectedSession = liveSessions.find(sess => sess.classId === selectedClassForLesson && sess.active);

  const handleCreateRoom = async () => {
    if (!selectedClassForLesson) return toast.error('اختر الشعبة أولاً.');
    enterFullscreen();
    setStartingRoom(true);
    try {
      await startLiveSession(selectedClassForLesson);
      setLessonRoomClassId(selectedClassForLesson);
    } catch (err) {
      exitFullscreen();
      toast.error('تعذر فتح الحصة: ' + (err.message || ''));
    } finally {
      setStartingRoom(false);
    }
  };

  const handleEndSession = async () => {
    const ok = await confirm('إنهاء الحصة', 'سيخرج جميع الطلاب من الغرفة وتُحذف الدردشة. هل أنت متأكد؟');
    if (!ok) return;
    try {
      await endLiveSession(selectedClassForLesson);
      toast.success('تم إنهاء الحصة.');
    } catch (err) {
      toast.error('تعذر إنهاء الحصة: ' + (err.message || ''));
    }
  };

  // فحص وإرسال الإعلان من المعلم
  const handleCreateAnnouncement = async () => {
    const title = sanitizeInput(announcementTitle);
    const body = sanitizeInput(announcementBody);
    if (!title || !body) { toast.error('يرجى إدخال العنوان والمحتوى.'); return; }
    if (body.length > 10000) { toast.error('نص الإشعار طويل جداً (الحد الأقصى 10000 حرف).'); return; }

    setModerating(true);
    try {
      if (editingAnnouncementId) {
        await updateAnnouncement(editingAnnouncementId, {
          title, body, status: 'pending_approval'
        });
        toast.success('تم تحديث الإعلان. سيراجعه المدير قبل النشر.');
      } else {
        toast.loading('جاري فحص المحتوى بواسطة سند...', { id: 'sanad-teacher' });
        const moderationResult = await moderateAnnouncementContent(title, body);
        toast.dismiss('sanad-teacher');

        await createTargetedAnnouncement({
          title, body, scheduledFor: null,
          requestedBy: user.id,
          requestedByName: user.name || user.username || 'معلم',
          requestedByRole: 'teacher',
          moderationResult
        });

        if (moderationResult.safe && !moderationResult.error) {
          toast.success('المحتوى آمن — تم النشر');
        } else {
          toast.success('تم إرسال الإعلان للمدير للمراجعة');
        }
      }
      setAnnouncementTitle(''); setAnnouncementBody(''); setCharCount(0);
      setEditingAnnouncementId(null); setShowAnnouncementModal(false);
      setAnnouncementAudience(ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
      setAnnouncementTargetClasses([]);
    } catch (err) {
      toast.dismiss('sanad-teacher');
      toast.error('فشل حفظ الإعلان: ' + err.message);
    } finally {
      setModerating(false);
    }
  };

  const handleEditAnnouncement = (item) => {
    setEditingAnnouncementId(item.id);
    setAnnouncementTitle(item.title);
    setAnnouncementBody(item.body);
    setCharCount(item.body.length);
    setAnnouncementAudience(item.audience || ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
    setAnnouncementTargetClasses(item.targetClassIds || []);
    setShowAnnouncementModal(true);
  };

  const handleDeleteAnnouncement = async (id) => {
    const ok = await confirm('حذف الإعلان', 'هل أنت متأكد من حذف هذا الإعلان نهائياً؟');
    if (!ok) return;
    try { await deleteAnnouncement(id); toast.success('تم حذف الإعلان.'); }
    catch (err) { toast.error('فشل حذف الإعلان: ' + err.message); }
  };

  const getAudienceBadge = (item) => {
    const aud = item.audience || 'all_students';
    const label = item.audienceLabel || ANNOUNCEMENT_AUDIENCE_LABELS[aud] || 'الجميع';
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
        {aud === 'classes' && item.targetClassIds?.length > 0 && ` (${item.targetClassIds.length})`}
      </span>
    );
  };

  const getAnnouncementStatusBadge = (item) => {
    if (item.status === 'pending_approval') {
      return <span className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full"><LuHourglass className="inline-block align-middle" /> بانتظار المدير</span>;
    }
    if (item.status === 'active') {
      return <span className="text-xs text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-950/40 px-2 py-0.5 rounded-full"><LuCircleCheck className="inline-block align-middle" /> منشور</span>;
    }
    return null;
  };

  if (loading) return <div className="text-center text-slate-500 dark:text-gray-400 p-8">جاري التحميل...</div>;

  return (
    <div className="container-center min-h-screen p-4 relative" dir="rtl">
      <div className="bg-white/90 dark:bg-gray-900/80 p-8 max-w-4xl w-full space-y-6 z-10 border border-slate-200 dark:border-gray-700 rounded-3xl backdrop-blur-sm">
        <div className="flex justify-between items-center flex-wrap gap-4 border-b border-slate-200 dark:border-gray-700 pb-4">
          <div>
            <h2 className="text-3xl font-bold text-purple-700 dark:text-purple-300">لوحة تحكم المعلم</h2>
            <p className="text-slate-500 dark:text-gray-400 text-sm mt-1">مرحباً: {user.name || user.username}</p>
            {(myProfile?.serialNumber || user.serialNumber) && (
              <p className="text-xs mt-1 text-cyan-700 dark:text-cyan-300">
                الرقم التسلسلي: <span dir="ltr" className="font-mono font-bold tracking-widest">{myProfile?.serialNumber || user.serialNumber}</span>
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setShowInfoModal(true)} title="معلوماتي" className="bg-slate-200 dark:bg-gray-700 hover:bg-slate-300 dark:hover:bg-gray-600 text-slate-900 dark:text-white p-2 rounded-full text-2xl transition"><FaUser /></button>
            <button onClick={handleOpenNotifications} className="relative bg-slate-200 dark:bg-gray-700 hover:bg-slate-300 dark:hover:bg-gray-600 text-slate-900 dark:text-white p-2 rounded-full text-2xl transition shadow-lg">
              <FaBell />
              {unreadCount > 0 && <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center">{unreadCount}</span>}
              {notificationsActive && <span className="absolute bottom-0 right-0 w-3 h-3 bg-green-400 rounded-full border-2 border-white dark:border-gray-900 animate-pulse" />}
            </button>
            <button onClick={onLogout} className="bg-red-600 hover:bg-red-700 text-white p-2 rounded-full text-2xl transition shadow-lg"><FaSignOutAlt /></button>
          </div>
        </div>

        {errorMsg && <p className="text-red-700 dark:text-red-400 text-sm bg-red-500/10 p-3 rounded-xl border border-red-300 dark:border-red-500/20">{errorMsg}</p>}

        {/* خانة المقرئة: تظهر فقط إذا وُكّلت إليك مقرئة فعلاً */}
        <MuqriaBox />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="flex flex-col gap-4">
            <div className="flex-1 relative overflow-hidden bg-gradient-to-br from-indigo-100 dark:from-indigo-900/60 via-purple-50 dark:via-purple-900/40 to-purple-50 dark:to-purple-900/20 p-4 rounded-2xl border border-purple-300 dark:border-purple-500/30 shadow-xl group">
              <div className="relative z-10">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-500 to-indigo-600 flex items-center justify-center shadow-lg"><FaUsers className="text-white text-lg" /></div>
                    <div><p className="text-xs text-purple-700 dark:text-purple-300 uppercase tracking-widest font-semibold">الإجمالي</p><h3 className="text-sm font-bold text-purple-800 dark:text-purple-100">عدد الطلاب</h3></div>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <p className="text-4xl font-black bg-gradient-to-r from-slate-900 dark:from-white via-purple-700 dark:via-purple-100 to-purple-700 dark:to-purple-200 bg-clip-text text-transparent">{students.length}</p>
                    <span className="text-purple-700 dark:text-purple-300 text-sm font-medium">طالب</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex-1 relative overflow-hidden bg-gradient-to-br from-pink-100 dark:from-pink-900/60 via-fuchsia-50 dark:via-fuchsia-900/40 to-fuchsia-50 dark:to-fuchsia-900/20 p-4 rounded-2xl border border-pink-300 dark:border-pink-500/30 shadow-xl group">
              <div className="relative z-10 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-pink-500 to-fuchsia-600 flex items-center justify-center shadow-lg"><FaClipboardList className="text-white text-lg" /></div>
                  <div><p className="text-xs text-pink-700 dark:text-pink-300 uppercase tracking-widest font-semibold">الإجمالي</p><h3 className="text-sm font-bold text-pink-800 dark:text-pink-100">الشعب الدراسية</h3></div>
                </div>
                <div className="flex items-baseline gap-2">
                  <p className="text-4xl font-black bg-gradient-to-r from-slate-900 dark:from-white via-pink-700 dark:via-pink-100 to-pink-700 dark:to-pink-200 bg-clip-text text-transparent">{classes.length}</p>
                  <span className="text-pink-700 dark:text-pink-300 text-sm font-medium">شعبة</span>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-slate-50 dark:bg-gray-800/60 p-6 rounded-2xl border border-slate-200 dark:border-gray-700 flex flex-col justify-center">
            <div className="flex justify-between items-center mb-2">
              <h3 className="text-lg font-semibold text-purple-800 dark:text-purple-200">الوقت المتبقي للحصة القادمة</h3>
              {classes.length > 0 && (
                <select value={selectedClassForLesson} onChange={(e) => setSelectedClassForLesson(e.target.value)} className="bg-slate-200 dark:bg-gray-700 text-slate-900 dark:text-white rounded-md px-3 py-1 text-sm border border-slate-200 dark:border-gray-600">
                  {classes.map(cls => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                </select>
              )}
            </div>
            <CountdownTimer key={nextLesson ? `${nextLesson.id}-${nextLesson.date}` : 'no-lesson'} targetDate={nextLesson ? nextLesson.date : null} />
            {classes.length > 0 && (
              <div className="flex gap-2 mt-2 flex-wrap">
                {selectedSession ? (
                  <>
                    <button onClick={handleCreateRoom} disabled={startingRoom} className="flex-1 bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white px-4 py-3 rounded-xl text-sm font-bold shadow-lg">
                      <FaVideo className="inline-block me-2" /> العودة إلى الغرفة
                    </button>
                    <button onClick={handleEndSession} className="flex-1 bg-red-600 hover:bg-red-700 text-white px-4 py-3 rounded-xl text-sm font-bold shadow-lg">
                      <FaTimesCircle className="inline-block me-2" /> إنهاء الحصة
                    </button>
                  </>
                ) : (
                  <button onClick={handleCreateRoom} disabled={startingRoom} className="flex-1 bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white px-4 py-3 rounded-xl text-sm font-bold shadow-lg">
                    <FaVideo className="inline-block me-2" /> {startingRoom ? 'جاري فتح الغرفة...' : 'إنشاء غرفة'}
                  </button>
                )}
                {nextLesson && (
                  <button onClick={() => setShowApologyModal(true)} className="flex-1 bg-orange-600 hover:bg-orange-700 text-white px-4 py-3 rounded-xl text-sm font-bold shadow-lg">
                    <FaExclamationTriangle className="inline-block me-2" /> اعتذار عن الحصة
                  </button>
                )}
              </div>
            )}
            {selectedSession && (
              <p className="text-xs text-green-700 dark:text-green-300 mt-2 text-center">
                <LuCircleDot className="inline-block align-middle" /> الحصة مفتوحة الآن لهذه الشعبة — الطلاب يرون زر الانضمام.
              </p>
            )}
            {lessonRoomClassId && (
              <JitsiRoom
                classId={lessonRoomClassId}
                displayName={user.name || user.username || 'المعلم'}
                onClose={() => setLessonRoomClassId(null)}
              />
            )}
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-gray-800/60 p-6 rounded-2xl border border-slate-200 dark:border-gray-700 space-y-4">
          <div className="flex justify-between items-center">
            <h3 className="text-xl font-semibold text-pink-700 dark:text-pink-300"><FaPen className="inline-block me-2" /> إدارة الواجبات</h3>
            <button onClick={() => setShowAssignmentChoice(true)} className="btn-primary bg-gradient-to-r from-pink-500 to-purple-600 py-2 px-4 text-sm rounded-md text-white"><FaPen className="inline-block me-2" /> إضافة واجب</button>
          </div>
          {homeworks.length > 0 ? (
            <div className="space-y-3 max-h-60 overflow-y-auto">
              {homeworks.map(hw => (
                <div key={hw.id} className="p-3 rounded-xl border border-slate-200 dark:border-gray-700 bg-white dark:bg-black/30 flex justify-between items-start gap-3">
                  <div className="flex-1">
                    <p className="text-slate-800 dark:text-gray-100 text-sm">{hw.text}</p>
                    {hw.section && classes.find(c => c.id === hw.section) && (
                      <span className="text-xs bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded-full">{classes.find(c => c.id === hw.section).name}</span>
                    )}
                    {hw.is_draft && <span className="text-xs bg-yellow-500/20 text-yellow-700 dark:text-yellow-300 px-2 py-0.5 rounded-full mr-2"><LuSave className="inline-block align-middle" /> مسودة</span>}
                  </div>
                  <button onClick={() => deleteHomework(hw.id)} className="p-1.5 bg-red-100 dark:bg-red-600/30 text-red-700 dark:text-red-300 rounded-lg border border-red-300 dark:border-red-500/30 hover:bg-red-600/50 text-xs"><FaTrashAlt /></button>
                </div>
              ))}
            </div>
          ) : <p className="text-slate-500 dark:text-gray-400 text-center py-4">لا توجد واجبات.</p>}
        </div>

        {/* قسم الإعلانات العامة للمعلم */}
        <div className="bg-slate-50 dark:bg-gray-800/60 p-6 rounded-2xl border border-amber-300 dark:border-amber-500/20">
          <div className="flex justify-between items-center flex-wrap gap-3 mb-4">
            <h3 className="text-xl font-semibold text-amber-700 dark:text-amber-300">
              <FaBullhorn className="inline-block me-2" /> الإشعارات العامة
            </h3>
            <button
              onClick={() => {
                setEditingAnnouncementId(null); setAnnouncementTitle(''); setAnnouncementBody('');
                setCharCount(0); setAnnouncementAudience(ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
                setAnnouncementTargetClasses([]); setShowAnnouncementModal(true);
              }}
              className="bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded-md text-sm font-bold"
            >
              <FaPlus className="inline-block me-2" /> إشعار جديد
            </button>
          </div>
          <div className="bg-amber-500/10 border border-amber-300 dark:border-amber-500/20 rounded-lg p-2 text-xs text-amber-800 dark:text-amber-200 mb-3">
            <LuInfo className="inline-block align-middle" /> يتم فحص المحتوى تلقائياً بواسطة <strong>سند</strong>. إن كان آمناً يُنشر فوراً، وإلا يُرسل للمدير.
          </div>
          {announcements.length === 0 ? (
            <p className="text-slate-500 dark:text-gray-400 text-center py-4">لا توجد إشعارات.</p>
          ) : (
            <div className="space-y-3 max-h-[400px] overflow-y-auto">
              {announcements.map(item => (
                <div key={item.id} className="p-4 bg-white dark:bg-black/30 rounded-xl border border-slate-200 dark:border-gray-700 flex justify-between items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-slate-900 dark:text-white font-medium">{item.title}</span>
                      {getAudienceBadge(item)}
                      {getAnnouncementStatusBadge(item)}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-gray-400 mt-1">
                      من: {item.requestedByName || '—'}
                      {item.createdAt?.toDate?.() && ` • ${new Date(item.createdAt.toDate()).toLocaleString('ar-EG', { timeZone: 'Asia/Amman' })}`}
                    </p>
                    <p className="text-sm text-slate-700 dark:text-gray-300 mt-1 whitespace-pre-wrap break-words">{item.body}</p>
                  </div>
                  {item.requestedBy === user.id && (
                    <div className="flex gap-1 mr-2">
                      <button onClick={() => handleEditAnnouncement(item)} className="text-blue-700 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300 text-sm px-2 py-1"><FaPen /></button>
                      <button onClick={() => handleDeleteAnnouncement(item.id)} className="text-red-700 dark:text-red-400 hover:text-red-900 dark:hover:text-red-300 text-sm px-2 py-1"><FaTrashAlt /></button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-slate-50 dark:bg-gray-800/60 p-6 rounded-2xl border border-orange-300 dark:border-orange-500/20">
          <div className="flex justify-between items-center mb-4 flex-wrap gap-2">
            <h3 className="text-xl font-semibold text-orange-700 dark:text-orange-300">
              <FaFileAlt className="inline-block me-2" /> الاختبارات الإلكترونية
            </h3>
            <button
              onClick={() => navigate('/exams/new', { state: { back: '/' } })}
              className="btn-primary bg-orange-600 hover:bg-orange-700 py-2 px-4 text-sm rounded-md text-white"
            >
              + إنشاء اختبار جديد
            </button>
          </div>
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {exams.map(exam => (
              <div key={exam.id} className="p-3 bg-white dark:bg-black/30 rounded-xl border border-slate-200 dark:border-gray-700 flex justify-between items-center flex-wrap gap-3">
                <div>
                  <p className="text-slate-900 dark:text-white font-bold">{exam.title}</p>
                  <p className="text-xs text-slate-500 dark:text-gray-400">
                    المدة: {exam.duration ? `${exam.duration} دقيقة` : 'غير محددة'} |
                    الأسئلة: {exam.questions?.length || 0} |
                    التصحيح: <span className={exam.correctionMode === 'manual' ? 'text-amber-700 dark:text-amber-300' : 'text-green-700 dark:text-green-300'}>
                      {exam.correctionMode === 'manual' ? 'يدوي' : 'تلقائي'}
                    </span>
                  </p>
                </div>
                <button
                  onClick={() => navigate(`/exams/${exam.id}/results`, { state: { back: '/' } })}
                  className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-bold"
                >
                  عرض النتائج
                </button>
              </div>
            ))}
            {exams.length === 0 && (
              <p className="text-slate-500 dark:text-gray-400 text-center py-4">لا توجد اختبارات بعد.</p>
            )}
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-gray-800/60 p-6 rounded-2xl border border-slate-200 dark:border-gray-700">
          <div className="flex flex-wrap justify-between items-center gap-3">
            <h3 className="text-xl font-semibold text-blue-700 dark:text-blue-300"><FaUser className="inline-block me-2" /> إدارة الطلاب</h3>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => setShowStudentsModal(true)} className="btn-primary bg-purple-600 hover:bg-purple-700 py-2 px-4 text-sm rounded-md text-white"><FaClipboardList className="inline-block me-2" /> عرض الطلبة</button>
              <button onClick={() => setShowPrintModal(true)} className="btn-primary bg-teal-600 hover:bg-teal-700 py-2 px-4 text-sm rounded-md text-white"><FaPrint className="inline-block me-2" /> طباعة الجدول</button>
            </div>
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-gray-800/60 p-6 rounded-2xl border border-slate-200 dark:border-gray-700 space-y-4">
          <h3 className="text-xl font-semibold text-purple-800 dark:text-purple-200"><FaClock className="inline-block me-2" /> جدولة المواعيد</h3>
          <button onClick={() => setShowLessonModal(true)} className="btn-primary bg-gradient-to-r from-indigo-500 to-blue-600 py-3 px-6 rounded-md text-white font-bold shadow-lg hover:scale-105 transition-transform">
            <FaClock className="inline-block me-2" /> إدارة وتعديل المواعيد
          </button>
        </div>
      </div>

      {/* Modal إعلان المعلم */}
      {showAnnouncementModal && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowAnnouncementModal(false)}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-2xl w-full border border-amber-300 dark:border-amber-500/30 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-semibold text-amber-700 dark:text-amber-300">
                <FaBullhorn className="inline-block me-2" /> {editingAnnouncementId ? 'تعديل الإعلان' : 'إشعار جديد'}
              </h3>
              <button onClick={() => setShowAnnouncementModal(false)} className="text-slate-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white text-2xl"><FaTimes /></button>
            </div>

            <div className="bg-amber-500/10 border border-amber-300 dark:border-amber-500/20 rounded-lg p-2 text-xs text-amber-800 dark:text-amber-200 mb-3">
              <LuInfo className="inline-block align-middle" /> يتم فحص المحتوى تلقائياً بواسطة <strong>سند</strong> قبل الإرسال.
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm text-slate-700 dark:text-gray-300 mb-1">العنوان <span className="text-red-700 dark:text-red-400">*</span></label>
                <input type="text" className="w-full bg-white dark:bg-gray-800 text-right p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white" value={announcementTitle} onChange={(e) => setAnnouncementTitle(e.target.value)} />
              </div>

              <div>
                <label className="block text-sm text-slate-700 dark:text-gray-300 mb-1">المحتوى <span className="text-red-700 dark:text-red-400">*</span></label>
                <textarea className="w-full bg-white dark:bg-gray-800 text-right p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white resize-none h-32" value={announcementBody} onChange={(e) => { if (e.target.value.length <= 10000) { setAnnouncementBody(e.target.value); setCharCount(e.target.value.length); } else { toast.error('الحد الأقصى 10000 حرف'); } }} />
                <div className="text-xs text-slate-500 dark:text-gray-400 mt-1 text-left">{charCount} / 10000</div>
              </div>

              <div className="bg-purple-500/10 border border-purple-300 dark:border-purple-500/20 rounded-lg p-2 text-xs text-purple-800 dark:text-purple-200">
                <LuSchool className="inline-block align-middle" /> سيصل هذا الإشعار لطلاب شعبك فقط.
              </div>

              <div className="flex gap-3">
                <button onClick={handleCreateAnnouncement} disabled={moderating}
                  className="btn-primary bg-amber-600 hover:bg-amber-700 disabled:opacity-50 px-6 py-2 rounded-md text-white flex items-center gap-2">
                  {moderating ? <><FaSpinner className="animate-spin" /> جاري الفحص...</> : (editingAnnouncementId ? 'إرسال للمراجعة' : 'فحص وإرسال')}
                </button>
                <button onClick={() => {
                  setShowAnnouncementModal(false); setEditingAnnouncementId(null);
                  setAnnouncementTitle(''); setAnnouncementBody(''); setCharCount(0);
                  setAnnouncementAudience(ANNOUNCEMENT_AUDIENCE.ALL_STUDENTS);
                  setAnnouncementTargetClasses([]);
                }} className="btn-primary bg-slate-200 dark:bg-gray-600 hover:bg-slate-300 dark:hover:bg-gray-700 px-6 py-2 rounded-md text-slate-900 dark:text-white">إلغاء</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <PrintStudentsModal isOpen={showPrintModal} onClose={() => setShowPrintModal(false)} students={myStudents} />
      {selectedStudentForReport && (
        <ReportModal
          isOpen={showReportModal}
          onClose={() => { setShowReportModal(false); setSelectedStudentForReport(null); }}
          student={selectedStudentForReport}
          requesterId={user.id}
          requesterName={user.name || user.username || 'معلم'}
        />
      )}

      {showStudentsModal && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-40 p-4" onClick={() => setShowStudentsModal(false)}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-4xl w-full max-h-[80vh] overflow-y-auto border border-slate-200 dark:border-gray-700" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-semibold text-blue-700 dark:text-blue-300">قائمة الطلاب ({myStudents.length})</h3>
              <button onClick={() => setShowStudentsModal(false)} className="text-slate-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white text-2xl"><LuX className="inline-block align-middle" /></button>
            </div>
            <div className="space-y-3">
              {myStudents.map(s => {
                const classNames = s.classes?.map(c => c.name).filter(Boolean).join(', ') || 'لا توجد شعبة';
                const warningCount = getActiveWarnings(s.warnings || []).length;
                return (
                  <div key={s.id} className={`p-3 rounded-xl border flex flex-wrap justify-between items-center gap-3 ${s.isFrozen ? 'bg-slate-50 dark:bg-gray-800/60 border-slate-200 dark:border-gray-700 opacity-80' : 'bg-slate-100 dark:bg-gray-800/30 border-slate-200 dark:border-gray-700'}`}>
                    <div className="flex items-center gap-3 flex-wrap flex-1">
                      <span className="text-slate-900 dark:text-white text-sm font-medium">{s.name || s.username}</span>
                      {s.serialNumber && <span className="text-xs text-cyan-700 dark:text-cyan-300 font-mono" dir="ltr">#{s.serialNumber}</span>}
                      <span className="text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 rounded border border-blue-300 dark:border-blue-500/20">الشعب: {classNames}</span>
                      {s.isFrozen && <span className="text-xs text-orange-700 dark:text-orange-400 bg-orange-50 dark:bg-orange-950/40 px-2 py-0.5 rounded"><LuHourglass className="inline-block align-middle" /> مجمد</span>}
                      <span className="text-xs text-yellow-700 dark:text-yellow-300 bg-yellow-50 dark:bg-yellow-950/40 px-2 py-0.5 rounded border border-yellow-300 dark:border-yellow-500/30">الإنذارات: {warningCount}/3</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <button onClick={() => openWarningModal(s)} className="text-xs bg-yellow-500/20 text-yellow-700 dark:text-yellow-300 border border-yellow-300 dark:border-yellow-500/30 px-2 py-1 rounded-lg">إنذار</button>
                      <button onClick={() => { setSelectedStudentForReport(s); setShowReportModal(true); }} className="text-xs bg-red-500/20 text-red-700 dark:text-red-400 border border-red-300 dark:border-red-500/30 px-2 py-1 rounded-lg">بلاغ</button>
                      <button onClick={() => { setSelectedStudentForMessage(s); setShowGeneralMessageModal(true); }} className="text-xs bg-green-500/20 text-green-700 dark:text-green-300 border border-green-300 dark:border-green-500/30 px-2 py-1 rounded-lg">رسالة</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {showWarningModal && selectedStudentForWarning && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowWarningModal(false)}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-md w-full border border-yellow-300 dark:border-yellow-500/30" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-xl font-semibold text-yellow-700 dark:text-yellow-300 mb-4"><FaExclamationTriangle className="inline-block me-2" /> إصدار إنذار</h3>
            <p className="text-slate-700 dark:text-gray-300 text-sm mb-2">الطالب: <strong>{selectedStudentForWarning.name}</strong></p>
            <p className="text-slate-500 dark:text-gray-400 text-xs mb-2">الإنذارات النشطة: {getActiveWarnings(selectedStudentForWarning.warnings || []).length} / 3</p>
            <div className="space-y-4">
              <textarea className="bg-white dark:bg-gray-800 w-full h-24 text-right p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white resize-none" placeholder="اكتب وصف المخالفة..." value={warningDescription} onChange={(e) => setWarningDescription(e.target.value)} />
              <div className="bg-yellow-500/10 p-3 rounded-xl border border-yellow-300 dark:border-yellow-500/20 text-xs text-yellow-700 dark:text-yellow-300">
                سيتم حفظ طلب الإنذار وإرساله رسمياً إلى ولي الأمر بعد مراجعة <strong>مدير النظام</strong>.
              </div>
              <div className="flex gap-3">
                <button onClick={confirmWarning} className="btn-primary bg-yellow-600 hover:bg-yellow-700 px-6 py-2 rounded-md text-white">حفظ الطلب</button>
                <button onClick={() => setShowWarningModal(false)} className="btn-primary bg-slate-200 dark:bg-gray-600 hover:bg-slate-300 dark:hover:bg-gray-700 px-6 py-2 rounded-md text-slate-900 dark:text-white">إلغاء</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showGeneralMessageModal && selectedStudentForMessage && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowGeneralMessageModal(false)}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-lg w-full border border-slate-200 dark:border-gray-700" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-xl font-semibold text-green-700 dark:text-green-300 mb-4"><FaPaperPlane className="inline-block me-2" /> رسالة إلى {selectedStudentForMessage.name}</h3>
            <div className="space-y-3">
              <input type="text" className="bg-white dark:bg-gray-800 w-full text-right p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white" placeholder="الموضوع" value={generalMessageSubject} onChange={(e) => setGeneralMessageSubject(e.target.value)} />
              <textarea className="bg-white dark:bg-gray-800 w-full h-32 text-right p-2 border border-slate-200 dark:border-gray-600 rounded-md text-slate-900 dark:text-white resize-none" placeholder="نص الرسالة..." value={generalMessageText} onChange={(e) => setGeneralMessageText(e.target.value)} />
              <div className="bg-blue-500/10 p-3 rounded-xl border border-blue-300 dark:border-blue-500/20 text-xs text-blue-800 dark:text-blue-200">
                <LuMail className="inline-block align-middle" /> سيتم حفظ الرسالة كطلب معلّق، ولن تُرسل إلا بعد اعتماد <strong>مدير النظام</strong>.
              </div>
              <div className="flex gap-3">
                <button onClick={handleSaveGeneralMessage} className="btn-primary bg-green-600 hover:bg-green-700 px-6 py-2 rounded-md text-white"><FaPaperPlane className="inline-block me-2" /> حفظ الطلب</button>
                <button onClick={() => setShowGeneralMessageModal(false)} className="btn-primary bg-slate-200 dark:bg-gray-600 hover:bg-slate-300 dark:hover:bg-gray-700 px-6 py-2 rounded-md text-slate-900 dark:text-white">إلغاء</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showReviewModal && selectedReviewStudent && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowReviewModal(false)}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-lg w-full border border-blue-300 dark:border-blue-500/30" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-xl font-semibold text-blue-700 dark:text-blue-300 mb-4"><FaClipboardList className="inline-block me-2" /> مراجعة طلب التعديل</h3>
            <p className="text-slate-700 dark:text-gray-300 text-sm mb-3">الطالب: <strong>{selectedReviewStudent.name}</strong></p>
            <div className="bg-amber-500/10 p-3 rounded-xl border border-amber-300 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 mb-3">
              <LuTriangleAlert className="inline-block align-middle" /> إشعار الموافقة/الرفض سيُرسل لولي الأمر بعد اعتماد <strong>مدير النظام</strong>.
            </div>
            <div className="flex gap-3 mt-4">
              <button onClick={() => acceptReview(selectedReviewStudent.id)} className="btn-primary bg-green-600 px-6 py-2 rounded-md text-white"><FaCheckCircle className="inline-block me-2" /> قبول</button>
              <button onClick={() => rejectReview(selectedReviewStudent.id)} className="btn-primary bg-red-600 px-6 py-2 rounded-md text-white"><FaTimesCircle className="inline-block me-2" /> رفض</button>
              <button onClick={() => setShowReviewModal(false)} className="btn-primary bg-slate-200 dark:bg-gray-600 px-6 py-2 rounded-md text-slate-900 dark:text-white">إلغاء</button>
            </div>
          </div>
        </div>
      )}

      {showApologyModal && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowApologyModal(false)}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-md w-full border border-orange-300 dark:border-orange-500/30" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-xl font-semibold text-orange-700 dark:text-orange-300 mb-4">اعتذار عن الحصة القادمة</h3>
            <p className="text-slate-700 dark:text-gray-300 text-sm mb-4">اختر الإجراء المناسب:</p>
            <div className="space-y-3">
              <button onClick={() => { setShowApologyModal(false); setShowLessonModal(true); }} className="w-full bg-indigo-600 hover:bg-indigo-700 text-white py-3 rounded-xl font-bold">
                تحديد حصة تعويض عن الإلغاء
              </button>
              <button onClick={handlePostponeLesson} className="w-full bg-orange-600 hover:bg-orange-700 text-white py-3 rounded-xl font-bold">
                تأجيل إلى الحصة التي تليها
              </button>
              <button onClick={() => setShowApologyModal(false)} className="w-full bg-slate-200 dark:bg-gray-700 hover:bg-slate-300 dark:hover:bg-gray-600 text-slate-900 dark:text-white py-2 rounded-xl text-sm">إلغاء</button>
            </div>
          </div>
        </div>
      )}

      {showNotificationsModal && (
        <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={handleCloseNotifications}>
          <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-lg w-full max-h-[70vh] overflow-y-auto border border-slate-200 dark:border-gray-700" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-semibold text-purple-700 dark:text-purple-300"><FaBell className="inline-block me-2" /> الإشعارات</h3>
              <button onClick={handleCloseNotifications} className="text-slate-500 dark:text-gray-400 hover:text-slate-900 dark:hover:text-white text-2xl"><LuX className="inline-block align-middle" /></button>
            </div>
            <p className="text-xs text-slate-500 dark:text-gray-500 mb-3"><LuPin className="inline-block align-middle" /> ستُحذف تلقائياً عند الإغلاق.</p>
            {!notificationsActive && (
              <div className="mb-4 p-3 bg-yellow-500/10 rounded-xl border border-yellow-300 dark:border-yellow-500/20 text-yellow-800 dark:text-yellow-200 text-sm">
                <LuTriangleAlert className="inline-block align-middle" /> الإشعارات غير مفعلة. اضغط على زر الجرس لتفعيلها.
              </div>
            )}
            {notifications.length === 0 ? (
              <p className="text-slate-500 dark:text-gray-400 text-center py-4">لا توجد إشعارات</p>
            ) : (
              <div className="space-y-3">
                {notifications.map((n) => (
                  <div key={n.id} className="p-3 rounded-xl border bg-slate-50 dark:bg-gray-800/60 border-blue-300 dark:border-blue-500/40">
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

      <ChoiceModal
        isOpen={showAssignmentChoice}
        onClose={() => { setShowAssignmentChoice(false); setSelectedAssignmentType(null); }}
        onSelect={(type) => { setSelectedAssignmentType(type); setShowAssignmentChoice(false); setShowAssignmentModal(true); }}
        title="نوع الواجب"
        options={[
          { value: 'now', label: 'نشر فوراً' },
          { value: 'schedule', label: 'جدولة' },
          { value: 'draft', label: 'حفظ كمسودة' },
          { value: 'delay', label: 'نشر بعد وقت' }
        ]}
      />

      {showInfoModal && (() => {
        const p = { ...user, ...(myProfile || {}) };
        const rows = [
          ['الاسم', p.name],
          ['اسم المستخدم', p.username],
          ['الجنس', p.gender],
          ['العمر', p.age],
          ['رقم الهاتف', p.phone],
          ['البلد', p.country]
        ].filter(([, v]) => v !== undefined && v !== null && v !== '');
        return (
          <div className="fixed inset-0 bg-black/50 dark:bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowInfoModal(false)}>
            <div className="bg-white dark:bg-gray-900 p-6 rounded-3xl max-w-md w-full border border-blue-300 dark:border-blue-500/30" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-xl font-semibold text-blue-700 dark:text-blue-300 mb-4"><FaUser className="inline-block me-2" /> معلوماتي</h3>
              <div className="bg-cyan-500/10 border border-cyan-300 dark:border-cyan-500/30 rounded-xl p-3 mb-4 text-center">
                <p className="text-xs text-cyan-700 dark:text-cyan-300 mb-1">الرقم التسلسلي</p>
                <p className="text-lg font-bold text-cyan-800 dark:text-cyan-100 font-mono tracking-widest" dir="ltr">{p.serialNumber || '—'}</p>
              </div>
              <div className="space-y-2">
                {rows.map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-3 p-2 rounded-lg bg-slate-50 dark:bg-gray-800/60 border border-slate-200 dark:border-gray-700">
                    <span className="text-sm text-slate-500 dark:text-gray-400">{label}</span>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white" dir="auto">{String(value)}</span>
                  </div>
                ))}
                <div className="flex justify-between gap-3 p-2 rounded-lg bg-slate-50 dark:bg-gray-800/60 border border-slate-200 dark:border-gray-700">
                  <span className="text-sm text-slate-500 dark:text-gray-400">عدد شعبك</span>
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">{classes.length}</span>
                </div>
              </div>
              <button onClick={() => setShowInfoModal(false)} className="mt-4 w-full py-3 rounded-md bg-slate-200 dark:bg-gray-600 hover:bg-slate-300 dark:hover:bg-gray-700 text-slate-900 dark:text-white">إغلاق</button>
            </div>
          </div>
        );
      })()}

      <AddAssignmentModal
        isOpen={showAssignmentModal}
        onClose={() => { setShowAssignmentModal(false); setSelectedAssignmentType(null); }}
        onSubmit={saveHomeworkFromModal}
        classesList={classes}
        initialMode={selectedAssignmentType || 'now'}
      />

      <AddLessonModal
        isOpen={showLessonModal}
        onClose={() => setShowLessonModal(false)}
        onSubmit={saveLessonTimesFromModal}
        initialTimes={lessonTimes}
        classesList={classes}
      />
    </div>
  );
};

export default TeacherPanel;
