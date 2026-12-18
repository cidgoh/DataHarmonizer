module.exports = {
  ignorePatterns: [
    '.eslintrc.js',
    '**/vite.config.js',
    '**/dist/**/*.js',
    '.venv',
  ],
  env: {
    browser: true,
    es2021: true,
  },
  extends: ['eslint:recommended', 'prettier'],
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
  rules: {
    'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
  },
  // Vitest globals (tests/*); jsx in lib/grid and tests/grid.
  globals: { vi: 'readonly', describe: 'readonly', test: 'readonly', it: 'readonly', expect: 'readonly', beforeEach: 'readonly', afterEach: 'readonly', beforeAll: 'readonly', afterAll: 'readonly' },
};
