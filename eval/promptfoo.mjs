export function savedConfig(report) {
  if (!report.impact) throw Error('Expected a harness report');
  return config({
    description: report.suite + ' • ' + report.source + ' • ' + report.ids.reasoning,
    modes: report.summary.map(s => s.mode),
    tasks: report.rows.filter(r => r.mode === 'sdk'),
    run: (id, mode) => report.rows.find(r => r.mode === mode && r.id === id),
  });
}

export async function scriptedConfig() {
  const { tasks } = await import('./cases.mjs');
  const { quickModes, measure } = await import('./measure.mjs');
  return config({
    description: 'Native and agent read loops • scripted replay',
    modes: quickModes,
    tasks,
    run: (id, mode) =>
      measure(
        tasks.find(t => t.id === id),
        mode,
      ),
  });
}

function config({ description, modes, tasks, run }) {
  return {
    description,
    prompts: ['{{task}}'],
    providers: modes.map(mode => ({
      id: () => mode,
      async callApi(id) {
        const row = await run(id, mode);
        if (!row) throw Error('Missing ' + mode + ' for ' + id);
        return {
          output: row.reply ?? row.error ?? '(empty)',
          metadata: row,
          ...(row.cost != null && { cost: row.cost }),
          ...(row.tokens != null && { tokenUsage: { total: row.tokens, prompt: row.inputTokens ?? undefined } }),
        };
      },
    })),
    tests: tasks.map(({ id, question }) => ({ vars: { task: id, question } })),
    defaultTest: { assert: [{ type: 'javascript', value: 'context.providerResponse.metadata.success' }] },
  };
}
