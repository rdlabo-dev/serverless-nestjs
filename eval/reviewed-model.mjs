// Reconstruct the historical answer-review arm without changing public defaults.
import { connectModel } from '../sdk/typescript/core/dist/agent/create.js';
import { directAssistant } from '../sdk/typescript/core/dist/agent/direct.js';

export function reviewedModel(model) {
  return {
    ...model,
    [connectModel](settings) {
      const runtime = model[connectModel]?.(settings) ?? directAssistant({ ...settings, provider: model });
      return {
        ...runtime,
        run(question, execution, state) {
          execution.observation.reviewAnswers = true;
          return runtime.run(question, execution, state);
        },
      };
    },
  };
}
