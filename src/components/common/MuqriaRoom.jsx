import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { JITSI_DOMAIN } from '../../constants';
import {
  muqriaStatus, muqriaEnd, muqriaPing, muqriaHeartbeat, muqriaLeft, muqriaLeftKeepalive
} from '../../services/liveSessions';
import { LuInfo } from 'react-icons/lu';

const STATUS_POLL_MS = 15000;    // الطالب يتحقق كل 15 ثانية هل انتهت المقرئة
const PING_MS = 25000;          // المسؤول يثبت حضوره كل 25 ثانية
const HEARTBEAT_MS = 60000;     // الطالب يثبت حضوره كل دقيقة (لحذف الغرفة الفارغة)

const TOOLBAR_BUTTONS = [
  'camera', 'chat', 'closedcaptions', 'desktop', 'filmstrip', 'fullscreen', 'hangup',
  'microphone', 'noisesuppression', 'participants-pane', 'raisehand', 'reactions',
  'select-background', 'settings', 'tileview', 'toggle-camera', 'videoquality'
];
const MODERATOR_EXTRA = ['mute-everyone', 'mute-video-everyone', 'shareaudio', 'sharedvideo', 'recording'];

function loadJitsiScript() {
  return new Promise((resolve, reject) => {
    if (window.JitsiMeetExternalAPI) return resolve();
    const existing = document.getElementById('jitsi-external-api');
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('تعذر تحميل المحاضرة')));
      return;
    }
    const s = document.createElement('script');
    s.id = 'jitsi-external-api';
    s.src = `https://${JITSI_DOMAIN}/external_api.js`;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('تعذر تحميل المحاضرة'));
    document.body.appendChild(s);
  });
}

/**
 * غرفة المقرئة.
 * data: { jwt, roomName, name, avatar, muqriaName, muqriaId, moderator? }
 * المشارك: يتحدث ويفتح الكاميرا ويستخدم الدردشة عادي (مثل أي اجتماع).
 * المسؤول (moderator): يتحكم بالغرفة وله زر إنهاء المقرئة للجميع.
 */
