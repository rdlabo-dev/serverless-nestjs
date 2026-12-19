[**@agent-inside/auth**](README.md)

---

# @agent-inside/auth/client

## Interfaces

### TokenForm

Describes the label, lifetime and access requested for a new workspace token.

#### Properties

##### label

```ts
label: string;
```

##### lifetime

```ts
lifetime: TokenLifetime;
```

##### restriction?

```ts
restriction?: string;
```

##### scopes?

```ts
scopes?: readonly string[];
```

Complete requested scope set. When omitted, write selects the standard preset.

##### write

```ts
write: boolean;
```

---

### TokenIssuer

Issues and copies a personal token within the current dialog.
Keep the dialog open until the user has saved the secret.

#### Properties

##### options

```ts
readonly options: TokenOptions;
```

#### Methods

##### canDismiss()

```ts
canDismiss(done: boolean): boolean;
```

Check whether the token dialog can be dismissed.

###### Parameters

| Parameter | Type      |
| --------- | --------- |
| `done`    | `boolean` |

###### Returns

`boolean`

##### copy()

```ts
copy(): Promise<void>;
```

Copy the newly issued token to the clipboard.

###### Returns

`Promise`\<`void`\>

##### issue()

```ts
issue(form: TokenForm): Promise<void>;
```

Create a personal token from the submitted form.

###### Parameters

