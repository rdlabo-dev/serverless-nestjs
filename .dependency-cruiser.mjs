export default {
  forbidden: [{ name: 'no-circular', severity: 'error', from: {}, to: { circular: true } }],
  options: {
    tsPreCompilationDeps: true,
    includeOnly: '^sdk/typescript/[^/]+/src/',
    exclude: '\\.spec\\.ts$',
  },
};
