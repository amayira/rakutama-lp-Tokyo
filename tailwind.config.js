/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./*.html",
    "./LP/*.html",
    "./form/*.html",
    "./staff/*.html",
  ],
  theme: {
    extend: {
      colors: {
        primary: '#2398B0',
        'primary-deep': '#1C7A8D',
        secondary: '#F59E0B',
        accent: '#E0F2F7',
        text: '#374151',
      },
      // base は背景色だけに定義する（colors に置くと text-base の文字サイズが文字色にもなる）
      backgroundColor: {
        base: '#F7FBFA',
      },
      fontFamily: {
        sans: ['"Noto Sans JP"', 'sans-serif'],
        display: ['"Zen Kaku Gothic New"', 'sans-serif'],
        number: ['"Inter"', 'sans-serif'],
      },
      boxShadow: {
        'soft': '0 4px 20px -2px rgba(35, 152, 176, 0.15)',
      }
    }
  },
  plugins: [],
}