| Parameter | Type                      |
| --------- | ------------------------- |
| `form`    | [`TokenForm`](#tokenform) |

###### Returns

`Promise`\<`void`\>

##### subscribe()

```ts
subscribe(listener: (state:
  | Readonly<Pick<WorkspaceState, "account" | "busy" | "failed" | "copied"> & object>
  | null) => void): () => void;
```

Scoped to this dialog. Receives null when the session or dialog closes.

###### Parameters

| Parameter  | Type                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listener` | (`state`: \| `Readonly`\<`Pick`\<[`WorkspaceState`](#workspacestate), `"account"` \| `"busy"` \| `"failed"` \| `"copied"`\> & `object`\> \| `null`) => `void` |

###### Returns

() => `void`

---

### WorkspaceApproval

Shows the requesting client, tool input and expiry for an action awaiting the user’s decision.

#### Properties

##### client

```ts
client: string;
```

##### description

```ts
description: string;
```

##### expiresAt

```ts
expiresAt: number;
```

##### id

```ts
id: string;
```

##### input

```ts
input: unknown;
```

##### name

```ts
name: string;
```

---

### WorkspaceClient

Manages consent, connections and pending actions for one active workspace session.

#### Methods

##### approve()

```ts
approve(item: WorkspaceApproval): Promise<void>;
```

Approve the pending request.

###### Parameters

| Parameter | Type                                      |
| --------- | ----------------------------------------- |
| `item`    | [`WorkspaceApproval`](#workspaceapproval) |

###### Returns

`Promise`\<`void`\>

##### close()

```ts
close(): void;
```

Close the workspace and stop watching the session.

###### Returns

`void`

##### copyUrl()

```ts
copyUrl(): Promise<void>;
```

Copy the connection URL.

###### Returns

`Promise`\<`void`\>

##### decide()

```ts
decide(allow: boolean, restriction?: string): Promise<string | undefined>;
```

Accept or reject the authorization request and return the redirect when available.

###### Parameters

| Parameter      | Type      |
| -------------- | --------- |
| `allow`        | `boolean` |
| `restriction?` | `string`  |

###### Returns

`Promise`\<`string` \| `undefined`\>

##### decline()

```ts
decline(item: WorkspaceApproval): Promise<void>;
```

Decline the pending request.

###### Parameters

| Parameter | Type                                      |
| --------- | ----------------------------------------- |
| `item`    | [`WorkspaceApproval`](#workspaceapproval) |

###### Returns

`Promise`\<`void`\>

##### open()

```ts
open(fragment?: string): Promise<void>;
```

Open the workspace with an optional authorization fragment.

###### Parameters

| Parameter   | Type     |
| ----------- | -------- |
| `fragment?` | `string` |

###### Returns

`Promise`\<`void`\>

##### refresh()

```ts
refresh(): Promise<void>;
```

Reload the current workspace.

###### Returns

`Promise`\<`void`\>

##### revoke()

```ts
revoke(connection: WorkspaceConnection): Promise<void>;
```

Revoke the selected connection.

###### Parameters

| Parameter    | Type                                          |
| ------------ | --------------------------------------------- |
| `connection` | [`WorkspaceConnection`](#workspaceconnection) |

###### Returns

`Promise`\<`void`\>

##### withIssuer()

```ts
withIssuer(show: (issuer: TokenIssuer) => Promise<unknown>): Promise<void>;
```

Present the token issuer for the lifetime of the callback.

###### Parameters

| Parameter | Type                                                                |
| --------- | ------------------------------------------------------------------- |
| `show`    | (`issuer`: [`TokenIssuer`](#tokenissuer)) => `Promise`\<`unknown`\> |

###### Returns

`Promise`\<`void`\>

---

### WorkspaceClientOptions

Connects the workspace UI to the host’s login session, authenticated requests and state updates.

#### Type Parameters

| Type Parameter                                             |
| ---------------------------------------------------------- |
| <a id="type-parameter-user"></a> `User` _extends_ `object` |

#### Properties

##### fetch?

```ts
fetch?: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
```

Supply a custom fetch implementation for workspace requests.

[MDN Reference](https://developer.mozilla.org/docs/Web/API/Window/fetch)

###### Parameters

| Parameter | Type                   |
| --------- | ---------------------- |
| `input`   | `URL` \| `RequestInfo` |
| `init?`   | `RequestInit`          |

###### Returns

`Promise`\<`Response`\>

##### url

```ts
url: string;
```

#### Methods

##### account()?

```ts
account?(user: User): string;
```

Provide a display label for the signed-in account.

###### Parameters

| Parameter | Type   |
| --------- | ------ |
| `user`    | `User` |

###### Returns

`string`

##### authenticate()

```ts
authenticate(): Promise<User | null>;
```

Return the signed-in user or null when signed out.

###### Returns

`Promise`\<`User` \| `null`\>

##### headers()

```ts
headers(user: User): Promise<HeadersInit>;
```

Build request headers for this user.

###### Parameters

| Parameter | Type   |
| --------- | ------ |
| `user`    | `User` |

###### Returns

`Promise`\<`HeadersInit`\>

##### isCurrent()

```ts
isCurrent(user: User): boolean;
```

Check that the user still owns the active session.

###### Parameters

| Parameter | Type   |
| --------- | ------ |
| `user`    | `User` |

###### Returns

`boolean`

##### onChange()

```ts
onChange(state: Readonly<WorkspaceState>): void;
```

Render the latest workspace state.

###### Parameters

| Parameter | Type                                              |
| --------- | ------------------------------------------------- |
| `state`   | `Readonly`\<[`WorkspaceState`](#workspacestate)\> |

###### Returns

`void`

##### onClose()?

```ts
onClose?(): void;
```

Notify the host when the workspace closes.

###### Returns

`void`

##### watch()

```ts
watch(user: User, invalidate: () => void): () => void;
```

Invalidate immediately on logout or account replacement.

###### Parameters

| Parameter    | Type         |
| ------------ | ------------ |
| `user`       | `User`       |
| `invalidate` | () => `void` |

###### Returns

() => `void`

##### writeClipboard()?

```ts
writeClipboard?(value: string): Promise<void>;
```

Copy a value using the host's clipboard.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `value`   | `string` |

###### Returns

`Promise`\<`void`\>

---

### WorkspaceConnections

Combines the MCP endpoint, linked clients, pending approvals and token settings for the current account.

#### Properties

##### approvalMinutes

```ts
approvalMinutes: number;
```

##### choices?

```ts
choices?: unknown;
```

##### endpoint

```ts
endpoint: string;
```

##### items

```ts
items: readonly WorkspaceConnection[];
```

##### pending

```ts
pending: readonly WorkspaceApproval[];
```

##### tokenOptions

```ts
tokenOptions: TokenOptions | null;
```

---

### WorkspaceConsent

Identifies the OAuth client, redirect destination and requested access to display before consent.

#### Extends

- `Capabilities`

#### Properties

##### canIssue

```ts
canIssue: boolean;
```

###### Inherited from

`Capabilities.canIssue`

##### canWrite

```ts
canWrite: boolean;
```

###### Inherited from

`Capabilities.canWrite`

##### choices?

```ts
choices?: unknown;
```

##### clientId

```ts
clientId: string;
```

##### clientName

```ts
clientName: string;
```

##### redirectUri

```ts
redirectUri: string;
```

##### requestedScopes

```ts
requestedScopes: readonly string[];
```

##### restriction?

```ts
restriction?: string;
```

###### Inherited from

`Capabilities.restriction`

---

### WorkspaceState

Provides the current workspace view for rendering. Token secrets are confined to the issuance dialog.

#### Properties

##### account

```ts
account: string;
```

##### busy

```ts
busy: boolean;
```

##### connections

```ts
connections: WorkspaceConnections | null;
```

##### consent

```ts
consent: WorkspaceConsent | null;
```

##### copied

```ts
copied: 'token' | 'url' | null;
```

##### failed

```ts
failed: boolean;
```

##### signedOut

```ts
signedOut: boolean;
```

## Type Aliases

### TokenIssueState

```ts
type TokenIssueState = Readonly<Pick<WorkspaceState, 'account' | 'busy' | 'failed' | 'copied'> & object>;
```

Tracks a single issuance dialog.
An uncertain result means the request may have succeeded without returning a secret.

---

### WorkspaceConnection

```ts
type WorkspaceConnection = Capabilities &
  object &
  (
    | {
        kind: 'grant';
      }
    | {
        expiresAt: number | null;
        kind: 'token';
        lastUsedAt?: number;
      }
  );
```

Describes an OAuth grant or personal token that the user can inspect or revoke.

#### Type Declaration

##### id

```ts
id: string;
```

##### label

```ts
label: string;
```

##### scopes

```ts
scopes: readonly string[];
```

## Variables

### WorkspaceScope

```ts
const WorkspaceScope: object;
```

Names the standard workspace scopes for reading, writing and issuing tokens.

#### Type Declaration

##### Issue

```ts
readonly Issue: "tokens.issue" = tokenIssueScope;
```

##### Read

```ts
readonly Read: "workspace.read" = 'workspace.read';
```

##### Write

```ts
readonly Write: "workspace.write" = 'workspace.write';
```

## Functions

### createWorkspaceClient()

```ts
function createWorkspaceClient<User extends object>(options: WorkspaceClientOptions<User>): WorkspaceClient;
```

One active login per client. Reopening invalidates all pending work and previous UI handles.

#### Type Parameters

| Type Parameter                                               |
| ------------------------------------------------------------ |
| <a id="type-parameter-user-1"></a> `User` _extends_ `object` |

#### Parameters

| Parameter | Type                                                          |
| --------- | ------------------------------------------------------------- |
| `options` | [`WorkspaceClientOptions`](#workspaceclientoptions)\<`User`\> |

#### Returns

[`WorkspaceClient`](#workspaceclient)

---

### defineRestrictions()

```ts
function defineRestrictions<Selection extends object, Choices>(
  parse: (input: unknown) => Selection | null,
  parseChoices: (input: unknown) => Choices | null,
): object;
```

A single contract for untrusted wire data, the consent UI and the resource server.
Parsers must reject unknown fields and return null or throw for invalid inputs.

#### Type Parameters

| Type Parameter                                                       |
| -------------------------------------------------------------------- |
| <a id="type-parameter-selection"></a> `Selection` _extends_ `object` |
| <a id="type-parameter-choices"></a> `Choices`                        |

#### Parameters

| Parameter      | Type                                          |
| -------------- | --------------------------------------------- |
| `parse`        | (`input`: `unknown`) => `Selection` \| `null` |
| `parseChoices` | (`input`: `unknown`) => `Choices` \| `null`   |

#### Returns

##### decode

```ts
decode: (value: string) => Selection | null;
```

Parse a serialized selection and return null if it is invalid.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `value`   | `string` |

###### Returns

`Selection` \| `null`

##### choices()

```ts
choices(input: unknown): Choices | null;
```

Validate the choices offered for consent and return null on failure.

###### Parameters

| Parameter | Type      |
| --------- | --------- |
| `input`   | `unknown` |

###### Returns

`Choices` \| `null`

##### encode()

```ts
encode(value: Selection): string;
```

Serialize a selection and throw if the parser rejects the result.

###### Parameters

| Parameter | Type        |
| --------- | ----------- |
| `value`   | `Selection` |

###### Returns

`string`

##### policy()

```ts
policy<C extends object>(rules: object): object;
```

Adapt selection rules to a policy that accepts serialized restrictions.

###### Type Parameters

| Type Parameter         |
| ---------------------- |
| `C` _extends_ `object` |

###### Parameters

| Parameter         | Type                                                                                                                                                                                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rules`           | \{ `scopes?`: readonly `string`[]; `apply`(`context`: `C`, `selection`: `Selection`, `scopes`: readonly `string`[]): `C` \| `null`; `choices`(`context`: `C`, `requested`: readonly `string`[]): `Choices`; `contains?`(`parent`: `Selection`, `child`: `Selection`): `boolean`; \} |
| `rules.scopes?`   | readonly `string`[]                                                                                                                                                                                                                                                                 |
| `rules.apply`     | (`context`: `C`, `selection`: `Selection`, `scopes`: readonly `string`[]) => `C` \| `null`                                                                                                                                                                                          |
| `rules.choices`   | (`context`: `C`, `requested`: readonly `string`[]) => `Choices`                                                                                                                                                                                                                     |
| `rules.contains?` | (`parent`: `Selection`, `child`: `Selection`) => `boolean`                                                                                                                                                                                                                          |

###### Returns

###### choices

```ts
choices: (context: C, requested: readonly string[]) => (Choices = rules.choices);
```

List the choices this caller may grant.

###### Parameters

| Parameter   | Type                |
| ----------- | ------------------- |
| `context`   | `C`                 |
| `requested` | readonly `string`[] |

###### Returns

`Choices`

###### scopes

```ts
scopes: readonly string[] | undefined = rules.scopes;
```

###### apply()

```ts
apply(
   context: C,
   value: string,
   scopes: readonly string[]
): C | null;
```

Decode the selected restriction before narrowing access.

###### Parameters

| Parameter | Type                |
| --------- | ------------------- |
| `context` | `C`                 |
| `value`   | `string`            |
| `scopes`  | readonly `string`[] |

###### Returns

`C` \| `null`

###### contains()

```ts
contains(parent: string, child: string): boolean;
```

Check whether a delegated restriction stays within its parent.

###### Parameters

| Parameter | Type     |
| --------- | -------- |
| `parent`  | `string` |
| `child`   | `string` |

###### Returns

`boolean`
