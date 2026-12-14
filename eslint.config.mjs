import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier/flat';

export default [...tseslint.configs.recommended, prettier];
