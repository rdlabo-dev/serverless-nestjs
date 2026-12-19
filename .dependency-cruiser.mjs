export default {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'adapters-without-agent-root',
      severity: 'error',
      from: { path: '^sdk/typescript/(auth|mcp|otel)/src/' },
      to: { path: '^sdk/typescript/core/src/index[.]ts$' },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    webpackConfig: { fileName: 'scripts/sdk-aliases.mjs' },
    includeOnly: '^sdk/typescript/[^/]+/src/',
    exclude: '\\.spec\\.ts$',
  },
};
