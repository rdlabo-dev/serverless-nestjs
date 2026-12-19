[**@agent-inside/core**](README.md)

---

# @agent-inside/core/context

## Interfaces

### Checkpoint

An accepted summary and the last turn it covers.

#### Properties

##### constraints?

```ts
constraints?: string[];
```

Verbatim, chronological user statements selected during server-side review.

##### summary

```ts
summary: string;
```

The reviewed summary text.

##### through

```ts
through: string;
```

Id of the last turn the summary covers.

---

### ReplyClaim

Identify the question and the reply being produced for it.

#### Properties

##### id

```ts
readonly id: string;
```

##### question

```ts
readonly question: string;
```

---

### Transcript

Read conversation memory and advance its checkpoint.

#### Properties

##### memory

```ts
readonly memory: Memory;
```

Compaction state for the next turn.

#### Methods

##### advance()

```ts
advance(accepted?: Checkpoint): Checkpoint | undefined;
```

Commit the accepted checkpoint and return the boundary to persist.

###### Parameters

| Parameter   | Type                        |
| ----------- | --------------------------- |
| `accepted?` | [`Checkpoint`](#checkpoint) |

###### Returns

[`Checkpoint`](#checkpoint) \| `undefined`

## Type Aliases

### TranscriptMessage

```ts
type TranscriptMessage = object;
```

A message in the application's transcript format.

#### Properties

##### checkpoint?

```ts
checkpoint?: Checkpoint;
```

##### context?

```ts
context?: string;
```

##### id

```ts
id: string;
```

##### replyTo?

```ts
replyTo?: string;
```

##### speaker

```ts
speaker: 'user' | 'assistant';
```

##### text

```ts
text: string;
```

##### time

```ts
time: number;
```

## Functions

### createReplySession()

```ts
function createReplySession(onActive: (claim: ReplyClaim | undefined) => void): object;
```

One local writer per open transcript. The host's atomic claim arbitrates
between devices. Discard the session when changing the authorized scope.

#### Parameters

| Parameter  | Type                                                            |
| ---------- | --------------------------------------------------------------- |
| `onActive` | (`claim`: [`ReplyClaim`](#replyclaim) \| `undefined`) => `void` |

#### Returns

##### close()

```ts
close(): void;
```

Stop accepting claims and clear the active indicator without cancelling an answer in progress.

###### Returns

`void`

##### run()

```ts
run(claim: ReplyClaim, work: object): Promise<boolean>;
```

Acquire the claim and answer once. Return true only if the answer completed with the session open.

###### Parameters

| Parameter      | Type                                                                                                             | Description                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `claim`        | [`ReplyClaim`](#replyclaim)                                                                                      | -                                                               |
| `work`         | \{ `acquire`(): `Promise`\<`boolean`\>; `answer`(): `Promise`\<`boolean`\>; `release`(): `Promise`\<`void`\>; \} | -                                                               |
| `work.acquire` | () => `Promise`\<`boolean`\>                                                                                     | -                                                               |
| `work.answer`  | () => `Promise`\<`boolean`\>                                                                                     | Return false only when no answer was saved or queued for retry. |
| `work.release` | () => `Promise`\<`void`\>                                                                                        | -                                                               |

###### Returns

`Promise`\<`boolean`\>

---

### createTranscriptArchive()

```ts
function createTranscriptArchive<Row extends TranscriptRow>(nextCursor?: string | null, incomplete?: boolean): object;
```

One authorized history window. Replace it when the head or scope changes.

#### Type Parameters

| Type Parameter                                                  |
| --------------------------------------------------------------- |
| <a id="type-parameter-row"></a> `Row` _extends_ `TranscriptRow` |

#### Parameters

| Parameter     | Type               | Default value |
| ------------- | ------------------ | ------------- |
| `nextCursor?` | `string` \| `null` | `undefined`   |
| `incomplete?` | `boolean`          | `false`       |

#### Returns

##### canCompact()

```ts
canCompact(rows: readonly Row[]): boolean;
```

Check for uninterrupted coverage back to the checkpoint or the start of history.

###### Parameters

| Parameter | Type             |
| --------- | ---------------- |
| `rows`    | readonly `Row`[] |

###### Returns

`boolean`

##### extend()

```ts
extend(load: (before: string) => Promise<Page<Row>>): Promise<void>;
```

Fetch at most two pages per turn. Failed loads leave the cursor retryable.

###### Parameters

| Parameter | Type                                                 |
| --------- | ---------------------------------------------------- |
| `load`    | (`before`: `string`) => `Promise`\<`Page`\<`Row`\>\> |

###### Returns

`Promise`\<`void`\>

##### history()

```ts
history(head: readonly Row[]): Row[];
```

Prepend loaded pages to the current rows and drop leading replies without a parent reference.

###### Parameters

| Parameter | Type             |
| --------- | ---------------- |
| `head`    | readonly `Row`[] |

###### Returns

`Row`[]

##### retryable()

```ts
retryable(): boolean;
```

True only when the last page request failed and its cursor is still available.

###### Returns

`boolean`

##### status()

```ts
status(): "pending" | "incomplete" | "complete";
```

Coverage of the authorized window. A failed page is retryable on the next extend.

###### Returns

`"pending"` \| `"incomplete"` \| `"complete"`

---

### openTranscript()

```ts
function openTranscript<Row extends TranscriptRow>(rows: readonly Row[], options: object): Transcript;
```

Project completed exchanges from an authorized transcript into conversation memory.

#### Type Parameters

| Type Parameter                                                    |
| ----------------------------------------------------------------- |
| <a id="type-parameter-row-1"></a> `Row` _extends_ `TranscriptRow` |

#### Parameters

| Parameter              | Type                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rows`                 | readonly `Row`[]                                                                                                                                         |
| `options`              | \{ `canCompact?`: `boolean`; `compaction?`: `TranscriptThresholds`; `recentTurns?`: `number`; `project`(`question`: `Row`, `reply`: `Row`): `string`; \} |
| `options.canCompact?`  | `boolean`                                                                                                                                                |
| `options.compaction?`  | `TranscriptThresholds`                                                                                                                                   |
| `options.recentTurns?` | `number`                                                                                                                                                 |
| `options.project`      | (`question`: `Row`, `reply`: `Row`) => `string`                                                                                                          |

#### Returns

[`Transcript`](#transcript)

---

### textPage()

```ts
function textPage(source: string, offset?: number, maxBytes?: number): object;
```

Page a stable text source by UTF-16 offset. The budget includes JSON escaping and the cursor.

#### Parameters

| Parameter   | Type     | Default value |
| ----------- | -------- | ------------- |
| `source`    | `string` | `undefined`   |
| `offset?`   | `number` | `0`           |
| `maxBytes?` | `number` | `8192`        |

#### Returns

`object`

##### nextOffset

```ts
nextOffset: number | null;
```

##### text

```ts
text: string;
```

---

### transcriptFormat()

```ts
function transcriptFormat<Facts extends object, Metadata extends object = object>(options: object): object;
```

Define how transcript messages become model-visible observations.

#### Type Parameters

| Type Parameter                                                     | Default type |
| ------------------------------------------------------------------ | ------------ |
| <a id="type-parameter-facts"></a> `Facts` _extends_ `object`       | -            |
| <a id="type-parameter-metadata"></a> `Metadata` _extends_ `object` | `object`     |

#### Parameters

| Parameter               | Type                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Description                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `options`               | \{ `compaction?`: `TranscriptThresholds`; `historyBytes?`: `number`; `locale?`: `string`; `maxTextLength`: `number`; `tags`: `Format`; `archiveLabel?`(`row`: `FactFields`\<`Facts`\>): `string` \| `undefined`; `evidence?`(`row`: `Partial`\<`FactFields`\<`Facts`\>\>): \| \{ `data`: `object`; `subjects?`: readonly `string`[]; \} \| `undefined`; `facts`(`row`: `FactFields`\<`Facts`\>): `FactFields`\<`Facts`\>; `metadata`(`date`: `string`): `Metadata`; `searchable?`(`row`: `Facts` & [`TranscriptMessage`](#transcriptmessage)): `string`; `subjects?`(`row`: `FactFields`\<`Facts`\>): readonly `string`[]; \} | -                                                                                        |
| `options.compaction?`   | `TranscriptThresholds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | -                                                                                        |
| `options.historyBytes?` | `number`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | -                                                                                        |
| `options.locale?`       | `string`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | -                                                                                        |
| `options.maxTextLength` | `number`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | -                                                                                        |
| `options.tags`          | `Format`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | -                                                                                        |
| `options.archiveLabel?` | (`row`: `FactFields`\<`Facts`\>) => `string` \| `undefined`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | -                                                                                        |
| `options.evidence?`     | (`row`: `Partial`\<`FactFields`\<`Facts`\>\>) => \| \{ `data`: `object`; `subjects?`: readonly `string`[]; \} \| `undefined`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Explicitly project public reply evidence. Omission keeps observations out of model text. |
| `options.facts`         | (`row`: `FactFields`\<`Facts`\>) => `FactFields`\<`Facts`\>                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | -                                                                                        |
| `options.metadata`      | (`date`: `string`) => `Metadata`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | -                                                                                        |
| `options.searchable?`   | (`row`: `Facts` & [`TranscriptMessage`](#transcriptmessage)) => `string`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | -                                                                                        |
| `options.subjects?`     | (`row`: `FactFields`\<`Facts`\>) => readonly `string`[]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | -                                                                                        |

#### Returns

##### dialogue

```ts
dialogue: (input: PackedTurns<Observation>, evidence?: (turn: number) => object | undefined) => object[];
```

Render model messages with evidence selected by the caller for each reply.

###### Parameters

| Parameter   | Type                                          |
| ----------- | --------------------------------------------- |
| `input`     | `PackedTurns`\<`Observation`\>                |
| `evidence?` | (`turn`: `number`) => `object` \| `undefined` |

###### Returns

`object`[]

##### inspect

```ts
inspect: <T>(__namedParameters: object) => object;
```

Separate events from dialogue and index reply observations by their original message positions.

###### Type Parameters

| Type Parameter         |
| ---------------------- |
| `T` _extends_ `object` |

###### Parameters

| Parameter                         | Type                                                                    |
| --------------------------------- | ----------------------------------------------------------------------- |
| `__namedParameters`               | \{ `messages`: readonly `string`[]; `observations?`: readonly `T`[]; \} |
| `__namedParameters.messages`      | readonly `string`[]                                                     |
| `__namedParameters.observations?` | readonly `T`[]                                                          |

###### Returns

###### events

```ts
events: object[];
```

###### latest

```ts
latest: string;
```

###### previousReply

```ts
previousReply: (Omit<T, 'turn'>) | undefined;
```

###### previousTurn

```ts
previousTurn: number;
```

###### prior

```ts
prior: string;
```

###### replies

```ts
replies: Map<number, Omit<T, 'turn'>>;
```

###### replyAt

```ts
replyAt: (turn?: number | null) => (Omit<T, 'turn'>) | undefined;
```

Look up facts for a reply by message index, defaulting to the previous dialogue message.

###### Parameters

| Parameter | Type               |
| --------- | ------------------ |
| `turn?`   | `number` \| `null` |

###### Returns

`Omit`\<`T`, `"turn"`\> \| `undefined`

###### turns

```ts
turns: (
  | {
  content: string;
  role: "assistant";
  turn: number;
}
  | {
  content: string;
  role: "user";
  turn: number;
})[];
```

###### userTexts

```ts
userTexts: readonly string[];
```

##### isEvent

```ts
isEvent: (text: string) => boolean;
```

Check for a configured event prefix.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `text`    | `string` |

###### Returns

`boolean`

##### isReply

```ts
isReply: (text: string) => boolean;
```

Check for the assistant prefix.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `text`    | `string` |

###### Returns

`boolean`

##### isUser

```ts
isUser: (text: string) => boolean;
```

Recognize user input, including untagged text.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `text`    | `string` |

###### Returns

`boolean`

##### memory

```ts
memory: (rows: readonly Row[], date: DateLabel, canCompact: boolean) => Transcript;
```

Open conversation memory from authorized rows using dated question and reply pairs.

###### Parameters

| Parameter     | Type             | Default value |
| ------------- | ---------------- | ------------- |
| `rows`        | readonly `Row`[] | `undefined`   |
| `date`        | `DateLabel`      | `undefined`   |
| `canCompact?` | `boolean`        | `true`        |

###### Returns

[`Transcript`](#transcript)

##### openTurn

```ts
openTurn: <T>(rows: readonly T[], question: string, config: object) => object;
```

Start a question on an authorized timeline, carrying forward only events from the same scope.

###### Type Parameters

| Type Parameter                                                     |
| ------------------------------------------------------------------ |
| `T` _extends_ `object` & [`TranscriptMessage`](#transcriptmessage) |

###### Parameters

| Parameter                | Type                                                                                                                                                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rows`                   | readonly `T`[]                                                                                                                                                                                                                                                                                  |
| `question`               | `string`                                                                                                                                                                                                                                                                                        |
| `config`                 | \{ `canCompact?`: `boolean`; `date`: `DateLabel`; `include?`: (`row`: `T`) => `boolean`; `memory?`: `boolean`; `previous?`: \{ `events`: readonly `string`[]; `scope?`: `string`; \}; `saved?`: `Pick`\<[`TranscriptMessage`](#transcriptmessage), `"id"` \| `"time"`\>; `scope?`: `string`; \} |
| `config.canCompact?`     | `boolean`                                                                                                                                                                                                                                                                                       |
| `config.date`            | `DateLabel`                                                                                                                                                                                                                                                                                     |
| `config.include?`        | (`row`: `T`) => `boolean`                                                                                                                                                                                                                                                                       |
| `config.memory?`         | `boolean`                                                                                                                                                                                                                                                                                       |
| `config.previous?`       | \{ `events`: readonly `string`[]; `scope?`: `string`; \}                                                                                                                                                                                                                                        |
| `config.previous.events` | readonly `string`[]                                                                                                                                                                                                                                                                             |
| `config.previous.scope?` | `string`                                                                                                                                                                                                                                                                                        |
| `config.saved?`          | `Pick`\<[`TranscriptMessage`](#transcriptmessage), `"id"` \| `"time"`\>                                                                                                                                                                                                                         |
| `config.scope?`          | `string`                                                                                                                                                                                                                                                                                        |

###### Returns

###### advance

```ts
advance: (accepted?: Checkpoint) => Checkpoint | undefined;
```

Update the memory queue after checkpoint review when memory is enabled.

###### Parameters

| Parameter   | Type                        |
| ----------- | --------------------------- |
| `accepted?` | [`Checkpoint`](#checkpoint) |

###### Returns

[`Checkpoint`](#checkpoint) \| `undefined`

###### scope

```ts
scope: string | undefined;
```

###### events

###### Get Signature

```ts
get events(): readonly string[];
```

###### Returns

readonly `string`[]

###### event()

```ts
event(tag: string, detail: string): void;
```

Record a configured event for the next request.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `tag`     | `string` |
| `detail`  | `string` |

###### Returns

`void`

###### reply()

```ts
reply(message: string, facts?: Facts): void;
```

Append an assistant message with optional projected facts and clear pending events.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `message` | `string` |
| `facts?`  | `Facts`  |

###### Returns

`void`

###### request()

```ts
request<Body extends object>(body: Body & object, limits: RequestLimits<Body & PackedTurns<Observation>>): Body & PackedTurns<Observation> & object;
```

Build a bounded request with the current history and available memory.

###### Type Parameters

| Type Parameter            |
| ------------------------- |
| `Body` _extends_ `object` |

###### Parameters

| Parameter | Type                                                       |
| --------- | ---------------------------------------------------------- |
| `body`    | `Body` & `object`                                          |
| `limits`  | `RequestLimits`\<`Body` & `PackedTurns`\<`Observation`\>\> |

###### Returns

`Body` & `PackedTurns`\<`Observation`\> & `object`

##### pack

```ts
pack: (history: readonly Entry<Observation>[], bytes: number) => PackedTurns<Observation>;
```

Fit history into a byte budget while keeping whole turns and their observations together.

###### Parameters

| Parameter | Type                                | Default value |
| --------- | ----------------------------------- | ------------- |
| `history` | readonly `Entry`\<`Observation`\>[] | `undefined`   |
| `bytes?`  | `number`                            | `budget`      |

###### Returns

`PackedTurns`\<`Observation`\>

##### parse

```ts
parse: (text: string) =>
  | {
  content: string;
  role: "assistant";
}
  | {
  content: string;
  role: "user";
}
  | undefined;
```

Remove the role prefix and return the message role and content, skipping events.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `text`    | `string` |

###### Returns

\| \{
`content`: `string`;
`role`: `"assistant"`;
\}
\| \{
`content`: `string`;
`role`: `"user"`;
\}
\| `undefined`

##### previous

```ts
previous: (messages: readonly string[]) => number;
```

Return the index of the penultimate dialogue message, skipping events, or -1 if absent.

###### Parameters

| Parameter  | Type                |
| ---------- | ------------------- |
| `messages` | readonly `string`[] |

###### Returns

`number`

##### read

```ts
read: (input: PackedTurns<Observation>) => object;
```

Inspect a packed request and return model history and subjects mentioned in the latest exchange.

###### Parameters

| Parameter | Type                           |
| --------- | ------------------------------ |
| `input`   | `PackedTurns`\<`Observation`\> |

###### Returns

###### events

```ts
events: object[];
```

###### history

```ts
history: object[];
```

###### latest

```ts
latest: string;
```

###### mentionedSubjects

```ts
mentionedSubjects: string[];
```

###### previousReply

```ts
previousReply:
  | Omit<object & Omit<Observation, "turn">, "turn">
  | undefined;
```

###### previousTurn

```ts
previousTurn: number;
```

###### prior

```ts
prior: string;
```

###### replies

```ts
replies: Map<number, Omit<object & Omit<Observation, 'turn'>, 'turn'>>;
```

###### replyAt

```ts
replyAt: (turn?: number | null) =>
  | Omit<object & Omit<Observation, "turn">, "turn">
  | undefined;
```

Look up facts for a reply by message index, defaulting to the previous dialogue message.

###### Parameters

| Parameter | Type               |
| --------- | ------------------ |
| `turn?`   | `number` \| `null` |

###### Returns

\| `Omit`\<`object` & `Omit`\<`Observation`, `"turn"`\>, `"turn"`\>
\| `undefined`

###### turns

```ts
turns: (
  | {
  content: string;
  role: "assistant";
  turn: number;
}
  | {
  content: string;
  role: "user";
  turn: number;
})[];
```

###### userTexts

```ts
userTexts: readonly string[];
```

##### request

```ts
request: <T>(
  body: T & object,
  history: readonly Entry<Observation>[],
  config: RequestLimits<T & PackedTurns<Observation>> & object,
) => T & (PackedTurns<Observation>) & object;
```

Combine the request body, packed history and optional memory within the byte limit.

###### Type Parameters

| Type Parameter         |
| ---------------------- |
| `T` _extends_ `object` |

###### Parameters

| Parameter | Type                                                               |
| --------- | ------------------------------------------------------------------ |
| `body`    | `T` & `object`                                                     |
| `history` | readonly `Entry`\<`Observation`\>[]                                |
| `config`  | `RequestLimits`\<`T` & `PackedTurns`\<`Observation`\>\> & `object` |

###### Returns

`T` & `PackedTurns`\<`Observation`\> & `object`

##### restore

```ts
restore: <T>(rows: readonly T[], question: string, date: DateLabel, include?: (question: T) => boolean) => object[];
```

Rebuild history from relevant archived turns and recent exchanges, projecting only selected facts.

###### Type Parameters

| Type Parameter                                                     |
| ------------------------------------------------------------------ |
| `T` _extends_ `object` & [`TranscriptMessage`](#transcriptmessage) |

###### Parameters

| Parameter  | Type                           |
| ---------- | ------------------------------ |
| `rows`     | readonly `T`[]                 |
| `question` | `string`                       |
| `date`     | `DateLabel`                    |
| `include?` | (`question`: `T`) => `boolean` |

###### Returns

`object`[]
