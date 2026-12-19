[**@agent-inside/core**](README.md)

---

# @agent-inside/core/cloudflare

## Interfaces

### JevBinding

Workers AI gateway operations required for Jev decisions.

#### Extends

- `GatewayBinding`

#### Methods

##### gateway()?

```ts
gateway?(id: string): object;
```

Access the named AI gateway.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |

###### Returns

###### getLog()

```ts
getLog(id: string): Promise<{
  cost?: number;
  id: string;
}>;
```

Look up the gateway request to recover its reported cost.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |

###### Returns

`Promise`\<\{
`cost?`: `number`;
`id`: `string`;
\}\>

###### Inherited from

`GatewayBinding.gateway`

##### run()

```ts
run(
   model: "typesafe/jev-1.14.0",
   input: Record<string, unknown>,
   options: object
): Promise<unknown>;
```

Run the selected model through the configured gateway.

###### Parameters

| Parameter                          | Type                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                            | `"typesafe/jev-1.14.0"`                                                                                                                                 |
| `input`                            | `Record`\<`string`, `unknown`\>                                                                                                                         |
| `options`                          | \{ `gateway`: \{ `collectLog`: `boolean`; `id`: `string`; `requestTimeoutMs`: `number`; `skipCache`: `boolean`; \}; `returnRawResponse?`: `boolean`; \} |
| `options.gateway`                  | \{ `collectLog`: `boolean`; `id`: `string`; `requestTimeoutMs`: `number`; `skipCache`: `boolean`; \}                                                    |
| `options.gateway.collectLog`       | `boolean`                                                                                                                                               |
| `options.gateway.id`               | `string`                                                                                                                                                |
| `options.gateway.requestTimeoutMs` | `number`                                                                                                                                                |
| `options.gateway.skipCache`        | `boolean`                                                                                                                                               |
| `options.returnRawResponse?`       | `boolean`                                                                                                                                               |

###### Returns

`Promise`\<`unknown`\>

---

### ResponsesBinding

Workers AI operations required to generate responses.

#### Extends

- `GatewayBinding`

#### Methods

##### gateway()?

```ts
gateway?(id: string): object;
```

Access the named AI gateway.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |

###### Returns

###### getLog()

```ts
getLog(id: string): Promise<{
  cost?: number;
  id: string;
}>;
```

Look up the gateway request to recover its reported cost.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |

###### Returns

`Promise`\<\{
`cost?`: `number`;
`id`: `string`;
\}\>

###### Inherited from

`GatewayBinding.gateway`

##### run()

```ts
run(
   model: `openai/${string}`,
   input: Record<string, unknown>,
   options: object
): Promise<unknown>;
```

Run the selected model through the configured gateway.

###### Parameters

| Parameter                          | Type                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                            | `` `openai/${string}` ``                                                                                                                                |
| `input`                            | `Record`\<`string`, `unknown`\>                                                                                                                         |
| `options`                          | \{ `gateway`: \{ `collectLog`: `boolean`; `id`: `string`; `requestTimeoutMs`: `number`; `skipCache`: `boolean`; \}; `returnRawResponse?`: `boolean`; \} |
| `options.gateway`                  | \{ `collectLog`: `boolean`; `id`: `string`; `requestTimeoutMs`: `number`; `skipCache`: `boolean`; \}                                                    |
| `options.gateway.collectLog`       | `boolean`                                                                                                                                               |
| `options.gateway.id`               | `string`                                                                                                                                                |
| `options.gateway.requestTimeoutMs` | `number`                                                                                                                                                |
| `options.gateway.skipCache`        | `boolean`                                                                                                                                               |
| `options.returnRawResponse?`       | `boolean`                                                                                                                                               |

###### Returns

`Promise`\<`unknown`\>

---

### WorkersProviderOptions

Request overrides and the default generation output limit.

#### Extends

- `Partial`\<`WorkersRequestOptions`\>

#### Properties

##### deadline?

```ts
deadline?: number;
```

###### Inherited from

`Partial.deadline`

##### deadlineMs?

```ts
deadlineMs?: number;
```

Shared duration for one provider connection, separate from the per-call timeout.

##### maxOutputTokens?

```ts
maxOutputTokens?: number;
```

##### settings?

```ts
settings?: (model: string) => object;
```

Resolve the request settings for a model.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `model`   | `string` |

###### Returns

`object`

###### effort

```ts
effort: 'low' | 'medium' | 'high';
```

###### maxOutputTokens

```ts
maxOutputTokens: number;
```

###### Inherited from

`Partial.settings`

##### timeoutMs?

```ts
timeoutMs?: number;
```

###### Inherited from

`Partial.timeoutMs`

## Type Aliases

### WorkersProviderBinding

```ts
type WorkersProviderBinding = JevBinding & ResponsesBinding;
```

Workers AI binding supporting both decisions and generation.

## Functions

### workersJev()

```ts
function workersJev(ai: JevBinding, gatewayId: string): DecisionProvider;
```

Jev decision function backed by the Workers AI gateway.

#### Parameters

| Parameter   | Type                        |
| ----------- | --------------------------- |
| `ai`        | [`JevBinding`](#jevbinding) |
| `gatewayId` | `string`                    |

#### Returns

[`DecisionProvider`](@agent-inside.core.provider.md#decisionprovider)

---

### workersProvider()

```ts
function workersProvider(
  ai: WorkersProviderBinding,
  gatewayId: string,
  options?: WorkersProviderOptions,
): StructuredFactory & object;
```

Structured provider (Jev + Responses transport) backed by Workers bindings.

#### Parameters

| Parameter   | Type                                                |
| ----------- | --------------------------------------------------- |
| `ai`        | [`WorkersProviderBinding`](#workersproviderbinding) |
| `gatewayId` | `string`                                            |
| `options?`  | [`WorkersProviderOptions`](#workersprovideroptions) |

#### Returns

`StructuredFactory` & `object`
