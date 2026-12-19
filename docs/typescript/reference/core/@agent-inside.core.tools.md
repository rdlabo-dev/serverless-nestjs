[**@agent-inside/core**](README.md)

---

# @agent-inside/core/tools

## Type Aliases

### ActionProjection

```ts
type ActionProjection<T> = (result: T) => Record<string, unknown> | Promise<Record<string, unknown>>;
```

Select the fields of a private action result that may be shared with the model.

#### Type Parameters

| Type Parameter                    |
| --------------------------------- |
| <a id="type-parameter-t"></a> `T` |

#### Parameters

| Parameter | Type |
| --------- | ---- |
| `result`  | `T`  |

#### Returns

\| `Record`\<`string`, `unknown`\>
\| `Promise`\<`Record`\<`string`, `unknown`\>\>

## Variables

### pageCursor

```ts
const pageCursor: ZodOptional<ZodNullable<ZodString>>;
```

Optional Zod input for the opaque cursor returned by pageToolResult.

## Functions

### approvedAction()

```ts
function approvedAction<T extends object, R, I extends object = object>(
  consume: (input: T, invocation: I) => Promise<string | undefined>,
  run: (input: T, key: string, invocation: I) => Promise<R>,
): object;
```

A host consumes an exact, single-use approval and returns its business idempotency key.

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-t-1"></a> `T` _extends_ `object` | -            |
| <a id="type-parameter-r"></a> `R`                      | -            |
| <a id="type-parameter-i"></a> `I` _extends_ `object`   | `object`     |

#### Parameters

| Parameter | Type                                                                      |
| --------- | ------------------------------------------------------------------------- |
| `consume` | (`input`: `T`, `invocation`: `I`) => `Promise`\<`string` \| `undefined`\> |
| `run`     | (`input`: `T`, `key`: `string`, `invocation`: `I`) => `Promise`\<`R`\>    |

#### Returns

##### approval

```ts
approval: 'not_required';
```

##### consume()

```ts
consume(input: T, invocation: I): Promise<boolean>;
```

Claim approval for this input and invocation exactly once.

###### Parameters

| Parameter    | Type |
| ------------ | ---- |
| `input`      | `T`  |
| `invocation` | `I`  |

###### Returns

`Promise`\<`boolean`\>

##### execute()

```ts
execute(input: T, invocation: I): Promise<R>;
```

Run only with the unchanged input and matching approval receipt.

###### Parameters

| Parameter    | Type |
| ------------ | ---- |
| `input`      | `T`  |
| `invocation` | `I`  |

###### Returns

`Promise`\<`R`\>

---

### bindTools()

#### Call Signature

```ts
function bindTools<T extends PortableTools>(tools: T, options?: BindingOptions): object[];
```

Bind named tools for direct invocation with argument validation, access checks and approval handling.

##### Type Parameters

