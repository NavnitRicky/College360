/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          DEFAULT: '#0B1F4B',
          50: '#EEF2FB',
          100: '#D9E2F5',
          600: '#16296B',
          700: '#12245C',
          800: '#122B5E',
          900: '#0B1F4B',
        },
        indigo: { DEFAULT: '#1E2A78' },
        royal: { DEFAULT: '#2563EB' },
        violet: { DEFAULT: '#7C3AED' },
        cyan: { DEFAULT: '#06B6D4' },
        ink: '#0F172A',
        muted: '#64748B',
        surface: '#F8FAFC',
        border: '#E2E8F0',
        success: '#16A34A',
        warning: '#D97706',
        danger: '#DC2626',
      },
      fontFamily: {
        sans: [
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Roboto',
          'Helvetica Neue',
          'Arial',
          'sans-serif',
        ],
      },
      boxShadow: {
        soft: '0 1px 3px rgba(11,31,75,0.08), 0 4px 16px rgba(11,31,75,0.06)',
        lift: '0 8px 30px rgba(11,31,75,0.14)',
      },
    },
  },
  plugins: [],
}
