[**@agent-inside/auth**](README.md)

---

# @agent-inside/auth

## Interfaces

### Access

Describes current access for a principal. Only scopes shared with the presented credential remain effective.

#### Type Parameters

| Type Parameter                                       | Default type |
| ---------------------------------------------------- | ------------ |
| <a id="type-parameter-c"></a> `C` _extends_ `object` | -            |
| <a id="type-parameter-p"></a> `P` _extends_ `string` | `string`     |

#### Properties

##### accessVersion

```ts
accessVersion: string;
```

Change on visibility changes. Never reuse within a credential lifetime.

##### context

```ts
context: C;
```

##### credentialVersion?

```ts
credentialVersion?: string;
```

Stable across role changes, unique per membership. Defaults to accessVersion.

##### scopes?

```ts
scopes?: readonly P[];
```

---

### Identity

Captures the principal, scopes and credential version granted at consent or token issuance.

#### Properties

##### clientId?

```ts
clientId?: string;
```

##### credentialVersion

```ts
credentialVersion: string;
```

Captured at consent or issuance.

##### expiresAt?

```ts
expiresAt?: number;
```

Unix milliseconds. Required to delegate a token.

##### grantId?

```ts
grantId?: string;
```

##### principal

```ts
principal: Principal;
```

##### restriction?

```ts
restriction?: string;
```

##### scopes

```ts
scopes: readonly string[];
```

---

### OAuthVerifier

Verifies OAuth bearer tokens for the requested resource and returns the identity recorded at consent.

#### Properties

##### issuer

```ts
issuer: string;
```

#### Methods

##### verify()

```ts
verify(token: string, resource: string): Promise<Identity | null>;
```

Use the issuer SDK to validate signature, issuer, expiration and resource.

###### Parameters

| Parameter  | Type     |
| ---------- | -------- |
| `token`    | `string` |
| `resource` | `string` |

###### Returns

