// src/components/common/Portal.jsx
// يعرض محتواه مباشرة داخل #root (خارج أي بطاقة أو قسم): النافذة المنبثقة (fixed) لا تُحبس
// ولا تُقصّ داخل بطاقة أبيها حتى لو كان عليها تأثير حركة/تحويل (transform) يغيّر مرجع التموضع.
// نستخدم #root (لا body) حتى يبقى تنسيق نظام التصميم (design-system.css) مطبّقاً على النافذة.
import { createPortal } from 'react-dom';

const Portal = ({ children }) => {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.getElementById('root') || document.body);
};

export default Portal;
