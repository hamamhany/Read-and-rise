// src/hooks/useDynamicBackground.js
import { useEffect } from 'react';
import { getStoredTheme } from '../utils/theme';

export const useDynamicBackground = () => {
  useEffect(() => {
    const style = document.createElement('style');
    style.innerHTML = `
      @keyframes logoPulseSoft {
        0% { transform: scale(1); opacity: 0.12; }
        50% { transform: scale(1.04); opacity: 0.18; }
        100% { transform: scale(1); opacity: 0.12; }
      }
      .animate-logo-bg {
        animation: logoPulseSoft 6s ease-in-out infinite;
      }
    `;
    document.head.appendChild(style);

    const darkGradients = [
      'linear-gradient(135deg, #0a1224, #0f1c3d, #0a1330)',
      'linear-gradient(135deg, #070d22, #0c1733, #111d38)',
      'linear-gradient(135deg, #0a1224, #101a33, #0c162b)',
      'linear-gradient(135deg, #080f20, #0e1830, #131f3a)'
    ];

    const lightGradients = [
      'linear-gradient(135deg, #f7f5ee, #f1eee3, #faf8f2)',
      'linear-gradient(135deg, #faf8f2, #f3efe3, #f6f3ea)',
      'linear-gradient(135deg, #f5f3ec, #efebdd, #f8f6ef)',
      'linear-gradient(135deg, #f8f6ef, #f2eee2, #f5f3ec)'
    ];

    let currentIndex = 0;
    let interval = null;

    const applyBg = () => {
      const theme = getStoredTheme();
      const gradients = theme === 'light' ? lightGradients : darkGradients;
      document.body.style.background = gradients[currentIndex % gradients.length];
      document.body.style.transition = 'background 4s ease-in-out';
    };

    const startInterval = () => {
      if (interval) clearInterval(interval);
      interval = setInterval(() => {
        currentIndex++;
        applyBg();
      }, 7000);
    };

    const handleThemeChange = () => {
      currentIndex = 0;
      applyBg();
    };

    applyBg();
    startInterval();

    window.addEventListener('theme-change', handleThemeChange);

    return () => {
      clearInterval(interval);
      window.removeEventListener('theme-change', handleThemeChange);
      document.body.style.background = '';
      document.body.style.transition = '';
      if (document.head.contains(style)) document.head.removeChild(style);
    };
  }, []);
};