`Promise`\<[`Identity`](#identity) \| `null`\>

---

### PersonalToken

Stored credential metadata, including the owning resource and any parent OAuth grant.

#### Extends

- [`TokenInput`](#tokeninput)

#### Properties

##### credentialVersion

```ts
credentialVersion: string;
```

##### expiresAt

```ts
expiresAt: number | null;
```

Unix milliseconds, or explicit null for a personal token without time-based expiry.

###### Inherited from

[`TokenInput`](#tokeninput).[`expiresAt`](#expiresat-2)

##### id

```ts
id: string;
```

SHA-256 digest. The bearer secret is returned only at issuance.

##### label

```ts
label: string;
```

###### Inherited from

[`TokenInput`](#tokeninput).[`label`](#label-1)

##### lastUsedAt?

```ts
lastUsedAt?: number;
```

##### parent?

```ts
parent?: Delegation;
```

##### principal

```ts
principal: Principal;
```

###### Inherited from

[`TokenInput`](#tokeninput).[`principal`](#principal-3)

##### resource

```ts
resource: string;
```

##### restriction?

```ts
restriction?: string;
```

###### Inherited from

[`TokenInput`](#tokeninput).[`restriction`](#restriction-2)

##### scopes

```ts
scopes: readonly string[];
```

###### Inherited from

[`TokenInput`](#tokeninput).[`scopes`](#scopes-3)

---

### Principal

Server-verified identity. Use null only for explicitly tenant-wide access.

#### Properties

##### scopeId

```ts
readonly scopeId: string | null;
```

##### tenantId

```ts
readonly tenantId: string;
```

##### userId

```ts
readonly userId: string;
```

---

### ResourceAuth

Authenticates resource requests and exposes handlers for OAuth metadata and delegated token issuance.

#### Type Parameters

| Type Parameter                                         |
| ------------------------------------------------------ |
| <a id="type-parameter-c-1"></a> `C` _extends_ `object` |

#### Properties

##### metadataUrl

```ts
metadataUrl: string | undefined;
```

##### tokens

```ts
tokens: PersonalTokens | undefined;
```

#### Methods

##### authenticate()

```ts
authenticate(request: Request): Promise<
  | Response
  | {
  accessVersion: string;
  context: C;
  scopes: readonly string[];
}>;
```

Resolve request credentials into access or an authentication challenge.

###### Parameters

| Parameter | Type      |
| --------- | --------- |
| `request` | `Request` |

###### Returns

`Promise`\<
\| `Response`
\| \{
`accessVersion`: `string`;
`context`: `C`;
`scopes`: readonly `string`[];
\}\>

##### issueToken()

```ts
issueToken(request: Request): Promise<Response>;
```

Handle a token issuance request.

###### Parameters

| Parameter | Type      |
| --------- | --------- |
| `request` | `Request` |

###### Returns

`Promise`\<`Response`\>

##### metadata()

```ts
metadata(): Response;
```

Return the protected resource metadata response.

###### Returns

`Response`

---

### Restrictions

Narrows the tool context to a selected restriction. Return null from `apply` to deny access.

#### Type Parameters

| Type Parameter                                         |
| ------------------------------------------------------ |
| <a id="type-parameter-c-2"></a> `C` _extends_ `object` |

#### Methods

##### apply()

```ts
apply(
   context: C,
   value: string,
   effective: readonly string[]
): C | null;
```

Narrow the context to the requested restriction or return null to deny it.

###### Parameters

| Parameter   | Type                |
| ----------- | ------------------- |
| `context`   | `C`                 |
| `value`     | `string`            |
| `effective` | readonly `string`[] |

###### Returns

`C` \| `null`

##### contains()?

```ts
contains?(parent: string, child: string): boolean;
```

Required only to delegate a different restriction. Unknown subsets are refused.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `parent`  | `string` |
| `child`   | `string` |

###### Returns

`boolean`

---

### TokenInput

Requests a personal token for one principal with a nonempty scope set that excludes token issuance.

#### Extended by

- [`PersonalToken`](#personaltoken)

#### Properties

##### expiresAt

```ts
expiresAt: number | null;
```

Unix milliseconds, or explicit null for a personal token without time-based expiry.

##### label

```ts
label: string;
```

##### principal

```ts
principal: Principal;
```

##### restriction?

```ts
restriction?: string;
```

##### scopes

```ts
scopes: readonly string[];
```

---

### TokenStore

Persists personal tokens by digest and lists credentials for the specified principal.

#### Methods

##### delete()

```ts
delete(id: string): Promise<void>;
```

Revoke a personal token by ID.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |

###### Returns

`Promise`\<`void`\>

##### get()

```ts
get(id: string): Promise<PersonalToken | undefined>;
```

Look up a personal token by ID.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `id`      | `string` |

###### Returns

`Promise`\<[`PersonalToken`](#personaltoken) \| `undefined`\>

##### list()

```ts
list(principal: Principal): Promise<readonly PersonalToken[]>;
```

List the personal tokens belonging to this principal.

###### Parameters

| Parameter   | Type                        |
| ----------- | --------------------------- |
| `principal` | [`Principal`](#principal-2) |

###### Returns

`Promise`\<readonly [`PersonalToken`](#personaltoken)[]\>

##### put()

```ts
put(token: PersonalToken): Promise<void>;
```

Persist the personal token record.

###### Parameters

| Parameter | Type                              |
| --------- | --------------------------------- |
| `token`   | [`PersonalToken`](#personaltoken) |

###### Returns

`Promise`\<`void`\>

## Type Aliases

### AuthOptions

```ts
type AuthOptions<C extends object, P extends string = string> = Policy<C, P> &
  (
    | {
        activeScopes?: never;
        oauth?: never;
        resource: string;
        storage: TokenOptions['storage'];
      }
    | {
        activeScopes?: never;
        oauth: OAuthVerifier;
        resource: string;
        storage?: never;
      }
    | (object & TokenOptions)
  );
```

Configures an HTTPS resource with a personal token store, an OAuth verifier, or both.

#### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-3"></a> `C` _extends_ `object` | -            |
| <a id="type-parameter-p-1"></a> `P` _extends_ `string` | `string`     |

## Functions

### createAuth()

#### Call Signature

```ts
function createAuth<C extends object, P extends string = string>(
  options: AuthOptions<C, P> & TokenOptions,
): ResourceAuth<C> & object;
```

Authenticate OAuth or personal tokens. With storage, also manage personal tokens.
Apply the returned scopes to the tool context before MCP dispatch.

##### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-4"></a> `C` _extends_ `object` | -            |
| <a id="type-parameter-p-2"></a> `P` _extends_ `string` | `string`     |

##### Parameters

| Parameter | Type                                                       |
| --------- | ---------------------------------------------------------- |
| `options` | [`AuthOptions`](#authoptions)\<`C`, `P`\> & `TokenOptions` |

##### Returns

[`ResourceAuth`](#resourceauth)\<`C`\> & `object`

#### Call Signature

```ts
function createAuth<C extends object, P extends string = string>(options: AuthOptions<C, P> & object): ResourceAuth<C>;
```

Authenticate OAuth or personal tokens. With storage, also manage personal tokens.
Apply the returned scopes to the tool context before MCP dispatch.

##### Type Parameters

| Type Parameter                                         | Default type |
| ------------------------------------------------------ | ------------ |
| <a id="type-parameter-c-5"></a> `C` _extends_ `object` | -            |
| <a id="type-parameter-p-3"></a> `P` _extends_ `string` | `string`     |

##### Parameters

| Parameter | Type                                                 |
| --------- | ---------------------------------------------------- |
| `options` | [`AuthOptions`](#authoptions)\<`C`, `P`\> & `object` |

##### Returns

[`ResourceAuth`](#resourceauth)\<`C`\>
