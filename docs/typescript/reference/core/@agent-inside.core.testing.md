[**@agent-inside/core**](README.md)

---

# @agent-inside/core/testing

## Interfaces

### StoreTestOptions

Configure the thread store contract tests.

#### Properties

##### requireLock?

```ts
readonly requireLock?: boolean;
```

Require `withLock` to be implemented (recommended for multi-worker stores).

## Type Aliases

### BudgetStoreFactory

```ts
type BudgetStoreFactory = () => BudgetStore | Promise<BudgetStore>;
```

Create a budget store for contract testing.

#### Returns

\| [`BudgetStore`](@agent-inside.core.md#budgetstore)
\| `Promise`\<[`BudgetStore`](@agent-inside.core.md#budgetstore)\>

---

### ThreadStoreFactory

```ts
type ThreadStoreFactory = () => ThreadStore | Promise<ThreadStore>;
```

Create a thread store for contract testing.

#### Returns

\| [`ThreadStore`](@agent-inside.core.md#threadstore)
\| `Promise`\<[`ThreadStore`](@agent-inside.core.md#threadstore)\>

## Functions

### testBudgetStore()

```ts
function testBudgetStore(storeOrFactory: BudgetStore | BudgetStoreFactory): Promise<void>;
```

Verify that a custom `BudgetStore` satisfies Agent Inside's transactional
update, key-isolation, concurrency, and monthly-budget settlement contracts.

#### Parameters

| Parameter        | Type                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `storeOrFactory` | \| [`BudgetStore`](@agent-inside.core.md#budgetstore) \| [`BudgetStoreFactory`](#budgetstorefactory) |

#### Returns

`Promise`\<`void`\>

---

### testThreadStore()

```ts
function testThreadStore(storeOrFactory: ThreadStore | ThreadStoreFactory, options?: StoreTestOptions): Promise<void>;
```

Verify that a custom `ThreadStore` satisfies Agent Inside's persistence,
key-isolation, locking, and approval/idempotency contracts.

#### Parameters

| Parameter        | Type                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `storeOrFactory` | \| [`ThreadStore`](@agent-inside.core.md#threadstore) \| [`ThreadStoreFactory`](#threadstorefactory) |
| `options?`       | [`StoreTestOptions`](#storetestoptions)                                                              |

#### Returns

`Promise`\<`void`\>
