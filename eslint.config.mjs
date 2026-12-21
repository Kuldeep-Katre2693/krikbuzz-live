import tseslint from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**', '**/generated/**', '**/coverage/**'] },
  ...tseslint.configs.recommended,
];
