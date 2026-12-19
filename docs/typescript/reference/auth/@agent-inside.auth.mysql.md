[**@agent-inside/auth**](README.md)

---

# @agent-inside/auth/mysql

## Interfaces

### MysqlWorkspaceOptions

Pass a parameterizing SQL tag, a trusted table identifier and a primary connection.
Execute returns the mysql2 result tuple.

#### Type Parameters

| Type Parameter                            |
| ----------------------------------------- |
| <a id="type-parameter-q"></a> `Q`         |
| <a id="type-parameter-table"></a> `Table` |

#### Properties

##### execute

```ts
execute: Execute<Q>;
```

Run a statement on the primary connection and return the mysql2 result tuple.

##### table

```ts
table: Table;
```

##### tokenHistoryMs?

```ts
tokenHistoryMs?: number;
```

Opt in to usage timestamps and a bounded reissue window for personal tokens.

#### Methods

##### sql()

```ts
sql(parts: TemplateStringsArray, ...values: (string | number | Table)[]): Q;
```

Build a parameterized query from a tagged template.

###### Parameters

| Parameter   | Type                                |
| ----------- | ----------------------------------- |
| `parts`     | `TemplateStringsArray`              |
| ...`values` | (`string` \| `number` \| `Table`)[] |

###### Returns

`Q`

##### transaction()

```ts
transaction<T>(work: (execute: Execute<Q>) => Promise<T>): Promise<T>;
```

Execute the callback in a database transaction.

###### Type Parameters

| Type Parameter                    |
| --------------------------------- |
| <a id="type-parameter-t"></a> `T` |

###### Parameters

| Parameter | Type                                              |
| --------- | ------------------------------------------------- |
| `work`    | (`execute`: `Execute`\<`Q`\>) => `Promise`\<`T`\> |

###### Returns

`Promise`\<`T`\>

## Functions

### createMysqlWorkspaceStore()

```ts
function createMysqlWorkspaceStore<Q, Table>(__namedParameters: MysqlWorkspaceOptions<Q, Table>): WorkspaceStore;
```

MySQL 8 workspace records. Both record_key and id must be unique.

#### Type Parameters

| Type Parameter                              |
| ------------------------------------------- |
| <a id="type-parameter-q-1"></a> `Q`         |
| <a id="type-parameter-table-1"></a> `Table` |

#### Parameters

| Parameter           | Type                                                              |
| ------------------- | ----------------------------------------------------------------- |
| `__namedParameters` | [`MysqlWorkspaceOptions`](#mysqlworkspaceoptions)\<`Q`, `Table`\> |

#### Returns

[`WorkspaceStore`](@agent-inside.auth.workspace.md#workspacestore)
