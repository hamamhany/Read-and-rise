// tailwind.config.cjs
/** @type {import('tailwindcss').Config} */
const royal = {
  50: '#eef3fc', 100: '#dbe5f8', 200: '#bccdf1', 300: '#93addf', 400: '#6585cf',
  500: '#3f63b8', 600: '#2a4a96', 700: '#1f3a7a', 800: '#172d60', 900: '#112248', 950: '#0b1632'
};
const gold = {
  50: '#fdf8e8', 100: '#faefc6', 200: '#f6dd92', 300: '#f0c65c', 400: '#e8b543',
  500: '#d09a22', 600: '#a97812', 700: '#835c0e', 800: '#66470f', 900: '#4f3810', 950: '#2d1f08'
};
const ink = {
  50: '#f6f7fb', 100: '#eceff6', 200: '#d9deea', 300: '#b9c2d6', 400: '#8e9ab3',
  500: '#67748f', 600: '#4a5670', 700: '#343f58', 800: '#1f2a44', 900: '#111b33', 950: '#0a1224'
};

module.exports = {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      // ألوان الهوية الجديدة: تستبدل البنفسجي والوردي والرمادي القديم في كل أنحاء النظام تلقائياً
      colors: {
        gray: ink, slate: ink, zinc: ink, neutral: ink, stone: ink,
        blue: royal, purple: royal, violet: royal, indigo: royal,
        fuchsia: gold, pink: gold,
        royal, gold, ink
      },
    },
  },
  plugins: [],
}
