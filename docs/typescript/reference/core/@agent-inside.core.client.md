[**@agent-inside/core**](README.md)

---

# @agent-inside/core/client

## Classes

### AgentClientError

Report an unsuccessful agent request to the caller.

#### Extends

- `Error`

#### Constructors

##### Constructor

```ts
new AgentClientError(
   status: number,
   code: string,
   message: string
): AgentClientError;
```

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `status`  | `number` |
| `code`    | `string` |
| `message` | `string` |

###### Returns

[`AgentClientError`](#agentclienterror)

###### Overrides

`Error.constructor`

#### Properties

##### cause?

```ts
cause?: unknown;
```

###### Inherited from

`Error.cause`

##### code

```ts
readonly code: string;
```

##### message

```ts
message: string;
```

###### Inherited from

`Error.message`

##### name

```ts
name: string;
```

###### Inherited from

`Error.name`

##### stack?

```ts
stack?: string;
```

###### Inherited from

`Error.stack`

##### status

```ts
readonly status: number;
```

#### Methods

##### fromResponse()

```ts
static fromResponse(status: number, body: unknown): AgentClientError;
```

Build an error from an HTTP status and a parsed or raw response body.

###### Parameters

| Parameter | Type      |
| --------- | --------- |
| `status`  | `number`  |
| `body`    | `unknown` |

###### Returns

[`AgentClientError`](#agentclienterror)

## Interfaces

### AgentClient

Send requests to an agent endpoint and receive its replies.

#### Type Parameters

| Type Parameter                    | Default type                    |
| --------------------------------- | ------------------------------- |
| <a id="type-parameter-r"></a> `R` | [`ClientResult`](#clientresult) |

#### Methods

##### send()

```ts
send(message: AgentInput, options?: SendOptions): Promise<R>;
```

Send one message and resolve the decoded reply.

###### Parameters

| Parameter  | Type                                             |
| ---------- | ------------------------------------------------ |
| `message`  | [`AgentInput`](@agent-inside.core.md#agentinput) |
| `options?` | `SendOptions`                                    |

###### Returns

`Promise`\<`R`\>

## Type Aliases

### ClientResult

```ts
type ClientResult<
  T = {
    text: string;
  },
> =
  | {
      data: T;
      finishReason: 'completed';
      meta: ResponseMetadata;
    }
  | {
      finishReason: 'interrupted';
      interrupt: Interrupt;
      meta: ResponseMetadata & object;
    };
```

Validated business data or a control message, never both.

#### Type Parameters

| Type Parameter                    | Default type |
| --------------------------------- | ------------ |
| <a id="type-parameter-t"></a> `T` | `object`     |

## Variables

### agentAccept

```ts
const agentAccept: 'text/event-stream, application/json;q=0.9' = 'text/event-stream, application/json;q=0.9';
```

Request an event stream with JSON as a fallback.

## Functions

### createAgentClient()

#### Call Signature

```ts
function createAgentClient(options: ClientOptions & object): AgentClient<ClientResult>;
```

Create an HTTP client for an agent endpoint.

##### Parameters

| Parameter | Type                       |
| --------- | -------------------------- |
| `options` | `ClientOptions` & `object` |

##### Returns

[`AgentClient`](#agentclient)\<[`ClientResult`](#clientresult)\>

#### Call Signature

```ts
function createAgentClient<R>(options: ClientOptions & object): AgentClient<ClientResult<R>>;
```

Create an HTTP client for an agent endpoint.

##### Type Parameters

| Type Parameter                      |
| ----------------------------------- |
| <a id="type-parameter-r-1"></a> `R` |

##### Parameters

| Parameter | Type                       |
| --------- | -------------------------- |
| `options` | `ClientOptions` & `object` |

##### Returns

[`AgentClient`](#agentclient)\<[`ClientResult`](#clientresult)\<`R`\>\>

---

### createReplyDecoder()

#### Call Signature

```ts
function createReplyDecoder(options?: object): Decoder<ClientResult>;
```

Decode streamed reply events incrementally.

##### Parameters

| Parameter              | Type                                                          |
| ---------------------- | ------------------------------------------------------------- |
| `options?`             | \{ `onProgress?`: `Progress`; `replySchema?`: `undefined`; \} |
| `options.onProgress?`  | `Progress`                                                    |
| `options.replySchema?` | `undefined`                                                   |

##### Returns

`Decoder`\<[`ClientResult`](#clientresult)\>

#### Call Signature

```ts
function createReplyDecoder<R>(options: object): Decoder<ClientResult<R>>;
```

Decode streamed reply events incrementally.

##### Type Parameters

| Type Parameter                      |
| ----------------------------------- |
| <a id="type-parameter-r-2"></a> `R` |

##### Parameters

| Parameter             | Type                                                                  |
| --------------------- | --------------------------------------------------------------------- |
| `options`             | \{ `onProgress?`: `Progress`; `replySchema`: `ReplySchema`\<`R`\>; \} |
| `options.onProgress?` | `Progress`                                                            |
| `options.replySchema` | `ReplySchema`\<`R`\>                                                  |

##### Returns

`Decoder`\<[`ClientResult`](#clientresult)\<`R`\>\>

---

### isEventStream()

```ts
function isEventStream(contentType: string | null): boolean;
```

Check whether a response carries server-sent events.

#### Parameters

| Parameter     | Type               |
| ------------- | ------------------ |
| `contentType` | `string` \| `null` |

#### Returns

`boolean`
