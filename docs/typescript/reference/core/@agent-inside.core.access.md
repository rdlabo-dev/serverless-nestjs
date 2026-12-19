[**@agent-inside/core**](README.md)

---

# @agent-inside/core/access

## Variables

### tokenIssueScope

```ts
const tokenIssueScope: 'tokens.issue' = 'tokens.issue';
```

Scope required to issue a personal token through delegation.

## Functions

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
