/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#eef4ff',
          100: '#d3e3fd',
          500: '#0b57d0',
          600: '#0848b5',
          700: '#041e49',
        },
        md: {
          bg: 'var(--md-bg)',
          surface: 'var(--md-surface)',
          card: 'var(--md-card)',
          container: 'var(--md-container)',
          'container-high': 'var(--md-container-high)',
          rail: 'var(--md-rail)',
          sel: 'var(--md-sel)',
          'on-sel': 'var(--md-on-sel)',
          primary: 'var(--md-primary)',
          'primary-bg': 'var(--md-primary-bg)',
          'on-primary': 'var(--md-on-primary)',
          'on-surface': 'var(--md-text)',
          secondary: 'var(--md-text-2)',
          tertiary: 'var(--md-text-3)',
          outline: 'var(--md-outline)',
          'outline-variant': 'var(--md-outline-variant)',
          'bubble-mine': 'var(--md-bubble-mine)',
          'bubble-mine-text': 'var(--md-bubble-mine-text)',
          'bubble-other': 'var(--md-bubble-other)',
          error: 'var(--md-error)',
          'error-container': 'var(--md-error-container)',
          'on-error-container': 'var(--md-on-error-container)',
        },
      },
      fontFamily: {
        sans: [
          '"Google Sans"',
          '"Product Sans"',
          'Roboto',
          '"Noto Sans SC"',
          '"PingFang SC"',
          '"HarmonyOS Sans SC"',
          '"Microsoft YaHei"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
      animation: {
        fadeIn: 'fadeIn 0.18s ease-out both',
      },
    },
  },
  plugins: [],
};
