import React, { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import toast, { Toaster } from 'react-hot-toast';
import { auth } from './services/firebaseAuth';
import { db } from './firebase';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc, getDocs, query, collection, where, updateDoc } from 'firebase/firestore';
import { fetchClassNames } from './utils/helpers';
import { useDynamicBackground } from './hooks/useDynamicBackground';
import { ConfirmProvider } from './components/common/ConfirmContext';
import Login from './components/auth/Login';
import CompleteProfile from './components/auth/CompleteProfile';
import FrozenAccount from './components/common/FrozenAccount';
import SupervisorPanel from './components/panels/SupervisorPanel';
import TeacherPanel from './components/panels/TeacherPanel';
import StudentPanel from './components/panels/StudentPanel';
import SystemManagerPanel from './components/panels/SystemManagerPanel';
import SupportButton from './components/common/SupportButton';
import SupportPage from './pages/SupportPage';
import RegisterPage from './pages/RegisterPage';
import Footer from './components/common/Footer';
import {
  ExamCreatePage, ExamEditPage, ExamTakePage, ExamResultsPage, ExamAnswersPage
} from './pages/ExamPages';
// الثيم
import { initTheme } from './utils/theme';
import ThemeToggle from './components/common/ThemeToggle';
import PerfModeSwitch from './components/common/PerfModeSwitch';
// المؤثرات البصرية
import EffectsLayer from './components/common/EffectsLayer';
import { installToastConfetti } from './utils/confetti';

// ===== إسكات رسائل لوحة التحكم (Console) في النسخة المنشورة =====
// لإظهارها عند الحاجة (للمطوّر فقط): أضف ?debug=1 لرابط الموقع وتُحفظ في المتصفح، ولإيقافها ?debug=0
if (typeof window !== 'undefined' && import.meta.env.PROD) {
  try {
    const dbg = new URLSearchParams(window.location.search).get('debug');
    if (dbg === '1') localStorage.setItem('rr_debug', '1');
    if (dbg === '0') localStorage.removeItem('rr_debug');
    if (localStorage.getItem('rr_debug') !== '1') {
      const noop = () => {};
      ['log', 'info', 'debug', 'warn', 'error', 'trace'].forEach((k) => { console[k] = noop; });
      window.addEventListener('unhandledrejection', (e) => e.preventDefault());
      window.addEventListener('error', (e) => e.preventDefault());
    }
  } catch (e) { /* ignore */ }
}

// ---------- مزامنة سجل الدور مع السيرفر (جلسات الدخول القديمة) ----------
const ensureRoleSync = async (firebaseUser) => {
  try {
    const key = `rr_role_sync_${firebaseUser.uid}`;
    if (sessionStorage.getItem(key)) return;
    const token = await firebaseUser.getIdToken();
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'sync' })
    });
    if (res.ok) sessionStorage.setItem(key, '1');
  } catch {
    /* السيرفر غير متاح: نتابع (الدخول الجديد يسجّل الدور أيضاً) */
  }
};


// كل رسالة نجاح تُطلق قصاصات ملونة خفيفة
installToastConfetti(toast);

const MainDashboard = ({ user, onLogout }) => {
  if (user.role === 'system_manager') return <SystemManagerPanel user={user} onLogout={onLogout} />;
  if (user.role === 'supervisor') return <SupervisorPanel user={user} onLogout={onLogout} />;
  if (user.role === 'teacher') return <TeacherPanel user={user} onLogout={onLogout} />;
  return <StudentPanel user={user} onLogout={onLogout} />;
};

