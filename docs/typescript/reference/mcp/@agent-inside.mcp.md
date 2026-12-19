[**@agent-inside/mcp**](README.md)

---

# @agent-inside/mcp

## Interfaces

### AuthenticatedMcpServer

Handles HTTP requests using the configured bearer authenticator to determine tool access.

#### Properties

##### authorization

```ts
readonly authorization: "bearer";
```

#### Methods

##### handle()

```ts
handle(request: Request): Promise<Response>;
```

Authenticate and handle an MCP request.

###### Parameters

| Parameter | Type      |
| --------- | --------- |
| `request` | `Request` |

###### Returns

`Promise`\<`Response`\>

---

### McpAuth

Resolves bearer credentials to a tool context or an HTTP response.
Change `accessVersion` whenever effective access changes.

#### Type Parameters

| Type Parameter                                       |
| ---------------------------------------------------- |
| <a id="type-parameter-c"></a> `C` _extends_ `object` |

#### Methods

##### authenticate()

```ts
authenticate(request: Request): Promise<Response | RequestAccess<C> & object>;
```

Resolve MCP request credentials or return an authentication response.

###### Parameters

| Parameter | Type      |
| --------- | --------- |
| `request` | `Request` |

###### Returns

`Promise`\<`Response` \| `RequestAccess`\<`C`\> & `object`\>

---

### McpServer

Handles requests or registers tools on a fresh SDK server using access supplied by the host.

#### Type Parameters

| Type Parameter                                              |
| ----------------------------------------------------------- |
| <a id="type-parameter-t"></a> `T` _extends_ `PortableTools` |

#### Properties

##### authorization

```ts
readonly authorization: "manual";
```

#### Methods

##### handle()

```ts
handle(
   request: Request,
   options: McpRequestOptions<T>,
   challenge?: (tool: ToolOperation<never>) => Promise<Response | undefined>
): Promise<Response>;
```

Handle an MCP request with caller-provided access.

###### Parameters

| Parameter    | Type                                                                           |
| ------------ | ------------------------------------------------------------------------------ |
| `request`    | `Request`                                                                      |
| `options`    | [`McpRequestOptions`](#mcprequestoptions)\<`T`\>                               |
| `challenge?` | (`tool`: `ToolOperation`\<`never`\>) => `Promise`\<`Response` \| `undefined`\> |

###### Returns

`Promise`\<`Response`\>

##### register()

```ts
register<S extends SdkServer>(sdk: S, access: McpRequestOptions<T>): S;
```

Attach to a fresh official McpServer before connecting an SDK transport.

###### Type Parameters

| Type Parameter                                          |
| ------------------------------------------------------- |
| <a id="type-parameter-s"></a> `S` _extends_ `SdkServer` |

###### Parameters

| Parameter | Type                                             |
| --------- | ------------------------------------------------ |
| `sdk`     | `S`                                              |
| `access`  | [`McpRequestOptions`](#mcprequestoptions)\<`T`\> |

###### Returns

`S`

## Type Aliases

### AuthenticatedMcpServerOptions

```ts
type AuthenticatedMcpServerOptions<T extends PortableTools> = ServerOptions<T> & object;
```

Configures an HTTP MCP server with an authenticator that resolves access from each request.

#### Type Parameters

| Type Parameter                                                |
| ------------------------------------------------------------- |
| <a id="type-parameter-t-1"></a> `T` _extends_ `PortableTools` |

#### Type Declaration

##### auth

```ts
auth: McpAuth<ToolServices<NoInfer<T>>>;
```

---

### McpRequestOptions

```ts
type McpRequestOptions<T extends PortableTools> = RequestAccess<ToolServices<T>> & object;
```

Supplies trusted tool context and approval handling. Set `consumeApproval` to null to hide actions.

#### Type Parameters

| Type Parameter                                                |
| ------------------------------------------------------------- |
| <a id="type-parameter-t-2"></a> `T` _extends_ `PortableTools` |

#### Type Declaration

##### allowedTools?

```ts
allowedTools?: never;
```

##### scopes?

```ts
scopes?: never;
```

---

### McpServerOptions

```ts
type McpServerOptions<T extends PortableTools> = ServerOptions<T> & object;
```

Configures portable tools for a host that supplies trusted access on each request or SDK registration.

#### Type Parameters

| Type Parameter                                                |
| ------------------------------------------------------------- |
| <a id="type-parameter-t-3"></a> `T` _extends_ `PortableTools` |

#### Type Declaration

##### auth?

```ts
auth?: never;
```

## Functions

### createMcpServer()

#### Call Signature

```ts
function createMcpServer<T extends PortableTools>(options: AuthenticatedMcpServerOptions<T>): AuthenticatedMcpServer;
```

Serves portable tools over HTTP using the supplied bearer authenticator.

##### Type Parameters

| Type Parameter                                                |
| ------------------------------------------------------------- |
| <a id="type-parameter-t-4"></a> `T` _extends_ `PortableTools` |

##### Parameters

| Parameter | Type                                                                     |
| --------- | ------------------------------------------------------------------------ |
| `options` | [`AuthenticatedMcpServerOptions`](#authenticatedmcpserveroptions)\<`T`\> |

##### Returns

[`AuthenticatedMcpServer`](#authenticatedmcpserver)

#### Call Signature

```ts
function createMcpServer<T extends PortableTools>(options: McpServerOptions<T>): McpServer<T>;
```

Serves portable tools with host-provided access over HTTP or an existing MCP SDK transport.

##### Type Parameters

| Type Parameter                                                |
| ------------------------------------------------------------- |
| <a id="type-parameter-t-5"></a> `T` _extends_ `PortableTools` |

##### Parameters

| Parameter | Type                                           |
| --------- | ---------------------------------------------- |
| `options` | [`McpServerOptions`](#mcpserveroptions)\<`T`\> |

##### Returns

[`McpServer`](#mcpserver)\<`T`\>
