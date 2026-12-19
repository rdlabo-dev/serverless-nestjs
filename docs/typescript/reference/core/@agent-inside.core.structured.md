[**@agent-inside/core**](README.md)

---

# @agent-inside/core/structured

## Interfaces

### TokenHold

A temporary reservation of token capacity, identified by its settlement ID and expiration time.

#### Properties

##### createdAt?

```ts
createdAt?: number;
```

Holds issued before archival support stay inline for rolling upgrades.

##### expiresAt

```ts
expiresAt: number;
```

##### id

```ts
id: string;
```

##### tokens

```ts
tokens: number;
```

---

### ToolCall

A model's requested operation and arguments, optionally accompanied by a provider-side result or error.

#### Properties

##### args

```ts
args: unknown;
```

##### error?

```ts
error?: string;
```

##### id?

```ts
id?: string;
```

##### invalid?

```ts
invalid?: boolean;
```

Set when the provider rejected the arguments so the local handler never runs.

##### name

```ts
name: string;
```

##### providerExecuted?

```ts
providerExecuted?: boolean;
```

Set when the provider already ran the tool so the local handler never repeats the call.

##### result?

```ts
result?: unknown;
```

## Type Aliases

### Outcomes

```ts
type Outcomes = Record<string, ModelStats>;
```

Model statistics keyed by difficulty and model identifier.

---

### ReplyTool

```ts
type ReplyTool = (typeof ReplyTool)[keyof typeof ReplyTool];
```

Names of the built-in terminal replies: direct answer, question, blocker explanation.

## Variables

### ReplyTool

```ts
const ReplyTool: Readonly<{
  Answer: 'answer_question';
  Ask: 'ask_user';
  Blocker: 'explain_blocker';
}>;
```

Names of the built-in terminal replies: direct answer, question, blocker explanation.

## Functions

### createReservationStore()

```ts
function createReservationStore<Scope>(__namedParameters: Storage<Scope>): object;
```

Expiry releases capacity. A receipt remains chargeable once until reconciled by the host.

#### Type Parameters

| Type Parameter                            |
| ----------------------------------------- |
| <a id="type-parameter-scope"></a> `Scope` |

#### Parameters

| Parameter           | Type                 |
| ------------------- | -------------------- |
| `__namedParameters` | `Storage`\<`Scope`\> |

#### Returns

##### reserve()

```ts
reserve(
   scope: Scope,
   period: string,
   tokens: number,
   limit: number,
   priority?: "foreground" | "background"
): Promise<
  | Unreserved<"limit">
  | Unreserved<"busy">
  | {
  id: string;
  outcomes?: undefined;
  status: "reserved";
}
  | {
  id: string;
  outcomes: Outcomes;
  status: "reserved";
}>;
```

Hold tokens within this scope and period or report why the hold failed.

###### Parameters

| Parameter   | Type                             | Default value  |
| ----------- | -------------------------------- | -------------- |
| `scope`     | `Scope`                          | `undefined`    |
| `period`    | `string`                         | `undefined`    |
| `tokens`    | `number`                         | `undefined`    |
| `limit`     | `number`                         | `undefined`    |
| `priority?` | `"foreground"` \| `"background"` | `'foreground'` |

###### Returns

`Promise`\<
\| `Unreserved`\<`"limit"`\>
\| `Unreserved`\<`"busy"`\>
\| \{
`id`: `string`;
`outcomes?`: `undefined`;
`status`: `"reserved"`;
\}
\| \{
`id`: `string`;
`outcomes`: [`Outcomes`](#outcomes);
`status`: `"reserved"`;
\}\>

##### settle()

```ts
settle(
   scope: Scope,
   period: string,
   id: string,
   actual: number,
   delta?: Outcomes
): Promise<
  | {
  usedTokens: number;
}
| undefined>;
```

Reconcile the hold with actual usage and any new model statistics.

###### Parameters

| Parameter | Type                    |
| --------- | ----------------------- |
| `scope`   | `Scope`                 |
| `period`  | `string`                |
| `id`      | `string`                |
| `actual`  | `number`                |
| `delta?`  | [`Outcomes`](#outcomes) |

###### Returns

`Promise`\<
\| \{
`usedTokens`: `number`;
\}
\| `undefined`\>

---

### mergeOutcomes()

```ts
function mergeOutcomes(current: Outcomes, delta: Outcomes): Outcomes;
```

Add a newly completed turn's statistics to an existing history.

#### Parameters

| Parameter | Type                    |
| --------- | ----------------------- |
| `current` | [`Outcomes`](#outcomes) |
| `delta`   | [`Outcomes`](#outcomes) |

#### Returns

[`Outcomes`](#outcomes)

---

### modelHistory()

```ts
function modelHistory(initial?: Outcomes): object;
```

Track generation costs and review verdicts by model and difficulty.

#### Parameters

| Parameter  | Type                    |
| ---------- | ----------------------- |
| `initial?` | [`Outcomes`](#outcomes) |

#### Returns

##### record()

```ts
record(usage: TurnUsage): void;
```

Add generation costs and reviewer verdicts from a turn.

###### Parameters

| Parameter | Type        |
| --------- | ----------- |
| `usage`   | `TurnUsage` |

###### Returns

`void`

##### snapshot()

```ts
snapshot(): Outcomes;
```

Return an independent copy of the model statistics.

###### Returns

[`Outcomes`](#outcomes)
