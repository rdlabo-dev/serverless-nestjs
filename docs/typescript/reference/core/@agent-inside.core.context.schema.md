[**@agent-inside/core**](README.md)

---

# @agent-inside/core/context/schema

## Variables

### storedCheckpoint

```ts
const storedCheckpoint: ZodObject<
  {
    constraints: ZodOptional<ZodArray<ZodString>>;
    summary: ZodString;
    through: ZodString;
  },
  $strict
>;
```

Trusted storage only. The host must match through to an authorized reply.

## Functions

### memorySchemas()

```ts
function memorySchemas(__namedParameters: object): object;
```

Build validators for conversation memory with application-defined ID and text limits.

#### Parameters

| Parameter                         | Type                                                      |
| --------------------------------- | --------------------------------------------------------- |
| `__namedParameters`               | \{ `maxIdLength`: `number`; `maxTextLength`: `number`; \} |
| `__namedParameters.maxIdLength`   | `number`                                                  |
| `__namedParameters.maxTextLength` | `number`                                                  |

#### Returns

`object`

##### checkpoint

```ts
checkpoint: ZodObject<
  {
    summary: ZodString;
    through: ZodString;
  },
  $strip
>;
```

##### memory

```ts
memory: ZodObject<
  {
    batch: ZodOptional<
      ZodObject<
        {
          ids: ZodOptional<ZodArray<ZodString>>;
          through: ZodString;
          turns: ZodArray<ZodString>;
        },
        $strip
      >
    >;
    checkpoint: ZodOptional<
      ZodObject<
        {
          summary: ZodString;
          through: ZodString;
        },
        $strip
      >
    >;
    incomplete: ZodOptional<ZodBoolean>;
    pending: ZodOptional<
      ZodArray<
        ZodObject<
          {
            id: ZodOptional<ZodString>;
            text: ZodString;
          },
          $strip
        >
      >
    >;
  },
  $strip
>;
```

---

### screenStep()

```ts
function screenStep(controls?: readonly object[]): ZodObject<
  {
    action: ZodNullable<ZodLiteral<number>> | ZodNull;
    clarification: ZodOptional<
      ZodEnum<{
        none: 'none';
        yes_no: 'yes_no';
      }>
    >;
    fields: ZodArray<
      ZodObject<
        {
          id: ZodInt | ZodLiteral<number>;
          value: ZodString;
        },
        $strict
      >
    >;
    message: ZodString;
    replyOptions: ZodOptional<ZodArray<ZodString>>;
  },
  $strict
>;
```

Validate a proposed screen operation against the visible controls.

#### Parameters

| Parameter   | Type                | Default value |
| ----------- | ------------------- | ------------- |
| `controls?` | readonly `object`[] | `[]`          |

#### Returns

`ZodObject`\<\{
`action`: `ZodNullable`\<`ZodLiteral`\<`number`\>\> \| `ZodNull`;
`clarification`: `ZodOptional`\<`ZodEnum`\<\{
`none`: `"none"`;
`yes_no`: `"yes_no"`;
\}\>\>;
`fields`: `ZodArray`\<`ZodObject`\<\{
`id`: `ZodInt` \| `ZodLiteral`\<`number`\>;
`value`: `ZodString`;
\}, `$strict`\>\>;
`message`: `ZodString`;
`replyOptions`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>;
\}, `$strict`\>
