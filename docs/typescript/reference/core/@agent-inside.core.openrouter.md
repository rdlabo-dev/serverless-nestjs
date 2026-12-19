[**@agent-inside/core**](README.md)

---

# @agent-inside/core/openrouter

## Functions

### openRouter()

```ts
function openRouter(apiKey: string, options?: object): PresetProvider;
```

Preset connection for the managed assistant: Jev, three tiers and optional catalog pricing.

#### Parameters

| Parameter          | Type                                      |
| ------------------ | ----------------------------------------- |
| `apiKey`           | `string`                                  |
| `options?`         | \{ `pricing?`: `false` \| `"catalog"`; \} |
| `options.pricing?` | `false` \| `"catalog"`                    |

#### Returns

`PresetProvider`

---

### openRouterJev()

```ts
function openRouterJev(decisions: object, model?: string): DecisionProvider;
```

Use OpenRouter for Jev decisions.

#### Parameters

| Parameter          | Type                                                                                                                                                                                                                                                        | Default value         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `decisions`        | \{ `create`(`input`: \{ `decisionsRequest`: `DecisionInput` & `object`; \}, `options?`: \{ `signal`: `AbortSignal`; \}): `Promise`\<\{ `answers`: `unknown`; `usage`: \{ `cost?`: `number`; `inputTokens`: `number`; `outputTokens`: `number`; \}; \}\>; \} | `undefined`           |
| `decisions.create` | (`input`: `object`, `options?`: `object`) => `Promise`\<\{ `answers`: `unknown`; `usage`: \{ `cost?`: `number`; `inputTokens`: `number`; `outputTokens`: `number`; \}; \}\>                                                                                 | `undefined`           |
| `model?`           | `string`                                                                                                                                                                                                                                                    | `'typesafe/jev-1.14'` |

#### Returns

[`DecisionProvider`](@agent-inside.core.provider.md#decisionprovider)

---

### openRouterProvider()

```ts
function openRouterProvider(model: (id: string) => LanguageModel, decisions: object, jevModel?: string): object;
```

Connect OpenRouter models to the AI SDK adapter.

#### Parameters

| Parameter          | Type                                                                                                                                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`            | (`id`: `string`) => `LanguageModel`                                                                                                                                                                                                                         |
| `decisions`        | \{ `create`(`input`: \{ `decisionsRequest`: `DecisionInput` & `object`; \}, `options?`: \{ `signal`: `AbortSignal`; \}): `Promise`\<\{ `answers`: `unknown`; `usage`: \{ `cost?`: `number`; `inputTokens`: `number`; `outputTokens`: `number`; \}; \}\>; \} |
| `decisions.create` | (`input`: `object`, `options?`: `object`) => `Promise`\<\{ `answers`: `unknown`; `usage`: \{ `cost?`: `number`; `inputTokens`: `number`; `outputTokens`: `number`; \}; \}\>                                                                                 |
| `jevModel?`        | `string`                                                                                                                                                                                                                                                    |

#### Returns

##### jev

```ts
jev: DecisionProvider;
```

Classify requests and review proposals using OpenRouter Decisions.

##### model

```ts
model: (id: string) => LanguageModel;
```

Resolve an OpenRouter model ID to an AI SDK language model.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |

###### Returns

`LanguageModel`

##### models

```ts
models: object;
```

###### models.advanced

```ts
advanced: string = 'openai/gpt-5';
```

###### models.reasoning

```ts
reasoning: string = 'openai/gpt-4o';
```

###### models.routine

```ts
routine: string = 'openai/gpt-4o-mini';
```