const MuqriaRoom = ({ data, onClose }) => {
  const containerRef = useRef(null);
  const apiRef = useRef(null);
  const closingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const moderator = !!data.moderator;

  // إعلام السيرفر بأني غادرت: إن كنت آخر واحد تُحذف المقرئة بكل بياناتها
  const notifyLeftRef = useRef(() => {});
  notifyLeftRef.current = () => {
    if (moderator) muqriaPing(data.muqriaId, true).catch(() => {});
    else if (data.pid) muqriaLeft(data.muqriaId, data.pid).catch(() => {});
  };

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [askEnd, setAskEnd] = useState(false);

  useEffect(() => {
    let disposed = false;
    let statusTimer = null;
    let loadingTimer = null;
    let pingTimer = null;
    let hbTimer = null;

    const shutdown = () => {
      if (apiRef.current) {
        try { apiRef.current.dispose(); } catch (e) { /* ignore */ }
        apiRef.current = null;
      }
    };

    const onPageHide = () => {
      if (!closingRef.current && data.pid) muqriaLeftKeepalive(data.muqriaId, data.pid);
    };

    const closeRoom = (msg) => {
      if (closingRef.current) return;
      closingRef.current = true;
      if (statusTimer) clearInterval(statusTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (hbTimer) clearInterval(hbTimer);
      notifyLeftRef.current();
      shutdown();
      if (msg) toast(msg, { icon: <LuInfo />, duration: 5000 });
      if (onCloseRef.current) onCloseRef.current();
    };

    (async () => {
      try {
        await loadJitsiScript();
        if (disposed || !containerRef.current) return;

        const options = {
          roomName: data.roomName,
          parentNode: containerRef.current,
          width: '100%',
          height: '100%',
          lang: 'ar',
          jwt: data.jwt,
          userInfo: { displayName: data.name },
          configOverwrite: {
            prejoinConfig: { enabled: false, hideDisplayName: true },
            prejoinPageEnabled: false,
            requireDisplayName: false,
            readOnlyName: true,
            disableProfile: true,
            disableDeepLinking: true,
            defaultLanguage: 'ar',
            startWithAudioMuted: true,
            startWithVideoMuted: true,
            disableInviteFunctions: true,
            securityUi: { hideLobbyButton: true, disableLobbyPassword: true },
            toolbarButtons: moderator ? [...TOOLBAR_BUTTONS, ...MODERATOR_EXTRA] : TOOLBAR_BUTTONS,
            buttonsWithNotifyClick: [
              { key: 'hangup', preventExecution: true },
              { key: 'hangup-menu', preventExecution: true },
              { key: 'end-meeting', preventExecution: true }
            ],
            subject: data.muqriaName ? `مقرئة ${data.muqriaName}` : 'مقرئة'
          },
          interfaceConfigOverwrite: {
            SETTINGS_SECTIONS: ['devices', 'language', 'sounds'],
            JITSI_WATERMARK_LINK: '',
            BRAND_WATERMARK_LINK: '',
            SUPPORT_URL: ''
          }
        };

        const api = new window.JitsiMeetExternalAPI(JITSI_DOMAIN, options);
        apiRef.current = api;

        api.addListener('videoConferenceJoined', () => {
          setLoading(false);
          try { api.executeCommand('displayName', data.name); } catch (e) { /* ignore */ }
          if (data.avatar) {
            try { api.executeCommand('avatarUrl', data.avatar); } catch (e) { /* ignore */ }
          }
        });

        api.addListener('displayNameChange', (e) => {
          if (e && e.displayname && e.displayname !== data.name) {
            try { api.executeCommand('displayName', data.name); } catch (err) { /* ignore */ }
          }
        });

        api.addListener('toolbarButtonClicked', (e) => {
          if (!e) return;
          if (e.key === 'end-meeting') {
            // اختار المسؤول "إنهاء الاجتماع للجميع" من قائمة جيتسي
            if (moderator) endForAllRef.current();
            else closeRoom();
          } else if (e.key === 'hangup' || e.key === 'hangup-menu') {
            if (moderator) setAskEnd(true);
            else closeRoom();
          }
        });

        api.addListener('readyToClose', () => closeRoom());
        // خرج الطالب من الغرفة لأي سبب (إنهاء الاجتماع للجميع من المسؤول مثلاً)
        api.addListener('videoConferenceLeft', () => closeRoom(moderator ? '' : 'انتهت المقرئة.'));
        api.addListener('participantKickedOut', (e) => {
          if (e && e.kicked && e.kicked.local) closeRoom('تم إخراجك من المقرئة.');
        });

        loadingTimer = setTimeout(() => setLoading(false), 8000);

        // المسؤول: نبضة حضور (الطلاب لا يدخلون إلا بعد دخوله)
        if (moderator) {
          const beat = async () => {
            try {
              const r = await muqriaPing(data.muqriaId);
              if (r && r.active === false) closeRoom('انتهت المقرئة.');
            } catch (e) { /* ignore */ }
          };
          beat();
          pingTimer = setInterval(beat, PING_MS);
        }

        // الطالب: نبضة حضور كل دقيقة + إعلام السيرفر عند إغلاق التبويب فجأة
        if (!moderator && data.pid) {
          hbTimer = setInterval(async () => {
            try {
              const r = await muqriaHeartbeat(data.muqriaId, data.pid);
              if (r && r.active === false) closeRoom('انتهت المقرئة.');
            } catch (e) { /* ignore */ }
          }, HEARTBEAT_MS);
          window.addEventListener('pagehide', onPageHide);
        }

        // لو أنهى المسؤول المقرئة يخرج الجميع تلقائياً
        statusTimer = setInterval(async () => {
          try {
            const st = await muqriaStatus(data.muqriaId);
            if (!st.active) closeRoom('انتهت المقرئة.');
          } catch (e) { /* خطأ مؤقت في الشبكة: نتجاهله */ }
        }, STATUS_POLL_MS);
      } catch (e) {
        if (!disposed) {
          setError(e.message || 'تعذر فتح الغرفة');
          setLoading(false);
        }
      }
    })();

    return () => {
      disposed = true;
      if (statusTimer) clearInterval(statusTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (hbTimer) clearInterval(hbTimer);
      if (loadingTimer) clearTimeout(loadingTimer);
      window.removeEventListener('pagehide', onPageHide);
      shutdown();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const handleEndForAll = async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setAskEnd(false);
    try {
      // 1) نعطّل الدخول والبقاء (الطلاب يخرجون خلال ثوانٍ عبر المتابعة)
      await muqriaEnd(data.muqriaId);
    } catch (e) {
      toast.error('تعذر إنهاء المقرئة: ' + (e.message || ''));
    }
    // 2) نُخرج الجميع من الغرفة فوراً (أمر إنهاء الاجتماع للجميع في جيتسي)
    try { if (apiRef.current) apiRef.current.executeCommand('endConference'); } catch (e) { /* ignore */ }
    toast.success('تم إنهاء المقرئة للجميع.');
    setTimeout(() => { if (onCloseRef.current) onCloseRef.current(); }, 700);
  };
  const endForAllRef = useRef(handleEndForAll);
  endForAllRef.current = handleEndForAll;

  const handleLeaveOnly = () => {
    closingRef.current = true;
    // نُعلم السيرفر أنني غادرت (إن كنت آخر واحد تُحذف بيانات المقرئة)
    notifyLeftRef.current();
    if (onCloseRef.current) onCloseRef.current();
  };

  return createPortal(
    <div className="fixed inset-0 z-[9999] bg-gray-950" style={{ height: '100dvh' }} dir="rtl">
      {loading && !error && !askEnd && (
        <div className="absolute inset-0 flex items-center justify-center text-gray-300 text-lg">
          جاري الدخول إلى المقرئة...
        </div>
      )}
      {error && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 p-6 text-center">
          <p className="text-red-500 text-lg max-w-md leading-8">{error}</p>
          <button
            type="button"
            onClick={() => onCloseRef.current && onCloseRef.current()}
            className="bg-slate-700 hover:bg-slate-800 text-white px-8 py-3 rounded-xl font-bold"
          >
            إغلاق
          </button>
        </div>
      )}
      <div ref={containerRef} className="absolute inset-0" />

      {askEnd && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-4">
          <div className="bg-white dark:bg-slate-800 text-slate-800 dark:text-white rounded-2xl p-6 w-full max-w-sm space-y-4 text-center">
            <h3 className="text-lg font-bold">مغادرة المقرئة</h3>
            <p className="text-sm text-slate-600 dark:text-gray-300 leading-7">
              هل تريد المغادرة فقط (تبقى المقرئة مفتوحة ويمكنك العودة)، أم إنهاءها للجميع؟
            </p>
            <div className="flex flex-col gap-2">
              <button type="button" onClick={handleLeaveOnly} className="bg-slate-600 hover:bg-slate-700 text-white py-3 rounded-xl font-bold">
                مغادرة فقط
              </button>
              <button type="button" onClick={handleEndForAll} className="bg-red-600 hover:bg-red-700 text-white py-3 rounded-xl font-bold">
                إنهاء المقرئة للجميع
              </button>
              <button type="button" onClick={() => setAskEnd(false)} className="text-slate-500 dark:text-gray-400 py-2 text-sm">
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
};

export default MuqriaRoom;
