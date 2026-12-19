// Display a completed run. Filtering, regrading or opening the UI never calls a model.
import { readFileSync } from 'node:fs';

if (!process.env.HARNESS_REPORT) throw Error('Set HARNESS_REPORT to the JSON output of --compare-harness');
const report = JSON.parse(readFileSync(process.env.HARNESS_REPORT, 'utf8'));
if (!report.impact) throw Error('Expected the JSON output of --compare-harness');

export default {
  description: report.suite + ' • ' + report.source + ' • ' + report.ids.reasoning,
  prompts: ['{{task}}'],
  providers: report.summary.map(({ mode }) => ({
    id: () => mode,
    async callApi(task) {
      const row = report.rows.find(r => r.mode === mode && r.id === task);
      if (!row) throw Error('Missing ' + mode + ' for ' + task);
      return {
        output: row.reply ?? row.error ?? '(empty)',
        metadata: row,
        ...(row.cost != null && { cost: row.cost }),
        ...(row.tokens != null && { tokenUsage: { total: row.tokens, prompt: row.inputTokens ?? undefined } }),
      };
    },
  })),
  tests: report.rows.filter(r => r.mode === 'sdk').map(r => ({ vars: { task: r.id, question: r.question } })),
  defaultTest: { assert: [{ type: 'javascript', value: 'context.providerResponse.metadata.success' }] },
};
