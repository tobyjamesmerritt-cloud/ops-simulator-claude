// ESLint flat config (SIM-15). Run with `npm run lint`; CI runs it on every PR.
import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'

// Hard constraint 1 (CLAUDE.md): src/simulation/ is pure TypeScript.
// No UI, React, DOM or browser-storage dependencies are allowed there.
const ENGINE_FORBIDDEN_IMPORTS = [
  { name: 'react', message: 'src/simulation must not import React (hard constraint 1).' },
  { name: 'react-dom', message: 'src/simulation must not import React DOM (hard constraint 1).' },
  { name: 'zustand', message: 'src/simulation must not import UI state (hard constraint 1).' },
]
const ENGINE_FORBIDDEN_PATTERNS = [
  { group: ['react/*', 'react-dom/*', '@xyflow/*', 'zustand/*'], message: 'src/simulation must not import UI libraries (hard constraint 1).' },
  { group: ['**/canvas/**', '**/nodes/**', '**/inspector/**', '**/store/**', '*.tsx', '**/*.tsx'], message: 'src/simulation must not import UI code (hard constraint 1).' },
]
const ENGINE_FORBIDDEN_GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage', 'indexedDB', 'navigator'].map(
  (name) => ({ name, message: `src/simulation must not use the browser global "${name}" (hard constraint 1).` }),
)

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'documentation/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // The engine runs in a Web Worker or Node: no browser globals at all.
    files: ['src/simulation/**/*.ts'],
    languageOptions: { globals: { ...globals.es2021 } },
    rules: {
      'no-restricted-imports': ['error', { paths: ENGINE_FORBIDDEN_IMPORTS, patterns: ENGINE_FORBIDDEN_PATTERNS }],
      'no-restricted-globals': ['error', ...ENGINE_FORBIDDEN_GLOBALS],
    },
  },
  {
    files: ['tests/**/*.ts', '*.config.{js,ts}', 'eslint.config.js'],
    languageOptions: { globals: { ...globals.node } },
  },
)