const App = () => {
  const [user, setUser] = useState(null);
  const [frozenUser, setFrozenUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pendingUserForComplete, setPendingUserForComplete] = useState(null);
  const location = useLocation();
  const isPublicRegister = location.pathname === '/register';

  useDynamicBackground();

  // تهيئة الثيم من localStorage قبل أي شيء
  useEffect(() => {
    initTheme();
  }, []);

  const handleLogout = async () => {
    await signOut(auth);
    setUser(null);
    setFrozenUser(null);
    setPendingUserForComplete(null);
  };

  const handleLogin = (userData) => {
    setUser(userData);
    setFrozenUser(null);
    setPendingUserForComplete(null);
  };

  const handleFrozen = async (frozenData) => {
    let classNames = [];
    if (frozenData.classIds) {
      const classMap = await fetchClassNames(frozenData.classIds);
      classNames = frozenData.classIds.map(id => classMap[id] || null).filter(Boolean);
    }
    setFrozenUser({ ...frozenData, class_name: classNames.join(', ') || 'غير محدد' });
    setUser(null);
    setPendingUserForComplete(null);
  };

  const handleCompleteProfileSuccess = (updatedUser) => {
    setUser(updatedUser);
    setPendingUserForComplete(null);
  };

  const handleCompleteProfile = (userData) => {
    setPendingUserForComplete(userData);
  };

  const checkSessionAndProfile = async (firebaseUser) => {
    if (!firebaseUser) {
      setUser(null); setFrozenUser(null); setPendingUserForComplete(null);
      setLoading(false);
      return;
    }

    // يسجّل السيرفر دور المستخدم (مرة واحدة لكل جلسة) لتعمل قواعد قاعدة البيانات الجديدة
    await ensureRoleSync(firebaseUser);

    try {
      let q = query(collection(db, 'profiles'), where('uid', '==', firebaseUser.uid));
      let querySnapshot = await getDocs(q);
      let docSnap = null;
      let docId = null;
      let profile = null;

      if (!querySnapshot.empty) {
        docSnap = querySnapshot.docs[0];
        docId = docSnap.id;
        profile = docSnap.data();
      } else {
        q = query(collection(db, 'profiles'), where('email', '==', firebaseUser.email));
        querySnapshot = await getDocs(q);
        if (!querySnapshot.empty) {
          docSnap = querySnapshot.docs[0];
          docId = docSnap.id;
          profile = docSnap.data();
          await updateDoc(doc(db, 'profiles', docId), { uid: firebaseUser.uid });
          const updatedDocSnap = await getDoc(doc(db, 'profiles', docId));
          if (updatedDocSnap.exists()) {
            profile = updatedDocSnap.data();
          }
        } else {
          setPendingUserForComplete({
            id: firebaseUser.uid,
            uid: firebaseUser.uid,
            email: firebaseUser.email,
            username: firebaseUser.displayName || ''
          });
          setUser(null); setFrozenUser(null); setLoading(false);
          return;
        }
      }

      if (profile.isFrozen) {
        let classNames = [];
        if (profile.classIds) {
          const classMap = await fetchClassNames(profile.classIds);
          classNames = profile.classIds.map(id => classMap[id] || null).filter(Boolean);
        }
        setFrozenUser({
          id: docId,
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          username: profile.username,
          role: profile.role,
          name: profile.name,
          phone: profile.phone,
          class_name: classNames.join(', ') || 'غير محدد'
        });
        setUser(null); setPendingUserForComplete(null); setLoading(false);
        return;
      }

      if (profile.role === 'supervisor' || profile.role === 'system_manager') {
        if (!profile.isProfileComplete) {
          setPendingUserForComplete({
            id: docId,
            uid: firebaseUser.uid,
            email: firebaseUser.email,
            username: profile.username || '',
            ...profile
          });
          setUser(null); setFrozenUser(null); setLoading(false);
          return;
        }
        setUser({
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
          canPublishAnnouncements: profile.canPublishAnnouncements !== false,
          serialNumber: profile.serialNumber || ''
        });
        setFrozenUser(null); setPendingUserForComplete(null); setLoading(false);
        return;
      }

      if (!profile.isProfileComplete) {
        setPendingUserForComplete({
          id: docId,
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          username: profile.username || '',
          ...profile
        });
        setUser(null); setFrozenUser(null); setLoading(false);
        return;
      }

      setUser({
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
        isProfileComplete: true,
        serialNumber: profile.serialNumber || ''
      });
      setFrozenUser(null); setPendingUserForComplete(null); setLoading(false);
    } catch (err) {
      console.error(err);
      setUser(null); setFrozenUser(null); setPendingUserForComplete(null); setLoading(false);
    }
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      await checkSessionAndProfile(firebaseUser);
    });
    return () => unsubscribe();
  }, []);

  // محتوى الشاشة (نفس المنطق السابق دون تغيير)
  const renderContent = () => {
    // صفحة التسجيل العامة: مستقلة تماماً عن تسجيل الدخول
    if (isPublicRegister) return <RegisterPage />;

    if (loading) {
      return (
        <div className="container-center min-h-screen">
          <div className="flex flex-col items-center gap-6">
            <div className="fx-loader"><span /><span /><span /></div>
            <div className="text-gray-300 text-sm tracking-wide fx-breathe">جاري التحميل...</div>
            <div className="w-72 space-y-3">
              <div className="fx-skeleton h-12 rounded-xl" />
              <div className="fx-skeleton h-12 rounded-xl" />
              <div className="fx-skeleton h-12 w-2/3 rounded-xl" />
            </div>
          </div>
        </div>
      );
    }

    if (pendingUserForComplete) {
      return (
        <CompleteProfile
          user={pendingUserForComplete}
          onSuccess={handleCompleteProfileSuccess}
          onCancel={handleLogout}
        />
      );
    }

    if (frozenUser) {
      return <FrozenAccount user={frozenUser} onLogout={handleLogout} />;
    }

    if (!user) {
      return (
        <Login
          onLogin={handleLogin}
          onFrozen={handleFrozen}
          onCompleteProfile={handleCompleteProfile}
        />
      );
    }

    return (
      <Routes>
        <Route
          path="/"
          element={
            <>
              <MainDashboard user={user} onLogout={handleLogout} />
              <SupportButton user={user} />
            </>
          }
        />
        <Route path="/support" element={<SupportPage user={user} />} />
        <Route
          path="/exams/new"
          element={user.role === 'teacher' ? <ExamCreatePage user={user} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/exams/:examId/edit"
          element={user.role === 'teacher' ? <ExamEditPage user={user} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/exams/:examId/take"
          element={user.role === 'student' ? <ExamTakePage user={user} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/exams/:examId/results"
          element={user.role === 'teacher' ? <ExamResultsPage user={user} /> : <Navigate to="/" replace />}
        />
        <Route path="/exams/:examId/answers/:resultId" element={<ExamAnswersPage user={user} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    );
  };

  // زر الثيم يظهر دائماً (حتى قبل تسجيل الدخول)
  // مفتاح الشاشة: يعيد تشغيل حركة الدخول عند الانتقال بين (تحميل / دخول / لوحة / صفحة)
  const screenKey = isPublicRegister
    ? 'register'
    : loading
    ? 'loading'
    : pendingUserForComplete
      ? 'complete'
      : frozenUser
        ? 'frozen'
        : !user
          ? 'login'
          : `app:${location.pathname}`;

  return (
    <>
      <EffectsLayer />
      <ThemeToggle />
      <PerfModeSwitch />
      <div className="rr-page-shell">
        <div key={screenKey} className="fx-page rr-page-content">
          {renderContent()}
        </div>
        <Footer />
      </div>
    </>
  );
};

const Root = () => (
  <BrowserRouter>
    <ConfirmProvider>
      <Toaster
        position="top-center"
        toastOptions={{
          duration: 3200,
          style: {
            background: 'rgba(10, 18, 36, 0.92)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            color: '#fff',
            border: '1px solid rgba(240, 198, 92, 0.35)',
            borderRadius: '18px',
            padding: '14px 18px',
            direction: 'rtl',
            boxShadow: '0 12px 40px -12px rgba(0, 0, 0, 0.55)'
          },
          success: { iconTheme: { primary: '#34d399', secondary: '#0a1224' } },
          error: { iconTheme: { primary: '#f87171', secondary: '#0a1224' } }
        }}
      />
      <App />
    </ConfirmProvider>
  </BrowserRouter>
);

export default Root;