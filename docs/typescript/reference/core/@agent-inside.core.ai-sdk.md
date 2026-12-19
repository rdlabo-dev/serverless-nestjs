[**@agent-inside/core**](README.md)

---

# @agent-inside/core/ai-sdk

## Interfaces

### AiSdkConnection

A configured AI SDK connection for model selection and generation.

#### Extends

- `AdapterModel`

#### Properties

##### \[connectModel\]

```ts
readonly [connectModel]: (settings: AdapterSettings) => unknown;
```

###### Parameters

| Parameter  | Type              |
| ---------- | ----------------- |
| `settings` | `AdapterSettings` |

###### Returns

`unknown`

###### Overrides

`AdapterModel.[connectModel]`

---

### AiSdkModel

A single AI SDK model connected to the agent.

#### Extends

- [`ModelProvider`](#modelprovider)
- `AdapterModel`

#### Properties

##### jev

```ts
jev: DecisionProvider;
```

Classify requests and review proposals using the configured decision model.

###### Inherited from

[`ModelProvider`](#modelprovider).[`jev`](#jev-1)

##### media?

```ts
media?: Readonly<Record<string, MediaRule>>;
```

###### Inherited from

[`ModelProvider`](#modelprovider).[`media`](#media-1)

##### model?

```ts
model?: undefined;
```

###### Inherited from

[`ModelProvider`](#modelprovider).[`model`](#model-1)

##### models

```ts
models: Record<Tier, LanguageModel>;
```

###### Inherited from

[`ModelProvider`](#modelprovider).[`models`](#models-1)

##### reviewMedia?

```ts
reviewMedia?: MediaReviewer;
```

Opt in to review of the original image and audio input.

###### Inherited from

[`ModelProvider`](#modelprovider).[`reviewMedia`](#reviewmedia-1)

##### transport?

```ts
transport?: undefined;
```

###### Inherited from

[`ModelProvider`](#modelprovider).[`transport`](#transport-1)

#### Methods

##### \[connectModel\]()

```ts
[connectModel](settings: AdapterSettings): unknown;
```

###### Parameters

| Parameter  | Type              |
| ---------- | ----------------- |
| `settings` | `AdapterSettings` |

###### Returns

`unknown`

###### Inherited from

`AdapterModel.[connectModel]`

---

### ModelProvider

AI SDK models already instantiated by the application.

#### Extended by

- [`AiSdkModel`](#aisdkmodel)

#### Properties

##### jev

```ts
jev: DecisionProvider;
```

Classify requests and review proposals using the configured decision model.

##### media?

```ts
media?: Readonly<Record<string, MediaRule>>;
```

##### model?

```ts
model?: undefined;
```

##### models

```ts
models: Record<Tier, LanguageModel>;
```

##### reviewMedia?

```ts
reviewMedia?: MediaReviewer;
```

Opt in to review of the original image and audio input.

##### transport?

```ts
transport?: undefined;
```

## Type Aliases

### AgentTools

```ts
type AgentTools = Record<string, ManagedEntry<object>>;
```

Tools accepted by the AI SDK adapter.

---

### GenerationUsage

```ts
type GenerationUsage = ModelUsage & object;
```

Token usage attributed to the model that generated a reply.

#### Type Declaration

##### model

```ts
model: string;
```

## Functions

### aiSdk()

#### Call Signature

```ts
function aiSdk(model: LanguageModel): AiSdkModel;
```

Connect a single model, a tier map with its classifier, or a provider resolving model ids.

##### Parameters

| Parameter | Type            |
| --------- | --------------- |
| `model`   | `LanguageModel` |

##### Returns

[`AiSdkModel`](#aisdkmodel)

#### Call Signature

```ts
function aiSdk(provider: ModelProvider): AiSdkConnection;
```

Connect a single model, a tier map with its classifier, or a provider resolving model ids.

##### Parameters

| Parameter  | Type                              |
| ---------- | --------------------------------- |
| `provider` | [`ModelProvider`](#modelprovider) |

##### Returns

[`AiSdkConnection`](#aisdkconnection)

#### Call Signature

```ts
function aiSdk(provider: PresetProvider, models?: Partial<Record<Tier, string>>): AiSdkConnection;
```

Connect a single model, a tier map with its classifier, or a provider resolving model ids.

##### Parameters

| Parameter  | Type                                      |
| ---------- | ----------------------------------------- |
| `provider` | `PresetProvider`                          |
| `models?`  | `Partial`\<`Record`\<`Tier`, `string`\>\> |

##### Returns

[`AiSdkConnection`](#aisdkconnection)

#### Call Signature

```ts
function aiSdk(provider: AssistantProvider, models: Tiers): AiSdkConnection;
```

Connect a single model, a tier map with its classifier, or a provider resolving model ids.

##### Parameters

| Parameter  | Type                |
| ---------- | ------------------- |
| `provider` | `AssistantProvider` |
| `models`   | `Tiers`             |

##### Returns

[`AiSdkConnection`](#aisdkconnection)

---

### aiSdkDecisions()

```ts
function aiSdkDecisions(model: LanguageModel): DecisionProvider;
```

Use an existing structured-output model for routing and review without a separate Decisions API.

#### Parameters

| Parameter | Type            |
| --------- | --------------- |
| `model`   | `LanguageModel` |

#### Returns

[`DecisionProvider`](@agent-inside.core.provider.md#decisionprovider)

---

### aiSdkUsage()

```ts
function aiSdkUsage(
  model: LanguageModel,
  result: Pick<GenerateTextResult<ToolSet, Output<any, any, any>>, 'providerMetadata' | 'totalUsage'> & object,
): GenerationUsage;
```

Normalize AI SDK usage fields into a metered `Sample` shape.

#### Parameters

| Parameter | Type                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `model`   | `LanguageModel`                                                                                                                 |
| `result`  | `Pick`\<`GenerateTextResult`\<`ToolSet`, `Output`\<`any`, `any`, `any`\>\>, `"providerMetadata"` \| `"totalUsage"`\> & `object` |

#### Returns

[`GenerationUsage`](#generationusage)
