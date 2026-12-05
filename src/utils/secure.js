// src/utils/secure.js
// توليد كلمات مرور مؤقتة بمولّد أرقام عشوائية آمن تشفيرياً
// (Math.random غير آمن لأن نتائجه قابلة للتوقع)

export const secureRandomInt = (maxExclusive) => {
  const range = 4294967296; // 2^32
  const limit = range - (range % maxExclusive); // لتفادي الانحياز
  const buf = new Uint32Array(1);
  let v;
  do {
    crypto.getRandomValues(buf);
    v = buf[0];
  } while (v >= limit);
  return v % maxExclusive;
};

// كلمة مرور مؤقتة من 9 أرقام (نفس الشكل السابق)
export const secureTempPassword = () => {
  let out = '';
  for (let i = 0; i < 9; i++) out += String(secureRandomInt(10));
  return out;
};
