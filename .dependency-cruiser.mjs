export default {
  forbidden: [{ name: 'no-circular', severity: 'error', from: {}, to: { circular: true } }],
  options: {
    tsPreCompilationDeps: true,
    webpackConfig: { fileName: 'scripts/sdk-aliases.mjs' },
    includeOnly: '^sdk/(?:typescript/[^/]+/src/|wasm/(?!dist/))',
    exclude: '\\.spec\\.ts$',
  },
};
