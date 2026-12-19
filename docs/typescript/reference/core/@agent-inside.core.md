[**@agent-inside/core**](README.md)

---

# @agent-inside/core

## Enumerations

### ToolKind

Identifies a read, an action that can change application state, or a proposal for the host to handle.

#### Enumeration Members

##### Action

```ts
Action: 'action';
```

##### Proposal

```ts
Proposal: 'proposal';
```

##### Read

```ts
Read: 'read';
```

## Interfaces

### ActionContext

Tool context with the business idempotency key and expected revision when available.

#### Extends

- [`ToolContext`](#toolcontext)\<`C`\>

#### Type Parameters

| Type Parameter                    |
| --------------------------------- |
| <a id="type-parameter-c"></a> `C` |

#### Properties

##### abortSignal?

```ts
readonly abortSignal?: AbortSignal;
```

###### Inherited from

[`ToolContext`](#toolcontext).[`abortSignal`](#abortsignal-1)

##### context

```ts
readonly context: C;
```

Private server services. Never included in a model prompt.

###### Inherited from

[`ToolContext`](#toolcontext).[`context`](#context-1)

##### expectedVersion?

```ts
readonly expectedVersion?: string;
```

##### idempotencyKey?

```ts
readonly idempotencyKey?: string;
```

On confirmed writes, pass this key to the business API for idempotency.

##### progress?

```ts
readonly progress?: (stage: string, detail?: string) => Promise<void>;
```

Optional screen progress channel. Use only display-safe stage and detail values.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `stage`   | `string` |
| `detail?` | `string` |

###### Returns

`Promise`\<`void`\>

###### Inherited from

[`ToolContext`](#toolcontext).[`progress`](#progress-1)

##### toolCallId

```ts
readonly toolCallId: string;
```

Provider call ID, or a fresh ID for a local invocation.

###### Inherited from

[`ToolContext`](#toolcontext).[`toolCallId`](#toolcallid-1)

---

### Agent

Run individual turns, handle HTTP requests or continue a conversation through a thread.

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-1"></a> `C` _extends_ `object` | `object`     |

#### Properties

##### resumeThread

```ts
resumeThread: <T>(threadId: string, options?: T & ExactKeys<T, ThreadOptions>) => Thread<C>;
```

Open an existing conversation by ID under the same owner scope used to start it.

###### Type Parameters

| Type Parameter                | Default type    |
| ----------------------------- | --------------- |
| `T` _extends_ `ThreadOptions` | `ThreadOptions` |

###### Parameters

| Parameter  | Type                                      | Description                                                                  |
| ---------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| `threadId` | `string`                                  | ID returned when the thread was created.                                     |
| `options?` | `T` & `ExactKeys`\<`T`, `ThreadOptions`\> | Conversation settings, including the trusted owner scope for stored threads. |

###### Returns

[`Thread`](#thread)\<`C`\>

###### Since

0.1.0

##### run

```ts
run: (<S, T>(
  message: AgentInput | Request,
  options: T &
    ExactKeys<
      T,
      Omit<
        NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & object,
        'output'
      > &
        object
    > &
    (T extends object ? object : unknown) &
    object,
) => Promise<Identified<InferOutput<S>, string>>) &
  (<T>(
    message: AgentInput | Request,
    ...args: Args<
      C,
      RunSettings<
        T,
        NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & object
      >
    >
  ) => Promise<Identified<never, string>>);
```

Run a turn with an output schema. Read output only when finishReason is completed.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**options**

Context and turn settings, including the schema for the final answer.

###### Since

0.1.0

##### runStreamed

```ts
runStreamed: (<S, T>(
  message: AgentInput | Request,
  options: T &
    ExactKeys<
      T,
      Omit<
        NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & object,
        'output'
      > &
        object
    > &
    (T extends object ? object : unknown) &
    object,
) => StreamedRun<InferOutput<S>, string>) &
  (<T>(
    message: AgentInput | Request,
    ...args: Args<
      C,
      RunSettings<
        T,
        NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & object
      >
    >
  ) => StreamedRun<never, string>);
```

Start a turn and follow progress while waiting for the validated output or a stop reason.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**options**

Context and turn settings, including the schema for the final answer.

###### Since

0.1.0

##### startThread

```ts
startThread: <T>(options?: T & ExactKeys<T, ThreadOptions>) => Thread<C>;
```

Create a handle for a new conversation and reuse it for subsequent turns.

###### Type Parameters

| Type Parameter                | Default type    |
| ----------------------------- | --------------- |
| `T` _extends_ `ThreadOptions` | `ThreadOptions` |

###### Parameters

| Parameter  | Type                                      | Description                                                                  |
| ---------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| `options?` | `T` & `ExactKeys`\<`T`, `ThreadOptions`\> | Conversation settings, including the trusted owner scope for stored threads. |

###### Returns

[`Thread`](#thread)\<`C`\>

###### Since

0.1.0

#### Methods

##### handle()

```ts
handle<T extends NoInvocationLimits & object & object & ({ context?: Context<C> | undefined; } | { context: Context<C>; }) & OwnerOptions & { output?: undefined; threadId?: string | null | undefined; } = RunOptions<C>>(request: Request, ...args: Args<C, RunSettings<T, RunOptions<C>>>): Promise<Response>;
```

Handle a POST request and return JSON or a stream of server-sent events based on the Accept header.

###### Type Parameters

| Type Parameter                                                                                                                                                                                                                                           | Default type                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| <a id="type-parameter-t"></a> `T` _extends_ `NoInvocationLimits` & `object` & `object` & (\{ context?: Context\<C\> \| undefined; \} \| \{ context: Context\<C\>; \}) & OwnerOptions & \{ output?: undefined; threadId?: string \| null \| undefined; \} | [`RunOptions`](#runoptions)\<`C`\> |

###### Parameters

| Parameter | Type                                                                    | Description                                                                |
| --------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `request` | `Request`                                                               | A POST with a JSON message. Request text/event-stream for progress events. |
| ...`args` | `Args`\<`C`, `RunSettings`\<`T`, [`RunOptions`](#runoptions)\<`C`\>\>\> | Turn options. Supply context when required by your tools.                  |

###### Returns

`Promise`\<`Response`\>

###### Since

0.3.0

---

### AgentOf

Agent with the context requirements and thread capabilities inferred from its tool definitions.

#### Type Parameters

| Type Parameter                    |
| --------------------------------- |
| <a id="type-parameter-o"></a> `O` |

#### Properties

##### resumeThread

```ts
resumeThread: <T>(threadId: string, options?: T & ExactKeys<T, ThreadOptions>) => Thread<Services<Entries<O>>>;
```

Open an existing conversation by ID under the same owner scope used to start it.

###### Type Parameters

| Type Parameter                | Default type    |
| ----------------------------- | --------------- |
| `T` _extends_ `ThreadOptions` | `ThreadOptions` |

###### Parameters

| Parameter  | Type                                      | Description                                                                  |
| ---------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| `threadId` | `string`                                  | ID returned when the thread was created.                                     |
| `options?` | `T` & `ExactKeys`\<`T`, `ThreadOptions`\> | Conversation settings, including the trusted owner scope for stored threads. |

###### Returns

[`Thread`](#thread)\<`Services`\<`Entries`\<`O`\>\>\>

###### Since

0.1.0

##### run

```ts
run: (<S, T>(
  message: AgentInput | Request,
  options: T &
    ExactKeys<
      T,
      Omit<
        NoInvocationLimits &
          object &
          object &
          (object extends Services<Entries<O>> ? object : object) &
          OwnerOptions &
          object &
          object,
        'output'
      > &
        object
    > &
    (T extends object ? object : unknown) &
    object,
) => Promise<Identified<InferOutput<S>, string>>) &
  (<T>(
    message: AgentInput | Request,
    ...args: Args<
      Services<Entries<O>>,
      RunSettings<
        T,
        NoInvocationLimits &
          object &
          object &
          (object extends Services<Entries<O>> ? object : object) &
          OwnerOptions &
          object &
          object
      >
    >
  ) => Promise<Identified<never, string>>);
```

Run a turn with an output schema. Read output only when finishReason is completed.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**options**

Context and turn settings, including the schema for the final answer.

###### Since

0.1.0

##### runStreamed

```ts
runStreamed: (<S, T>(
  message: AgentInput | Request,
  options: T &
    ExactKeys<
      T,
      Omit<
        NoInvocationLimits &
          object &
          object &
          (object extends Services<Entries<O>> ? object : object) &
          OwnerOptions &
          object &
          object,
        'output'
      > &
        object
    > &
    (T extends object ? object : unknown) &
    object,
) => StreamedRun<InferOutput<S>, string>) &
  (<T>(
    message: AgentInput | Request,
    ...args: Args<
      Services<Entries<O>>,
      RunSettings<
        T,
        NoInvocationLimits &
          object &
          object &
          (object extends Services<Entries<O>> ? object : object) &
          OwnerOptions &
          object &
          object
      >
    >
  ) => StreamedRun<never, string>);
```

Start a turn and follow progress while waiting for the validated output or a stop reason.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**options**

Context and turn settings, including the schema for the final answer.

###### Since

0.1.0

##### startThread

```ts
startThread: <T>(options?: T & ExactKeys<T, ThreadOptions>) => Thread<Services<Entries<O>>>;
```

Create a handle for a new conversation and reuse it for subsequent turns.

###### Type Parameters

| Type Parameter                | Default type    |
| ----------------------------- | --------------- |
| `T` _extends_ `ThreadOptions` | `ThreadOptions` |

###### Parameters

| Parameter  | Type                                      | Description                                                                  |
| ---------- | ----------------------------------------- | ---------------------------------------------------------------------------- |
| `options?` | `T` & `ExactKeys`\<`T`, `ThreadOptions`\> | Conversation settings, including the trusted owner scope for stored threads. |

###### Returns

[`Thread`](#thread)\<`Services`\<`Entries`\<`O`\>\>\>

###### Since

0.1.0

#### Methods

##### handle()

```ts
handle<T extends NoInvocationLimits & object & object & ({ context?: Context<Services<Entries<O>>> | undefined; } | { context: Context<Services<Entries<O>>>; }) & OwnerOptions & { ...; } = RunOptions<Services<Entries<O>>>>(request: Request, ...args: Args<Services<Entries<O>>, RunSettings<T, RunOptions<Services<Entries<O>>>>>): Promise<Response>;
```

Handle a POST request and return JSON or a stream of server-sent events based on the Accept header.

###### Type Parameters

| Type Parameter                                                                                                                                                                                                                                    | Default type                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| <a id="type-parameter-t-1"></a> `T` _extends_ `NoInvocationLimits` & `object` & `object` & (\{ context?: Context\<Services\<Entries\<O\>\>\> \| undefined; \} \| \{ context: Context\<Services\<Entries\<O\>\>\>; \}) & OwnerOptions & \{ ...; \} | [`RunOptions`](#runoptions)\<`Services`\<`Entries`\<`O`\>\>\> |

###### Parameters

| Parameter | Type                                                                                                                          | Description                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `request` | `Request`                                                                                                                     | A POST with a JSON message. Request text/event-stream for progress events. |
| ...`args` | `Args`\<`Services`\<`Entries`\<`O`\>\>, `RunSettings`\<`T`, [`RunOptions`](#runoptions)\<`Services`\<`Entries`\<`O`\>\>\>\>\> | Turn options. Supply context when required by your tools.                  |

###### Returns

`Promise`\<`Response`\>

###### Since

0.3.0

##### threads()

###### Call Signature

```ts
threads(storage: AgentStorage): ScopedAgent<Services<Entries<O>>, undefined>;
```

Attach a conversation store and require an owner scope for each thread.

###### Parameters

| Parameter | Type                            | Description                                        |
| --------- | ------------------------------- | -------------------------------------------------- |
| `storage` | [`AgentStorage`](#agentstorage) | A thread store or a store with attachment storage. |

###### Returns

[`ScopedAgent`](#scopedagent)\<`Services`\<`Entries`\<`O`\>\>, `undefined`\>

###### Since

0.3.0

###### Call Signature

```ts
threads<E extends ExecutionConfig>(storage: LockedStorage, execution: E & ExactKeys<E, ExecutionConfig> & (keyof Entries<O> extends never ? never : unknown) & (E extends object ? Entries<O> extends Record<string, ToolOperation<never>> ? unknown : never : unknown) & (HasAction<Entries<O>> extends false ? object : unknown)): ScopedAgent<Services<Entries<O>>, Capabilities<O, E>>;
```

Use a store with exclusive locking to support action approvals or checkpoint recovery.

###### Type Parameters

| Type Parameter                                                                    |
| --------------------------------------------------------------------------------- |
| <a id="type-parameter-e"></a> `E` _extends_ [`ExecutionConfig`](#executionconfig) |

###### Parameters

| Parameter   | Type                                                                                                                                                                                                                                                                                                                                                                         | Description                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `storage`   | `LockedStorage`                                                                                                                                                                                                                                                                                                                                                              | A store that locks the conversation during each turn.             |
| `execution` | `E` & `ExactKeys`\<`E`, [`ExecutionConfig`](#executionconfig)\> & (keyof `Entries`\<`O`\> _extends_ `never` ? `never` : `unknown`) & (`E` _extends_ `object` ? `Entries`\<`O`\> _extends_ `Record`\<`string`, [`ToolOperation`](#tooloperation)\<`never`\>\> ? `unknown` : `never` : `unknown`) & (`HasAction`\<`Entries`\<`O`\>\> _extends_ `false` ? `object` : `unknown`) | Versioning, approval and checkpoint settings for durable actions. |

###### Returns

[`ScopedAgent`](#scopedagent)\<`Services`\<`Entries`\<`O`\>\>, `Capabilities`\<`O`, `E`\>\>

###### Since

0.3.0

---

### BudgetPolicyStore

Serialize transactions per account and commit the returned snapshot atomically.

#### Methods

##### update()

```ts
update<T>(scope: string, change: (snapshot?: string) => object): Promise<T>;
```

Atomically update the budget snapshot for this scope.

###### Type Parameters

| Type Parameter                      |
| ----------------------------------- |
| <a id="type-parameter-t-2"></a> `T` |

###### Parameters

| Parameter | Type                                |
| --------- | ----------------------------------- |
| `scope`   | `string`                            |
| `change`  | (`snapshot?`: `string`) => `object` |

###### Returns

`Promise`\<`T`\>

---

### BudgetStore

Apply each update atomically to one account and commit the callback's changes before returning.

#### Methods

##### update()

```ts
update<T>(key: string, change: (account: MonthlyAccount) => T): Promise<T>;
```

Apply a change atomically to the monthly account and return its result.

###### Type Parameters

| Type Parameter                      |
| ----------------------------------- |
| <a id="type-parameter-t-3"></a> `T` |

###### Parameters

| Parameter | Type                                 |
| --------- | ------------------------------------ |
| `key`     | `string`                             |
| `change`  | (`account`: `MonthlyAccount`) => `T` |

###### Returns

`Promise`\<`T`\>

---

### Interrupt

Display this preview to the user and return its interruptId with their decision before it expires.

#### Properties

##### changes?

```ts
readonly changes?: Readonly<Record<string, Change>>;
```

##### expiresAt

```ts
readonly expiresAt: number;
```

##### interruptId

```ts
readonly interruptId: string;
```

##### summary

```ts
readonly summary: string;
```

##### title?

```ts
readonly title?: string;
```

##### warnings?

```ts
readonly warnings?: readonly string[];
```

---

### PortableRead

A read registered with tool() that retains its input schema, result type and required context.

#### Extends

- [`ToolOperation`](#tooloperation)\<`C`\>

#### Type Parameters

| Type Parameter                                          | Default type |
| ------------------------------------------------------- | ------------ |
| <a id="type-parameter-c-2"></a> `C` _extends_ `object`  | -            |
| <a id="type-parameter-value"></a> `Value`               | -            |
| <a id="type-parameter-s"></a> `S` _extends_ `ToolInput` | `ToolInput`  |

#### Properties

##### \[publicOutput\]?

```ts
readonly [publicOutput]?: () => Record<string, unknown> | undefined;
```

###### Returns

`Record`\<`string`, `unknown`\> \| `undefined`

###### Inherited from

[`ToolOperation`](#tooloperation).[`[publicOutput]`](#publicoutput-1)

##### \[readDefinition\]

```ts
readonly [readDefinition]: true;
```

##### \[readInput\]?

```ts
readonly [readInput]?: object;
```

###### schema

```ts
schema: S;
```

###### value

```ts
value: Value;
```

##### \[requiresContext\]?

```ts
readonly [requiresContext]?: (context: C) => void;
```

###### Parameters

| Parameter | Type |
| --------- | ---- |
| `context` | `C`  |

###### Returns

`void`

###### Inherited from

[`ToolOperation`](#tooloperation).[`[requiresContext]`](#requirescontext-1)

##### title?

```ts
readonly title?: string;
```

###### Inherited from

[`ToolOperation`](#tooloperation).[`title`](#title-2)

#### Methods

##### \[bind\]()

```ts
[bind](name: string, io: SchemaView):
  | {
  approval?: undefined;
  description: string;
  execute: (call: ToolCall, ctx: unknown) => Promise<
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "proposed";
   }
    | undefined>;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Proposal;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
}
  | {
  approval?: undefined;
  description: string;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Action;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
  execute(call: ToolCall, ctx: unknown): Promise<
     | {
     result: unknown;
     status: "completed";
   }
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "confirmation_required";
   }
    | undefined>;
}
  | ReadTool & object;
```

###### Parameters

| Parameter | Type         |
| --------- | ------------ |
| `name`    | `string`     |
| `io`      | `SchemaView` |

###### Returns

###### Type Literal

```ts
{
  approval?: undefined;
  description: string;
  execute: (call: ToolCall, ctx: unknown) => Promise<
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "proposed";
   }
    | undefined>;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Proposal;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
}
```

###### approval?

```ts
approval?: undefined;
```

###### description

```ts
description: string;
```

###### execute

```ts
execute: (call: ToolCall, ctx: unknown) =>
  Promise<
    | {
        proposal: {
          args: object & object;
          name: string;
        };
        status: 'proposed';
      }
    | undefined
  >;
```

###### Parameters

| Parameter | Type                                                    |
| --------- | ------------------------------------------------------- |
| `call`    | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `ctx`     | `unknown`                                               |

###### Returns

`Promise`\<
\| \{
`proposal`: \{
`args`: `object` & `object`;
`name`: `string`;
\};
`status`: `"proposed"`;
\}
\| `undefined`\>

###### kind?

```ts
kind?: undefined;
```

###### name

```ts
name: string;
```

###### needsApproval?

```ts
needsApproval?: undefined;
```

###### operationKind

```ts
operationKind: Proposal;
```

###### paginate?

```ts
paginate?: undefined;
```

###### parameters

```ts
parameters: object;
```

###### preview?

```ts
preview?: undefined;
```

###### strict

```ts
strict: boolean;
```

###### validate

```ts
validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | (Promise<boolean>);
```

Validate the proposed call and optionally report invalid fields.

###### Parameters

| Parameter  | Type                                                    |
| ---------- | ------------------------------------------------------- |
| `call`     | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `invalid?` | (`fields`: `string`[]) => `void`                        |

###### Returns

`boolean` \| `Promise`\<`boolean`\>

---

###### Type Literal

```ts
{
  approval?: undefined;
  description: string;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Action;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
  execute(call: ToolCall, ctx: unknown): Promise<
     | {
     result: unknown;
     status: "completed";
   }
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "confirmation_required";
   }
    | undefined>;
}
```

###### approval?

```ts
approval?: undefined;
```

###### description

```ts
description: string;
```

###### kind?

```ts
kind?: undefined;
```

###### name

```ts
name: string;
```

###### needsApproval?

```ts
needsApproval?: undefined;
```

###### operationKind

```ts
operationKind: Action;
```

###### paginate?

```ts
paginate?: undefined;
```

###### parameters

```ts
parameters: object;
```

###### preview?

```ts
preview?: undefined;
```

###### strict

```ts
strict: boolean;
```

###### validate

```ts
validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | (Promise<boolean>);
```

Validate the proposed call and optionally report invalid fields.

###### Parameters

| Parameter  | Type                                                    |
| ---------- | ------------------------------------------------------- |
| `call`     | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `invalid?` | (`fields`: `string`[]) => `void`                        |

###### Returns

`boolean` \| `Promise`\<`boolean`\>

###### execute()

```ts
execute(call: ToolCall, ctx: unknown): Promise<
  | {
  result: unknown;
  status: "completed";
}
  | {
  proposal: {
     args: object & object;
     name: string;
  };
  status: "confirmation_required";
}
| undefined>;
```

###### Parameters

| Parameter | Type                                                    |
| --------- | ------------------------------------------------------- |
| `call`    | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `ctx`     | `unknown`                                               |

###### Returns

`Promise`\<
\| \{
`result`: `unknown`;
`status`: `"completed"`;
\}
\| \{
`proposal`: \{
`args`: `object` & `object`;
`name`: `string`;
\};
`status`: `"confirmation_required"`;
\}
\| `undefined`\>

---

`ReadTool` & `object`

###### Inherited from

[`ToolOperation`](#tooloperation).[`[bind]`](#bind-1)

---

### ScopedAgent

A resumable operation must be bound to an owner on its first request.

#### Type Parameters

| Type Parameter                                         | Default type                          |
| ------------------------------------------------------ | ------------------------------------- |
| <a id="type-parameter-c-3"></a> `C` _extends_ `object` | -                                     |
| <a id="type-parameter-e-1"></a> `E` _extends_ `Mode`   | [`ExecutionConfig`](#executionconfig) |

#### Properties

##### resumeThread

```ts
resumeThread: <T>(id: string, options: T & Scoped & ExactKeys<T, ThreadOptions>) => Thread<C, E>;
```

Open an existing conversation by ID under the same owner scope used to start it.

###### Type Parameters

| Type Parameter                | Default type    |
| ----------------------------- | --------------- |
| `T` _extends_ `ThreadOptions` | `ThreadOptions` |

###### Parameters

| Parameter | Type                                                 | Description                                                                  |
| --------- | ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| `id`      | `string`                                             | ID returned when the thread was created.                                     |
| `options` | `T` & `Scoped` & `ExactKeys`\<`T`, `ThreadOptions`\> | Conversation settings, including the trusted owner scope for stored threads. |

###### Returns

[`Thread`](#thread)\<`C`, `E`\>

###### Since

0.1.0

##### run

```ts
run:
  | (<T>(message: AgentInput | Request, ...args: Args<C & Scoped, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object) & object>>) => Promise<Identified<never, string>>)
  | (<S, T>(message: AgentInput | Request, options: T & ExactKeys<T, Omit<NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object) & object, "output"> & object> & (T extends object ? object : unknown) & object) => Promise<Identified<InferOutput<S>, string>>) & (<T>(message: AgentInput | Request, ...args: Args<C & Scoped, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object) & object>>) => Promise<Identified<never, string>>);
```

Run one turn and inspect finishReason before displaying the reply or requesting approval.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**args**

Turn options. Supply context when required by your tools.

###### Since

0.1.0

##### runStreamed

```ts
runStreamed:
  | (<T>(message: AgentInput | Request, ...args: Args<C & Scoped, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object) & object>>) => StreamedRun<never, string>)
  | (<S, T>(message: AgentInput | Request, options: T & ExactKeys<T, Omit<NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object) & object, "output"> & object> & (T extends object ? object : unknown) & object) => StreamedRun<InferOutput<S>, string>) & (<T>(message: AgentInput | Request, ...args: Args<C & Scoped, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object) & object>>) => StreamedRun<never, string>);
```

Start a turn immediately and return controls for progress, corrections and cancellation.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**args**

Turn options. Supply context when required by your tools.

###### Since

0.1.0

##### startThread

```ts
startThread: <T>(options: T & Scoped & ExactKeys<T, ThreadOptions>) => Thread<C, E>;
```

Create a handle for a new conversation and reuse it for subsequent turns.

###### Type Parameters

| Type Parameter                | Default type    |
| ----------------------------- | --------------- |
| `T` _extends_ `ThreadOptions` | `ThreadOptions` |

###### Parameters

| Parameter | Type                                                 | Description                                                                  |
| --------- | ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| `options` | `T` & `Scoped` & `ExactKeys`\<`T`, `ThreadOptions`\> | Conversation settings, including the trusted owner scope for stored threads. |

###### Returns

[`Thread`](#thread)\<`C`, `E`\>

###### Since

0.1.0

#### Methods

##### handle()

```ts
handle<T extends NoInvocationLimits & object & object & (({ context?: Context<C> | undefined; } | { context: Context<C>; }) & OwnerOptions) & { output?: undefined; threadId?: string | null | undefined; } & Scoped = NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object)>(request: Request, ...args: Args<C & Scoped, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & OwnerOptions & object & Scoped & Ledger<E> & (E extends undefined ? unknown : object)>>): Promise<Response>;
```

Handle a POST request and return JSON or a stream of server-sent events based on the Accept header.

###### Type Parameters

| Type Parameter                                                                                                                                                                                                                                                        | Default type                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="type-parameter-t-4"></a> `T` _extends_ `NoInvocationLimits` & `object` & `object` & ((\{ context?: Context\<C\> \| undefined; \} \| \{ context: Context\<C\>; \}) & OwnerOptions) & \{ output?: undefined; threadId?: string \| null \| undefined; \} & Scoped | `NoInvocationLimits` & `object` & `object` & (`object` _extends_ `C` ? `object` : `object`) & `OwnerOptions` & `object` & `Scoped` & `Ledger`\<`E`\> & (`E` _extends_ `undefined` ? `unknown` : `object`) |

###### Parameters

| Parameter | Type                                                                                                                                                                                                                                                      | Description                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `request` | `Request`                                                                                                                                                                                                                                                 | A POST with a JSON message. Request text/event-stream for progress events. |
| ...`args` | `Args`\<`C` & `Scoped`, `RunSettings`\<`T`, `NoInvocationLimits` & `object` & `object` & (`object` _extends_ `C` ? `object` : `object`) & `OwnerOptions` & `object` & `Scoped` & `Ledger`\<`E`\> & (`E` _extends_ `undefined` ? `unknown` : `object`)\>\> | Turn options. Supply context when required by your tools.                  |

###### Returns

`Promise`\<`Response`\>

###### Since

0.3.0

---

### StreamedRun

A running turn with optional progress events, controls and an independently awaitable result.

#### Type Parameters

| Type Parameter                                   | Default type |
| ------------------------------------------------ | ------------ |
| <a id="type-parameter-t-5"></a> `T`              | `never`      |
| <a id="type-parameter-i"></a> `I` _extends_ `Id` | `Id`         |

#### Properties

##### events

```ts
events: AsyncIterable<RunEvent<T, I>>;
```

Iterate once for progress and the final result. Calling toResponse also consumes this stream.

##### result

```ts
result: Promise<Identified<T, I>>;
```

Wait for the final result even if you skip the event stream.

#### Methods

##### cancel()

```ts
cancel(): boolean;
```

Request cancellation of pending work. Completed writes remain in effect.

###### Returns

`boolean`

##### steer()

```ts
steer(message: string): boolean;
```

Queue a correction for this turn. Returns false if the run can no longer accept changes.

###### Parameters

| Parameter | Type     | Description                                |
| --------- | -------- | ------------------------------------------ |
| `message` | `string` | The user’s correction to the current turn. |

###### Returns

`boolean`

###### Since

0.1.0

##### toResponse()

```ts
toResponse<B>(...args: [T] extends [never] ? [] : [Projection<T, B>]): Promise<Response>;
```

Consume the events as an HTTP stream. For structured output, serialize only fields the client may see.

###### Type Parameters

| Type Parameter                    |
| --------------------------------- |
| <a id="type-parameter-b"></a> `B` |

###### Parameters

| Parameter | Type                                                                | Description                                                         |
| --------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| ...`args` | \[`T`\] _extends_ \[`never`\] ? \[\] : \[`Projection`\<`T`, `B`\>\] | A serializer that selects the public fields of a structured result. |

###### Returns

`Promise`\<`Response`\>

###### Since

0.3.0

---

### Thread

A conversation handle that keeps the same ID and owner scope across turns.

#### Example

```ts
// With interrupts enabled, submit the decision for the displayed preview.
await thread.resume({ interruptId, approved }, options);
// With checkpoints enabled, recover after a lost response or discard a safe checkpoint.
await thread.recover(runId, options);
await thread.discard(runId, options);
```

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-4"></a> `C` _extends_ `object` | `object`     |
| <a id="type-parameter-e-2"></a> `E` _extends_ `Mode`   | `undefined`  |

#### Properties

##### id

```ts
readonly id: string;
```

##### run

```ts
run:
  | (<T>(message: AgentInput | Request, ...args: Args<C, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & object & Ledger<E> & object>>) => Promise<Identified<never, string>>)
  | (<S, T>(message: AgentInput | Request, options: T & ExactKeys<T, Omit<NoInvocationLimits & object & object & (object extends C ? object : object) & object & Ledger<E> & object, "output"> & object> & (T extends object ? object : unknown) & object) => Promise<Identified<InferOutput<S>, string>>) & (<T>(message: AgentInput | Request, ...args: Args<C, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & object & Ledger<E> & object>>) => Promise<Identified<never, string>>);
```

Run one turn and inspect finishReason before displaying the reply or requesting approval.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**args**

Turn options. Supply context when required by your tools.

###### Since

0.1.0

##### runStreamed

```ts
runStreamed:
  | (<T>(message: AgentInput | Request, ...args: Args<C, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & object & Ledger<E> & object>>) => StreamedRun<never, string>)
  | (<S, T>(message: AgentInput | Request, options: T & ExactKeys<T, Omit<NoInvocationLimits & object & object & (object extends C ? object : object) & object & Ledger<E> & object, "output"> & object> & (T extends object ? object : unknown) & object) => StreamedRun<InferOutput<S>, string>) & (<T>(message: AgentInput | Request, ...args: Args<C, RunSettings<T, NoInvocationLimits & object & object & (object extends C ? object : object) & object & Ledger<E> & object>>) => StreamedRun<never, string>);
```

Start a turn immediately and return controls for progress, corrections and cancellation.

###### Param

**message**

User input or an HTTP request containing the message.

###### Param

**args**

Turn options. Supply context when required by your tools.

###### Since

0.1.0

---

### ToolContext

Private application services, call ID and optional cancellation and progress channels for one invocation.

#### Extended by

- [`ActionContext`](#actioncontext)

#### Type Parameters

| Type Parameter                      |
| ----------------------------------- |
| <a id="type-parameter-c-5"></a> `C` |

#### Properties

##### abortSignal?

```ts
readonly abortSignal?: AbortSignal;
```

##### context

```ts
readonly context: C;
```

Private server services. Never included in a model prompt.

##### progress?

```ts
readonly progress?: (stage: string, detail?: string) => Promise<void>;
```

Optional screen progress channel. Use only display-safe stage and detail values.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `stage`   | `string` |
| `detail?` | `string` |

###### Returns

`Promise`\<`void`\>

##### toolCallId

```ts
readonly toolCallId: string;
```

Provider call ID, or a fresh ID for a local invocation.

---

### ToolOperation

A reusable tool definition that receives its name from the key in the application's tool map.

#### Extended by

- [`PortableRead`](#portableread)

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-6"></a> `C` _extends_ `object` | `object`     |

#### Properties

##### \[publicOutput\]?

```ts
readonly [publicOutput]?: () => Record<string, unknown> | undefined;
```

###### Returns

`Record`\<`string`, `unknown`\> \| `undefined`

##### \[requiresContext\]?

```ts
readonly [requiresContext]?: (context: C) => void;
```

###### Parameters

| Parameter | Type |
| --------- | ---- |
| `context` | `C`  |

###### Returns

`void`

##### title?

```ts
readonly title?: string;
```

#### Methods

##### \[bind\]()

```ts
[bind](name: string, io: SchemaView):
  | {
  approval?: undefined;
  description: string;
  execute: (call: ToolCall, ctx: unknown) => Promise<
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "proposed";
   }
    | undefined>;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Proposal;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
}
  | {
  approval?: undefined;
  description: string;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Action;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
  execute(call: ToolCall, ctx: unknown): Promise<
     | {
     result: unknown;
     status: "completed";
   }
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "confirmation_required";
   }
    | undefined>;
}
  | ReadTool & object;
```

###### Parameters

| Parameter | Type         |
| --------- | ------------ |
| `name`    | `string`     |
| `io`      | `SchemaView` |

###### Returns

###### Type Literal

```ts
{
  approval?: undefined;
  description: string;
  execute: (call: ToolCall, ctx: unknown) => Promise<
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "proposed";
   }
    | undefined>;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Proposal;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
}
```

###### approval?

```ts
approval?: undefined;
```

###### description

```ts
description: string;
```

###### execute

```ts
execute: (call: ToolCall, ctx: unknown) =>
  Promise<
    | {
        proposal: {
          args: object & object;
          name: string;
        };
        status: 'proposed';
      }
    | undefined
  >;
```

###### Parameters

| Parameter | Type                                                    |
| --------- | ------------------------------------------------------- |
| `call`    | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `ctx`     | `unknown`                                               |

###### Returns

`Promise`\<
\| \{
`proposal`: \{
`args`: `object` & `object`;
`name`: `string`;
\};
`status`: `"proposed"`;
\}
\| `undefined`\>

###### kind?

```ts
kind?: undefined;
```

###### name

```ts
name: string;
```

###### needsApproval?

```ts
needsApproval?: undefined;
```

###### operationKind

```ts
operationKind: Proposal;
```

###### paginate?

```ts
paginate?: undefined;
```

###### parameters

```ts
parameters: object;
```

###### preview?

```ts
preview?: undefined;
```

###### strict

```ts
strict: boolean;
```

###### validate

```ts
validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | (Promise<boolean>);
```

Validate the proposed call and optionally report invalid fields.

###### Parameters

| Parameter  | Type                                                    |
| ---------- | ------------------------------------------------------- |
| `call`     | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `invalid?` | (`fields`: `string`[]) => `void`                        |

###### Returns

`boolean` \| `Promise`\<`boolean`\>

---

###### Type Literal

```ts
{
  approval?: undefined;
  description: string;
  kind?: undefined;
  name: string;
  needsApproval?: undefined;
  operationKind: Action;
  paginate?: undefined;
  parameters: object;
  preview?: undefined;
  strict: boolean;
  validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | Promise<boolean>;
  execute(call: ToolCall, ctx: unknown): Promise<
     | {
     result: unknown;
     status: "completed";
   }
     | {
     proposal: {
        args: object & object;
        name: string;
     };
     status: "confirmation_required";
   }
    | undefined>;
}
```

###### approval?

```ts
approval?: undefined;
```

###### description

```ts
description: string;
```

###### kind?

```ts
kind?: undefined;
```

###### name

```ts
name: string;
```

###### needsApproval?

```ts
needsApproval?: undefined;
```

###### operationKind

```ts
operationKind: Action;
```

###### paginate?

```ts
paginate?: undefined;
```

###### parameters

```ts
parameters: object;
```

###### preview?

```ts
preview?: undefined;
```

###### strict

```ts
strict: boolean;
```

###### validate

```ts
validate: (call: ToolCall, invalid?: (fields: string[]) => void) => boolean | (Promise<boolean>);
```

Validate the proposed call and optionally report invalid fields.

###### Parameters

| Parameter  | Type                                                    |
| ---------- | ------------------------------------------------------- |
| `call`     | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `invalid?` | (`fields`: `string`[]) => `void`                        |

###### Returns

`boolean` \| `Promise`\<`boolean`\>

###### execute()

```ts
execute(call: ToolCall, ctx: unknown): Promise<
  | {
  result: unknown;
  status: "completed";
}
  | {
  proposal: {
     args: object & object;
     name: string;
  };
  status: "confirmation_required";
}
| undefined>;
```

###### Parameters

| Parameter | Type                                                    |
| --------- | ------------------------------------------------------- |
| `call`    | [`ToolCall`](@agent-inside.core.structured.md#toolcall) |
| `ctx`     | `unknown`                                               |

###### Returns

`Promise`\<
\| \{
`result`: `unknown`;
`status`: `"completed"`;
\}
\| \{
`proposal`: \{
`args`: `object` & `object`;
`name`: `string`;
\};
`status`: `"confirmation_required"`;
\}
\| `undefined`\>

---

`ReadTool` & `object`

---

### ToolPreview

A read-only account of the effects the host can commit at this revision.

#### Properties

##### changes

```ts
readonly changes: Readonly<Record<string, Change>>;
```

##### revision

```ts
readonly revision: string;
```

##### summary

```ts
readonly summary: string;
```

##### warnings?

```ts
readonly warnings?: readonly string[];
```

## Type Aliases

### AgentErrorCode

```ts
type AgentErrorCode = (typeof AgentErrorCode)[keyof typeof AgentErrorCode];
```

Stable machine-readable codes for assistant failures; clients translate these, not messages.

---

### AgentEvent

```ts
type AgentEvent = EventMetadata & EventBody;
```

A sequenced observation delivered to the host's onEvent callback during a run.

---

### AgentInput

```ts
type AgentInput =
  | string
  | {
      content: readonly InputPart[];
    };
```

A user message supplied as plain text or an ordered sequence of text and media parts.

---

### AgentOptions

```ts
type AgentOptions<C extends object = object, N extends string = string> = ModelOptions<C, N>[keyof ModelOptions<C, N>];
```

Model and named tools shared across runs. Supply the caller's context and limits at run time.

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-7"></a> `C` _extends_ `object` | `object`     |
| <a id="type-parameter-n"></a> `N` _extends_ `string`   | `string`     |

---

### AgentResponse

```ts
type AgentResponse<
  T = {
    finishReason: 'completed';
    text: string;
  },
> =
  | {
      data: T;
      meta: ResponseMetadata & object;
    }
  | {
      data: {
        text: string;
      };
      meta: ResponseMetadata & object;
    };
```

Successful JSON body or terminal SSE reply, before client validation.

#### Type Parameters

| Type Parameter                      | Default type |
| ----------------------------------- | ------------ |
| <a id="type-parameter-t-6"></a> `T` | `object`     |

---

### AgentStorage

```ts
type AgentStorage = Pick<AssistantStorage, 'artifacts'> & object;
```

Conversation storage and optional attachment storage for an agent's threads.

#### Type Declaration

##### conversations

```ts
conversations: ThreadStore;
```

---

### ExecutionConfig

```ts
type ExecutionConfig = object;
```

Configure versioned action approvals and optional recovery checkpoints on a locked thread store.

#### Properties

##### checkpoints?

```ts
readonly checkpoints?: true;
```

Persist intermediate results for recovery.

##### requireApproval?

```ts
readonly requireApproval?: boolean;
```

Require a valid preview and human confirmation for every action.

##### reviewPreview?

```ts
readonly reviewPreview?: PreviewReview;
```

Optional host model review. Continuing never satisfies human approval.

##### ttlMs?

```ts
readonly ttlMs?: number;
```

##### version

```ts
readonly version: string;
```

Change on incompatible handler or schema updates.

---

### FinishReason

```ts
type FinishReason = (typeof FinishReason)[keyof typeof FinishReason];
```

How a run ended. Check for interruption before treating the reply as complete.

---

### PortableAction

```ts
type PortableAction<C extends object, S extends ToolInput = ToolInput> = ToolOperation<C> & object;
```

An action registered with tool() that retains its input schema and required application context.

#### Type Parameters

| Type Parameter                                            | Default type |
| --------------------------------------------------------- | ------------ |
| <a id="type-parameter-c-8"></a> `C` _extends_ `object`    | -            |
| <a id="type-parameter-s-1"></a> `S` _extends_ `ToolInput` | `ToolInput`  |

#### Type Declaration

##### \[actionDefinition\]

```ts
readonly [actionDefinition]: true;
```

##### \[actionInput\]?

```ts
readonly [actionInput]?: S;
```

---

### PortableTools

```ts
type PortableTools = Tools<never>;
```

A map of reusable tool definitions whose handlers may require different application services.

---

### Provider

```ts
type Provider = Transport & object;
```

A provider that also ships default model ids per tier.

#### Type Declaration

##### models

```ts
models: Record<Tier, string>;
```

---

### RunEvent

```ts
type RunEvent<T = never, I extends Id = Id> = StreamEvent<Identified<T, I>>;
```

A streamed progress update or the final run.completed event carrying the result.

#### Type Parameters

| Type Parameter                                     | Default type |
| -------------------------------------------------- | ------------ |
| <a id="type-parameter-t-7"></a> `T`                | `never`      |
| <a id="type-parameter-i-1"></a> `I` _extends_ `Id` | `Id`         |

---

### RunOptions

```ts
type RunOptions<C extends object = object> = ExecutionOptions<C> & OwnerOptions & object;
```

Host settings for one text response, including caller context, thread selection and spending limits.

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-9"></a> `C` _extends_ `object` | `object`     |

#### Type Declaration

##### output?

```ts
output?: never;
```

##### threadId?

```ts
threadId?: string | null;
```

Omit for a new chat. Use null for a run without history. Unknown IDs never start a replacement conversation.

---

### RunResult

```ts
type RunResult<T = never> = Result<Completed<T>>;
```

Inspect finishReason to distinguish a completed reply, a pending decision or a stopped run.

#### Type Parameters

| Type Parameter                      | Default type |
| ----------------------------------- | ------------ |
| <a id="type-parameter-t-8"></a> `T` | `never`      |

---

### ThreadRunOptions

```ts
type ThreadRunOptions<C extends object = object> = ExecutionOptions<C> & object;
```

Settings for one turn on a thread that already holds its ID and owner scope.

#### Type Parameters

| Type Parameter                                          | Default type |
| ------------------------------------------------------- | ------------ |
| <a id="type-parameter-c-10"></a> `C` _extends_ `object` | `object`     |

#### Type Declaration

##### output?

```ts
output?: never;
```

##### scope?

```ts
scope?: never;
```

##### threadId?

```ts
threadId?: never;
```

---

### ThreadStore

```ts
type ThreadStore = Store<string>;
```

Persist serialized conversations under the full opaque key. Durable execution also requires an exclusive lock.

---

### Tools

```ts
type Tools<C extends object> = Record<string, ToolOperation<C>>;
```

A shared map of chat and MCP tools consuming one application context.

#### Type Parameters

| Type Parameter                                          |
| ------------------------------------------------------- |
| <a id="type-parameter-c-11"></a> `C` _extends_ `object` |

---

### ToolServices

```ts
type ToolServices<T extends PortableTools> = T[keyof T & string] extends ToolOperation<infer C> ? C : never;
```

The combined application context required by every tool in a map.

#### Type Parameters

| Type Parameter                                                                  |
| ------------------------------------------------------------------------------- |
| <a id="type-parameter-t-9"></a> `T` _extends_ [`PortableTools`](#portabletools) |

---

### Usage

```ts
type Usage = Pick<TurnUsage, 'cost' | 'calls' | 'budgetStopped'> & object;
```

Calls and charges for the whole run, including review and retries. Incomplete totals are null.

#### Type Declaration

##### entries

```ts
entries: readonly UsageRecord[];
```

##### inputTokens

```ts
inputTokens: number | null;
```

Null if any call omitted its input count.

##### outputTokens

```ts
outputTokens: number | null;
```

Null if any call omitted its output count.

##### totalTokens

```ts
totalTokens: number | null;
```

## Variables

### AgentErrorCode

```ts
const AgentErrorCode: Readonly<{
  BudgetBusy: 'budget_busy';
  BudgetExceeded: 'budget_exceeded';
  Cancelled: 'cancelled';
  Exhausted: 'exhausted';
  Forbidden: 'forbidden';
  Internal: 'internal_error';
  InvalidRequest: 'invalid_request';
  MethodNotAllowed: 'method_not_allowed';
  RateLimited: 'rate_limited';
  ThreadConflict: 'thread_conflict';
  ThreadNotFound: 'thread_not_found';
  Unavailable: 'unavailable';
  UnsupportedMediaType: 'unsupported_media_type';
}>;
```

Stable machine-readable codes for assistant failures; clients translate these, not messages.

---

### FinishReason

```ts
const FinishReason: Readonly<{
  BudgetExceeded: 'budget_exceeded';
  Cancelled: 'cancelled';
  Completed: 'completed';
  Error: 'error';
  Interrupted: 'interrupted';
  MaxSteps: 'max_steps';
}>;
```

How a run ended. Check for interruption before treating the reply as complete.

---

### tokenIssueScope

```ts
const tokenIssueScope: 'tokens.issue' = 'tokens.issue';
```

Scope required to issue a personal token through delegation.

## Functions

### agentError()

```ts
function agentError(code: AgentErrorCode, message?: string): Response;
```

Create a JSON error response with the HTTP status for the code and an optional public message.

#### Parameters

| Parameter  | Type                                |
| ---------- | ----------------------------------- |
| `code`     | [`AgentErrorCode`](#agenterrorcode) |
| `message?` | `string`                            |

#### Returns

`Response`

---

### createAgent()

```ts
function createAgent<O extends object>(
  input: O &
    (object extends O['tools'] ? unknown : O extends AnyDefinition ? unknown : never) &
    ExactKeys<
      O,
      {
        model: unknown;
        tools?: unknown;
      }
    >,
): AgentOf<O>;
```

Connect a model to optional tools once, then reuse the agent with each caller's context.

#### Type Parameters

| Type Parameter                                         |
| ------------------------------------------------------ |
| <a id="type-parameter-o-1"></a> `O` _extends_ `object` |

#### Parameters

| Parameter | Type                                                                                                                                                                               | Description                                           |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `input`   | `O` & (`object` _extends_ `O`\[`"tools"`\] ? `unknown` : `O` _extends_ `AnyDefinition` ? `unknown` : `never`) & `ExactKeys`\<`O`, \{ `model`: `unknown`; `tools?`: `unknown`; \}\> | The model and the named tools available to the agent. |

#### Returns

[`AgentOf`](#agentof)\<`O`\>

#### Since

0.1.0

---

### createBudget()

```ts
function createBudget(options: object): object;
```

Reserve and settle multiple spending limits together. Supply a shared store to coordinate workers.

#### Parameters

| Parameter            | Type                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `options`            | \{ `holdTtlMs?`: `number`; `limits`: readonly `BudgetLimit`[]; `now?`: () => `Date`; `scope?`: `string`; `store?`: [`BudgetPolicyStore`](#budgetpolicystore); \} |
| `options.holdTtlMs?` | `number`                                                                                                                                                         |
| `options.limits`     | readonly `BudgetLimit`[]                                                                                                                                         |
| `options.now?`       | () => `Date`                                                                                                                                                     |
| `options.scope?`     | `string`                                                                                                                                                         |
| `options.store?`     | [`BudgetPolicyStore`](#budgetpolicystore)                                                                                                                        |

#### Returns

##### approval

```ts
approval: ApprovalBudget;
```

##### maxTurnTokens

```ts
maxTurnTokens: number;
```

##### reserve()

```ts
reserve(requested: number): Promise<
  | {
  reply: Response;
}
  | {
  admitTool: (name: string) => boolean;
  grantedTokens: number;
  release: () => Promise<void>;
  reply?: undefined;
  settle: (usage: TurnUsage) => Promise<void>;
}>;
```

Reserve capacity under all applicable limits before starting a turn.

###### Parameters

| Parameter   | Type     |
| ----------- | -------- |
| `requested` | `number` |

###### Returns

`Promise`\<
\| \{
`reply`: `Response`;
\}
\| \{
`admitTool`: (`name`: `string`) => `boolean`;
`grantedTokens`: `number`;
`release`: () => `Promise`\<`void`\>;
`reply?`: `undefined`;
`settle`: (`usage`: `TurnUsage`) => `Promise`\<`void`\>;
\}\>

---

### errorMessage()

```ts
function errorMessage(code: AgentErrorCode): string;
```

Return the default display message for an agent error code.

#### Parameters

| Parameter | Type                                |
| --------- | ----------------------------------- |
| `code`    | [`AgentErrorCode`](#agenterrorcode) |

#### Returns

`string`

---

### memoryBudgetStore()

```ts
function memoryBudgetStore(): BudgetStore;
```

Create an in-memory account store for runs sharing this instance in one process.

#### Returns

[`BudgetStore`](#budgetstore)

---

### memoryThreadStore()

```ts
function memoryThreadStore(maxThreads?: number): ThreadStore;
```

Keep up to 100 conversations by default, evicting the least recently saved when full.

#### Parameters

| Parameter     | Type     | Default value |
| ------------- | -------- | ------------- |
| `maxThreads?` | `number` | `100`         |

#### Returns

[`ThreadStore`](#threadstore)

---

### messageHistory()

```ts
function messageHistory(rows: readonly object[], previous?: Checkpoint): object;
```

Request-local adapter for one authorized, chronological host transcript. The host persists the new pair.

#### Parameters

| Parameter   | Type                                                     |
| ----------- | -------------------------------------------------------- |
| `rows`      | readonly `object`[]                                      |
| `previous?` | [`Checkpoint`](@agent-inside.core.context.md#checkpoint) |

#### Returns

##### checkpoint

```ts
checkpoint: () => Checkpoint | undefined;
```

Return the newly accepted checkpoint with its original reply ID, if one was saved.

###### Returns

[`Checkpoint`](@agent-inside.core.context.md#checkpoint) \| `undefined`

##### conversations

```ts
conversations: ThreadStore;
```

##### threadId

```ts
threadId: `${string}-${string}-${string}-${string}-${string}`;
```

---

### monthlyBudget()

```ts
function monthlyBudget(options: MonthlyOptions): object;
```

A budget reserving against a UTC-monthly account; pair with a shared `BudgetStore` across workers.

#### Parameters

| Parameter | Type             |
| --------- | ---------------- |
| `options` | `MonthlyOptions` |

#### Returns

##### maxTurnTokens

```ts
maxTurnTokens: number;
```

##### snapshot

```ts
snapshot: () => Promise<MonthlyAccount>;
```

Read a copy of the current monthly account.

###### Returns

`Promise`\<`MonthlyAccount`\>

##### reserve()

```ts
reserve(requested: number): Promise<
  | {
  reply: Response;
}
  | {
  grantedTokens: number;
  reply?: undefined;
  settle: (usage: TurnUsage) => Promise<TokenBudget | undefined>;
}>;
```

Hold capacity before generation or return a refusal.

###### Parameters

| Parameter   | Type     |
| ----------- | -------- |
| `requested` | `number` |

###### Returns

`Promise`\<
\| \{
`reply`: `Response`;
\}
\| \{
`grantedTokens`: `number`;
`reply?`: `undefined`;
`settle`: (`usage`: `TurnUsage`) => `Promise`\<`TokenBudget` \| `undefined`\>;
\}\>

---

### readAgentRequest()

```ts
function readAgentRequest(request: Request): Promise<{
  context: Record<string, unknown>;
  message: AgentInput;
}>;
```

Parse a JSON or multipart message and untrusted context. Authenticate and limit body size first.

#### Parameters

| Parameter | Type      |
| --------- | --------- |
| `request` | `Request` |

#### Returns

`Promise`\<\{
`context`: `Record`\<`string`, `unknown`\>;
`message`: [`AgentInput`](#agentinput);
\}\>

---

### reservedTokens()

```ts
function reservedTokens<Scope>(
  options: ReservationLimits &
    object &
    (
      | {
          maxOutputTokens?: undefined;
          maxTurnTokens: number;
        }
      | {
          maxOutputTokens?: number;
          maxTurnTokens?: undefined;
        }
    ),
):
  | {
      maxTurnTokens: number;
      reserve(tokens: number): Promise<
        | {
            reply: Response;
            settle?: undefined;
          }
        | {
            reply?: undefined;
            settle: (usage: TurnUsage) => Promise<TokenBudget | undefined>;
          }
      >;
    }
  | {
      maxOutputTokens: number;
      reserve(tokens: number): Promise<
        | {
            reply: Response;
            settle?: undefined;
          }
        | {
            reply?: undefined;
            settle: (usage: TurnUsage) => Promise<TokenBudget | undefined>;
          }
      >;
    };
```

Reserve a fixed turn ceiling or estimate a hold from the output allowance.

#### Type Parameters

| Type Parameter                            |
| ----------------------------------------- |
| <a id="type-parameter-scope"></a> `Scope` |

#### Parameters

| Parameter | Type                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `options` | `ReservationLimits` & `object` & ( \| \{ `maxOutputTokens?`: `undefined`; `maxTurnTokens`: `number`; \} \| \{ `maxOutputTokens?`: `number`; `maxTurnTokens?`: `undefined`; \}) |

#### Returns

##### Type Literal

```ts
{
  maxTurnTokens: number;
  reserve(tokens: number): Promise<
     | {
     reply: Response;
     settle?: undefined;
   }
     | {
     reply?: undefined;
     settle: (usage: TurnUsage) => Promise<TokenBudget | undefined>;
  }>;
}
```

###### maxTurnTokens

```ts
maxTurnTokens: number = options.maxTurnTokens;
```

###### reserve()

```ts
reserve(tokens: number): Promise<
  | {
  reply: Response;
  settle?: undefined;
}
  | {
  reply?: undefined;
  settle: (usage: TurnUsage) => Promise<TokenBudget | undefined>;
}>;
```

Hold capacity before generation or return a refusal.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `tokens`  | `number` |

###### Returns

`Promise`\<
\| \{
`reply`: `Response`;
`settle?`: `undefined`;
\}
\| \{
`reply?`: `undefined`;
`settle`: (`usage`: `TurnUsage`) => `Promise`\<`TokenBudget` \| `undefined`\>;
\}\>

---

##### Type Literal

```ts
{
  maxOutputTokens: number;
  reserve(tokens: number): Promise<
     | {
     reply: Response;
     settle?: undefined;
   }
     | {
     reply?: undefined;
     settle: (usage: TurnUsage) => Promise<TokenBudget | undefined>;
  }>;
}
```

###### maxOutputTokens

```ts
maxOutputTokens: number;
```

###### reserve()

```ts
reserve(tokens: number): Promise<
  | {
  reply: Response;
  settle?: undefined;
}
  | {
  reply?: undefined;
  settle: (usage: TurnUsage) => Promise<TokenBudget | undefined>;
}>;
```

Hold capacity before generation or return a refusal.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `tokens`  | `number` |

###### Returns

`Promise`\<
\| \{
`reply`: `Response`;
`settle?`: `undefined`;
\}
\| \{
`reply?`: `undefined`;
`settle`: (`usage`: `TurnUsage`) => `Promise`\<`TokenBudget` \| `undefined`\>;
\}\>

---

### scopeGrant()

```ts
function scopeGrant(input: object): object;
```

Intersect current access with credential scopes and check requested grants and delegation limits.

#### Parameters

| Parameter                          | Type                                                                                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input`                            | \{ `current`: readonly `string`[]; `delegation?`: \{ `active`: readonly `string`[]; `expiresAt`: `number`; `parentExpiresAt`: `number`; `required`: readonly `string`[]; \}; `requested?`: readonly `string`[]; `scopes`: readonly `string`[]; \} |
| `input.current`                    | readonly `string`[]                                                                                                                                                                                                                               |
| `input.delegation?`                | \{ `active`: readonly `string`[]; `expiresAt`: `number`; `parentExpiresAt`: `number`; `required`: readonly `string`[]; \}                                                                                                                         |
| `input.delegation.active`          | readonly `string`[]                                                                                                                                                                                                                               |
| `input.delegation.expiresAt`       | `number`                                                                                                                                                                                                                                          |
| `input.delegation.parentExpiresAt` | `number`                                                                                                                                                                                                                                          |
| `input.delegation.required`        | readonly `string`[]                                                                                                                                                                                                                               |
| `input.requested?`                 | readonly `string`[]                                                                                                                                                                                                                               |
| `input.scopes`                     | readonly `string`[]                                                                                                                                                                                                                               |

#### Returns

`object`

##### allowsRequested

```ts
allowsRequested: boolean;
```

##### canDelegate

```ts
canDelegate: boolean;
```

##### canIssue

```ts
canIssue: boolean;
```

##### scopes

```ts
scopes: string[];
```

---

### summarizeRun()

```ts
function summarizeRun(
  turn: Pick<RunResult, 'trace' | 'usage'>,
  ...external: readonly (Counts | undefined)[]
): Counts & object;
```

Server-side reporting only. External calls do not change the turn or settle a budget.

#### Parameters

| Parameter     | Type                                                        |
| ------------- | ----------------------------------------------------------- |
| `turn`        | `Pick`\<[`RunResult`](#runresult), `"trace"` \| `"usage"`\> |
| ...`external` | readonly (`Counts` \| `undefined`)[]                        |

#### Returns

`Counts` & `object`

---

### tool()

#### Call Signature

```ts
function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Output = FinalOutput<Result>,
  Raw = unknown,
  T extends object = object,
>(
  options: T &
    ToolKeys<T> &
    Explicit<S, Result, C, Output, Raw, ToolKind.Read> & { outputSchema: StandardSchemaV1<Raw, Output> },
): PortableRead<C extends object ? C : object, Output, InputOf<S>>;
```

Declare a portable read, proposal or confirmed action. The map key supplies its name.

##### Type Parameters

| Type Parameter                                                           | Default type              |
| ------------------------------------------------------------------------ | ------------------------- |
| <a id="type-parameter-s-2"></a> `S` _extends_ `ToolInput` \| `undefined` | `undefined`               |
| <a id="type-parameter-result"></a> `Result`                              | `unknown`                 |
| <a id="type-parameter-c-12"></a> `C` _extends_ `object` \| `undefined`   | `undefined`               |
| <a id="type-parameter-output"></a> `Output`                              | `FinalOutput`\<`Result`\> |
| <a id="type-parameter-raw"></a> `Raw`                                    | `unknown`                 |
| <a id="type-parameter-t-10"></a> `T` _extends_ `object`                  | `object`                  |

##### Parameters

| Parameter | Type                                                                                                                                  | Description                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `options` | `T` & `ToolKeys`\<`T`\> & Explicit\<S, Result, C, Output, Raw, ToolKind.Read\> & \{ outputSchema: StandardSchemaV1\<Raw, Output\>; \} | Tool kind, input schema and handlers. Actions can also supply an approval policy and preview. |

##### Returns

[`PortableRead`](#portableread)\<`C` _extends_ `object` ? `C` : `object`, `Output`, `InputOf`\<`S`\>\>

##### Since

0.1.0

#### Call Signature

```ts
function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Output = FinalOutput<Result>,
  Raw = unknown,
  T extends object = object,
>(
  options: T & ToolKeys<T> & Explicit<S, Result, C, Output, Raw, ToolKind.Read>,
): PortableRead<C extends object ? C : object, NoInfer<Output>, InputOf<S>>;
```

Declare a portable read, proposal or confirmed action. The map key supplies its name.

##### Type Parameters

| Type Parameter                                                           | Default type              |
| ------------------------------------------------------------------------ | ------------------------- |
| <a id="type-parameter-s-3"></a> `S` _extends_ `ToolInput` \| `undefined` | `undefined`               |
| <a id="type-parameter-result-1"></a> `Result`                            | `unknown`                 |
| <a id="type-parameter-c-13"></a> `C` _extends_ `object` \| `undefined`   | `undefined`               |
| <a id="type-parameter-output-1"></a> `Output`                            | `FinalOutput`\<`Result`\> |
| <a id="type-parameter-raw-1"></a> `Raw`                                  | `unknown`                 |
| <a id="type-parameter-t-11"></a> `T` _extends_ `object`                  | `object`                  |

##### Parameters

| Parameter | Type                                                                       | Description                                                                                   |
| --------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `options` | `T` & ToolKeys\<T\> & Explicit\<S, Result, C, Output, Raw, ToolKind.Read\> | Tool kind, input schema and handlers. Actions can also supply an approval policy and preview. |

##### Returns

[`PortableRead`](#portableread)\<`C` _extends_ `object` ? `C` : `object`, `NoInfer`\<`Output`\>, `InputOf`\<`S`\>\>

##### Since

0.1.0

#### Call Signature

```ts
function tool<
  S extends ToolInput | undefined = undefined,
  Result = unknown,
  C extends object | undefined = undefined,
  Raw = Fields,
  T extends object = object,
>(
  options: T & ToolKeys<T> & Explicit<S, Result, C, unknown, Raw, ToolKind.Action>,
): PortableAction<C extends object ? C : object, InputOf<S>>;
```

Declare a portable read, proposal or confirmed action. The map key supplies its name.

##### Type Parameters

| Type Parameter                                                           | Default type |
| ------------------------------------------------------------------------ | ------------ |
| <a id="type-parameter-s-4"></a> `S` _extends_ `ToolInput` \| `undefined` | `undefined`  |
| <a id="type-parameter-result-2"></a> `Result`                            | `unknown`    |
| <a id="type-parameter-c-14"></a> `C` _extends_ `object` \| `undefined`   | `undefined`  |
| <a id="type-parameter-raw-2"></a> `Raw`                                  | `Fields`     |
| <a id="type-parameter-t-12"></a> `T` _extends_ `object`                  | `object`     |

##### Parameters

| Parameter | Type                                                                          | Description                                                                                   |
| --------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `options` | `T` & ToolKeys\<T\> & Explicit\<S, Result, C, unknown, Raw, ToolKind.Action\> | Tool kind, input schema and handlers. Actions can also supply an approval policy and preview. |

##### Returns

[`PortableAction`](#portableaction)\<`C` _extends_ `object` ? `C` : `object`, `InputOf`\<`S`\>\>

##### Since

0.1.0

#### Call Signature

```ts
function tool<S extends ToolInput | undefined = undefined, Result = unknown, C extends object | undefined = undefined, Raw = Fields, T extends object = object>(options: T & ToolKeys<T> & (({ kind: ToolKind.Proposal; execute?: undefined; approval?: undefined; preview?: undefined; reconcile?: undefined; toModelOutput?: undefined; reply?: undefined; } & { ...; } & { ...; } & { ...; }) | ... 8 more ... | ({ ...; } & ... 4 more ... & ([...] extends [...] ? { ...; } : never)))): ToolOperation<C extends object ? C : object>;
```

Declare a portable read, proposal or confirmed action. The map key supplies its name.

##### Type Parameters

| Type Parameter                                                           | Default type |
| ------------------------------------------------------------------------ | ------------ |
| <a id="type-parameter-s-5"></a> `S` _extends_ `ToolInput` \| `undefined` | `undefined`  |
| <a id="type-parameter-result-3"></a> `Result`                            | `unknown`    |
| <a id="type-parameter-c-15"></a> `C` _extends_ `object` \| `undefined`   | `undefined`  |
| <a id="type-parameter-raw-3"></a> `Raw`                                  | `Fields`     |
| <a id="type-parameter-t-13"></a> `T` _extends_ `object`                  | `object`     |

##### Parameters

| Parameter | Type                                                                                                                                                                                                                                                                                                                                     | Description                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `options` | `T` & ToolKeys\<T\> & ((\{ kind: ToolKind.Proposal; execute?: undefined; approval?: undefined; preview?: undefined; reconcile?: undefined; toModelOutput?: undefined; reply?: undefined; \} & \{ ...; \} & \{ ...; \} & \{ ...; \}) \| ... 8 more ... \| (\{ ...; \} & ... 4 more ... & (\[...\] extends \[...\] ? \{ ...; \} : never))) | Tool kind, input schema and handlers. Actions can also supply an approval policy and preview. |

##### Returns

[`ToolOperation`](#tooloperation)\<`C` _extends_ `object` ? `C` : `object`\>

##### Since

0.1.0
