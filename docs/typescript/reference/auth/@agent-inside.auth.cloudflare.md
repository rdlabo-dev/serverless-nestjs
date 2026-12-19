[**@agent-inside/auth**](README.md)

---

# @agent-inside/auth/cloudflare

## Type Aliases

### WorkersAuthOptions

```ts
type WorkersAuthOptions<Env, C extends object, P extends string = string> = Omit<
  OAuthProviderOptions<Env>,
  'resourceMetadata' | 'apiRoute' | 'apiHandler' | 'apiHandlers' | 'resolveExternalToken'
> &
  object;
```

Configures Workers OAuth with a host handler that maps effective scopes and identity into MCP tool context.

#### Type Parameters

| Type Parameter                                       | Default type |
| ---------------------------------------------------- | ------------ |
| <a id="type-parameter-env"></a> `Env`                | -            |
| <a id="type-parameter-c"></a> `C` _extends_ `object` | -            |
| <a id="type-parameter-p"></a> `P` _extends_ `string` | `string`     |

#### Type Declaration

##### mcp

```ts
mcp: object;
```

###### mcp.authorization

```ts
readonly authorization: "manual";
```

###### mcp.handle

```ts
handle: (request: Request, access: object) => Promise<Response>;
```

Dispatch the authenticated MCP request with the resolved access.

###### Parameters

| Parameter         | Type                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `request`         | `Request`                                                                                                      |
| `access`          | \{ `context`: `C`; `identity`: [`Identity`](@agent-inside.auth.md#identity); `scopes`: readonly `string`[]; \} |
| `access.context`  | `C`                                                                                                            |
| `access.identity` | [`Identity`](@agent-inside.auth.md#identity)                                                                   |
| `access.scopes`   | readonly `string`[]                                                                                            |

###### Returns

`Promise`\<`Response`\>

##### resourceMetadata

```ts
resourceMetadata: ((OAuthProviderOptions < Env) > ['resourceMetadata']) & object;
```

###### Type Declaration

###### scopes\_supported?

```ts
scopes_supported?: never;
```

##### restrictions?

```ts
restrictions?: Policy<C, P>["restrictions"];
```

##### authorize()

```ts
authorize(principal: Principal, env: Env): Promise<
  | Access<NoInfer<C>, NoInfer<P>>
| null>;
```

Resolve the principal's access using the current Workers environment.

###### Parameters

| Parameter   | Type                                             |
| ----------- | ------------------------------------------------ |
| `principal` | [`Principal`](@agent-inside.auth.md#principal-2) |
| `env`       | `Env`                                            |

###### Returns

`Promise`\<
\| [`Access`](@agent-inside.auth.md#access)\<`NoInfer`\<`C`\>, `NoInfer`\<`P`\>\>
\| `null`\>

##### storage()?

```ts
storage?(env: Env): TokenStore;
```

Select the token store for this environment.

###### Parameters

| Parameter | Type  |
| --------- | ----- |
| `env`     | `Env` |

###### Returns

[`TokenStore`](@agent-inside.auth.md#tokenstore)

## Functions

### createWorkersOAuthProvider()

```ts
function createWorkersOAuthProvider<Env, C extends object, P extends string = string>(
  options: WorkersAuthOptions<Env, C, P>,
): OAuthProvider<Env>;
```

Creates a Workers OAuth provider that checks current access before forwarding requests to the host MCP handler.

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-env-1"></a> `Env`                | -            |
| <a id="type-parameter-c-1"></a> `C` _extends_ `object` | -            |
| <a id="type-parameter-p-1"></a> `P` _extends_ `string` | `string`     |

#### Parameters

| Parameter | Type                                                           |
| --------- | -------------------------------------------------------------- |
| `options` | [`WorkersAuthOptions`](#workersauthoptions)\<`Env`, `C`, `P`\> |

#### Returns

`OAuthProvider`\<`Env`\>

---

### workersGrant()

```ts
function workersGrant(principal: Principal, credentialVersion: string, restriction?: string): object;
```

Builds matching grant metadata and protected properties for a single Workers OAuth consent.

#### Parameters

| Parameter           | Type                                             |
| ------------------- | ------------------------------------------------ |
| `principal`         | [`Principal`](@agent-inside.auth.md#principal-2) |
| `credentialVersion` | `string`                                         |
| `restriction?`      | `string`                                         |

#### Returns

`object`

##### metadata

```ts
metadata:
  | {
  grantId: `${string}-${string}-${string}-${string}-${string}`;
  restriction?: undefined;
}
  | {
  grantId: `${string}-${string}-${string}-${string}-${string}`;
  restriction: string;
};
```

##### props

```ts
props:
  | {
  credentialVersion: string;
  grantId: `${string}-${string}-${string}-${string}-${string}`;
  restriction?: undefined;
  scopeId: string | null;
  tenantId: string;
}
  | {
  credentialVersion: string;
  grantId: `${string}-${string}-${string}-${string}-${string}`;
  restriction: string;
  scopeId: string | null;
  tenantId: string;
};
```

##### userId

```ts
userId: string;
```