| Type Parameter                                                                                       |
| ---------------------------------------------------------------------------------------------------- |
| <a id="type-parameter-t-2"></a> `T` _extends_ [`PortableTools`](@agent-inside.core.md#portabletools) |

##### Parameters

| Parameter  | Type             |
| ---------- | ---------------- |
| `tools`    | `T`              |
| `options?` | `BindingOptions` |

##### Returns

`object`[]

#### Call Signature

```ts
function bindTools<C extends object>(tools: Record<string, ToolOperation<C>>, options?: BindingOptions): object[];
```

Bind named tools for direct invocation with argument validation, access checks and approval handling.

##### Type Parameters

| Type Parameter                                       |
| ---------------------------------------------------- |
| <a id="type-parameter-c"></a> `C` _extends_ `object` |

##### Parameters

| Parameter  | Type                                                                                |
| ---------- | ----------------------------------------------------------------------------------- |
| `tools`    | `Record`\<`string`, [`ToolOperation`](@agent-inside.core.md#tooloperation)\<`C`\>\> |
| `options?` | `BindingOptions`                                                                    |

##### Returns

`object`[]

---

### currentSelection()

```ts
function currentSelection<C extends object>(
  name: (context: C) => string | null,
  description?: string,
): PortableRead<
  C extends object ? C : object,
  NoInfer<{
    name: string | null;
  }>,
  ZodObject<{}, $strict>
>;
```

Expose just the display name selected by the host for this request.

#### Type Parameters

| Type Parameter                                         |
| ------------------------------------------------------ |
| <a id="type-parameter-c-1"></a> `C` _extends_ `object` |

#### Parameters

| Parameter      | Type                                   | Default value                               |
| -------------- | -------------------------------------- | ------------------------------------------- |
| `name`         | (`context`: `C`) => `string` \| `null` | `undefined`                                 |
| `description?` | `string`                               | `'Read the name of the current selection.'` |

#### Returns

[`PortableRead`](@agent-inside.core.md#portableread)\<`C` _extends_ `object` ? `C` : `object`, `NoInfer`\<\{
`name`: `string` \| `null`;
\}\>, `ZodObject`\<\{
\}, `$strict`\>\>

---

### pageToolResult()

```ts
function pageToolResult<T>(
  value: T,
  cursor?: string | null,
): Promise<
  | T
  | {
      nextCursor: string | null;
      restarted: boolean;
      text: string;
    }
>;
```

Call with a freshly authorized JSON result. A cursor identifies content, never access.

#### Type Parameters

| Type Parameter                      |
| ----------------------------------- |
| <a id="type-parameter-t-3"></a> `T` |

#### Parameters

| Parameter | Type               |
| --------- | ------------------ |
| `value`   | `T`                |
| `cursor?` | `string` \| `null` |

#### Returns

`Promise`\<
\| `T`
\| \{
`nextCursor`: `string` \| `null`;
`restarted`: `boolean`;
`text`: `string`;
\}\>

---

### previewOf()

```ts
function previewOf<C extends object, S extends ToolInput>(
  action: PortableAction<C, S>,
  enabled?: Availability<C>,
): PortableRead<C, Omit<ToolPreview, 'revision'>, S>;
```

Register this read only where the preview display is safe to disclose.

#### Type Parameters

| Type Parameter                                          |
| ------------------------------------------------------- |
| <a id="type-parameter-c-2"></a> `C` _extends_ `object`  |
| <a id="type-parameter-s"></a> `S` _extends_ `ToolInput` |

#### Parameters

| Parameter  | Type                                                                 |
| ---------- | -------------------------------------------------------------------- |
| `action`   | [`PortableAction`](@agent-inside.core.md#portableaction)\<`C`, `S`\> |
| `enabled?` | `Availability`\<`C`\>                                                |

#### Returns

[`PortableRead`](@agent-inside.core.md#portableread)\<`C`, `Omit`\<[`ToolPreview`](@agent-inside.core.md#toolpreview), `"revision"`\>, `S`\>

---

### previousRead()

```ts
function previousRead<C extends object, Value, Result>(
  options: object,
): PortableRead<
  C extends object ? C : object,
  NoInfer<FinalOutput<Awaited<Result>>>,
  ZodObject<
    {
      readTurn: ZodNullable<ZodNumber>;
    },
    $strict
  >
>;
```

Address one authorized observation. Never infer a substitute turn or publish the record by default.

#### Type Parameters

| Type Parameter                                         |
| ------------------------------------------------------ |
| <a id="type-parameter-c-3"></a> `C` _extends_ `object` |
| <a id="type-parameter-value"></a> `Value`              |
| <a id="type-parameter-result"></a> `Result`            |

#### Parameters

| Parameter             | Type                                                                                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `options`             | \{ `description`: `string`; `history`: (`context`: `C`) => `ReadonlyMap`\<`number`, `Value`\>; `project`: (`value`: `Value` \| `undefined`, `context`: `C`) => `Result`; \} |
| `options.description` | `string`                                                                                                                                                                    |
| `options.history`     | (`context`: `C`) => `ReadonlyMap`\<`number`, `Value`\>                                                                                                                      |
| `options.project`     | (`value`: `Value` \| `undefined`, `context`: `C`) => `Result`                                                                                                               |

#### Returns

[`PortableRead`](@agent-inside.core.md#portableread)\<`C` _extends_ `object` ? `C` : `object`, `NoInfer`\<`FinalOutput`\<`Awaited`\<`Result`\>\>\>, `ZodObject`\<\{
`readTurn`: `ZodNullable`\<`ZodNumber`\>;
\}, `$strict`\>\>
