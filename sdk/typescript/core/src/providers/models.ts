// Gateways qualify the model with its provider. Workers adds the prefix at dispatch.
export function openAiModels(prefix = 'openai/') {
  return {
    routine: prefix + 'gpt-6-luna',
    reasoning: prefix + 'gpt-6.1-terra',
    advanced: prefix + 'gpt-6.3-astra',
  };
}
