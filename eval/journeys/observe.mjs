import { aiSdk } from '@agent-inside/core/ai-sdk';
// Observe each model input before dispatch, even on failed calls and retries.
export function observe(connection, check) {
  const inspect = (fn, stage) =>
    function (input, ...args) {
      check(stage ?? (input.questions?.difficulty ? 'classification' : 'review'), input);
      return fn.call(this, input, ...args);
    };
  if (connection.model) {
    const connect = connection.model;
    return {
      model: Object.assign(models => {
        const provider = connect(models);
        return {
          ...provider,
          jev: inspect(provider.jev),
          transport: inspect(provider.transport, 'generation'),
        };
      }, connect),
    };
  }
  const { provider } = connection;
  function wrap(model) {
    return new Proxy(model, {
      get(target, key) {
        if ((key === 'doGenerate' || key === 'doStream') && typeof target[key] === 'function')
          return inspect(target[key].bind(target), 'generation');
        return Reflect.get(target, key);
      },
    });
  }
  return {
    model: aiSdk({
      ...provider,
      jev: inspect(provider.jev),
      ...(provider.model
        ? { model: id => wrap(provider.model(id)) }
        : {
            models: Object.fromEntries(Object.entries(provider.models).map(([key, model]) => [key, wrap(model)])),
          }),
    }),
  };
}
