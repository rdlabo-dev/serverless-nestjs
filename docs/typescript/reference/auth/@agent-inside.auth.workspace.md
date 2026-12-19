[**@agent-inside/auth**](README.md)

---

# @agent-inside/auth/workspace

## Interfaces

### WorkspaceStore

Live records only. Conditional writes and deletes must be atomic on the primary.

#### Methods

##### approve()

```ts
approve(owner: string, id: string): Promise<boolean>;
```

Compare the current record id and state. A stale approval cannot consume a replacement.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `owner`   | `string` |
| `id`      | `string` |

###### Returns

`Promise`\<`boolean`\>

##### decline()

```ts
decline(owner: string, id: string): Promise<boolean>;
```

Atomically delete only an unapproved action.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `owner`   | `string` |
| `id`      | `string` |

###### Returns

`Promise`\<`boolean`\>

##### get()

```ts
get(key: string): Promise<WorkspaceRecord | undefined>;
```

Load a workspace record by key.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `key`     | `string` |

###### Returns

`Promise`\<[`WorkspaceRecord`](#workspacerecord) \| `undefined`\>

##### insert()

```ts
insert(
   key: string,
   owner: string,
   value: WorkspaceRecord
): Promise<boolean>;
```

Insert if absent or expired.

###### Parameters

| Parameter | Type                                  |
| --------- | ------------------------------------- |
| `key`     | `string`                              |
| `owner`   | `string`                              |
| `value`   | [`WorkspaceRecord`](#workspacerecord) |

###### Returns

`Promise`\<`boolean`\>

##### list()

```ts
list(owner: string, includeExpiredTokens?: boolean): Promise<readonly WorkspaceRecord[]>;
```

Management may also display recently expired personal tokens.

###### Parameters

| Parameter               | Type      |
| ----------------------- | --------- |
| `owner`                 | `string`  |
| `includeExpiredTokens?` | `boolean` |

###### Returns

`Promise`\<readonly [`WorkspaceRecord`](#workspacerecord)[]\>

##### recordTokenUse()?

```ts
recordTokenUse?(id: string, at: number): Promise<void>;
```

Record the last use of a token at the given time.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |
| `at`      | `number` |

###### Returns

`Promise`\<`void`\>

##### remove()

```ts
remove(owner: string, id: string): Promise<boolean>;
```

Remove a connection belonging to the specified owner.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `owner`   | `string` |
| `id`      | `string` |

###### Returns

`Promise`\<`boolean`\>

## Type Aliases

### WorkspaceOptions

```ts
type WorkspaceOptions<C extends object> = Omit<WorkerOptions<C>, 'store' | 'authorize'>;
```

Set the workspace URLs, MCP server and access rules shared across requests.

#### Type Parameters

| Type Parameter                                       |
| ---------------------------------------------------- |
| <a id="type-parameter-c"></a> `C` _extends_ `object` |

---

### WorkspaceRecord

```ts
type WorkspaceRecord =
  | PersonalToken
  | PendingAction
  | {
      expiresAt: number;
      id: string;
      kind: 'issuance';
    };
```

Represents a personal token, an action awaiting consumption or a temporary token issuance record.

## Functions

### createWorkspaceHandler()

```ts
function createWorkspaceHandler<C extends object>(options: WorkspaceOptions<C>): object;
```

Bind static routes once. The Cloudflare provider and authorized services are request-local.

#### Type Parameters

| Type Parameter                                         |
| ------------------------------------------------------ |
| <a id="type-parameter-c-1"></a> `C` _extends_ `object` |

#### Parameters

| Parameter | Type                                           |
| --------- | ---------------------------------------------- |
| `options` | [`WorkspaceOptions`](#workspaceoptions)\<`C`\> |

#### Returns

##### managementPath

```ts
managementPath: string;
```

##### paths

```ts
paths: string[];
```

##### handle()

```ts
handle(request: Request, runtime: Pick<WorkspaceOptions<C>, "store" | "authorize"> & object): Promise<Response>;
```

Serve a workspace request with request-local services. Management requests require a principal.

###### Parameters

| Parameter | Type                                                                       |
| --------- | -------------------------------------------------------------------------- |
| `request` | `Request`                                                                  |
| `runtime` | `Pick`\<`WorkspaceOptions`\<`C`\>, `"store"` \| `"authorize"`\> & `object` |

###### Returns

`Promise`\<`Response`\>
