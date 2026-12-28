import type { Config } from 'tailwindcss'

/**
 * Light and dark mode: these shades are read from the CSS variables in src/index.css, which
 * has a value for each mode. So a shade names a role, not a fixed colour: gray-900 is
 * the page, gray-800 a panel, gray-700 a border or button, gray-400 quiet text, red-400 an
 * error message. In light mode gray-900 is pale. Shades not listed are the same in both.
 */
const themed = (name: string) => `rgb(var(--${name}) / <alpha-value>)`

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        /** Main text. */
        ink: themed('ink'),
        gray: {
          300: themed('gray-300'), 400: themed('gray-400'), 500: themed('gray-500'),
          600: themed('gray-600'), 700: themed('gray-700'), 800: themed('gray-800'), 900: themed('gray-900'),
        },
        red: { 100: themed('red-100'), 300: themed('red-300'), 400: themed('red-400'), 900: themed('red-900') },
        yellow: { 100: themed('yellow-100'), 300: themed('yellow-300'), 400: themed('yellow-400'), 900: themed('yellow-900') },
        green: { 300: themed('green-300'), 400: themed('green-400') },
        blue: { 200: themed('blue-200'), 300: themed('blue-300'), 400: themed('blue-400') },
        purple: { 400: themed('purple-400') },
      },
    },
  },
  plugins: [],
} satisfies Config
