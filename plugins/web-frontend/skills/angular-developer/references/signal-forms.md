# Signal Forms

Signal Forms are recommended for new forms when the target Angular version supports them. They provide a reactive, type-safe, and model-driven way to manage form state using Angular Signals.

When using Signal Forms, never use `undefined` as a field value (fields set to `undefined` are dropped from the field tree). Text controls (`<input type=text>`, `<textarea>`) don't accept `null`, so use `''` for empty text. `null` is fine for empty optional non-text fields such as numbers, dates or selects.

## Imports

You can import the following from `@angular/forms/signals`:

```ts
import {
  form,
  FormField,
  submit,
  // Rules for field state
  disabled,
  hidden,
  readonly,
  debounce,
  // Schema helpers
  applyWhen,
  applyEach,
  schema,
  // Custom validation
  validate,
  validateHttp,
  validateStandardSchema,
  // Metadata
  metadata,
} from '@angular/forms/signals';
```

## Creating a Form

Use the `form()` function with a Signal model. The structure of the form is derived directly from the model.

```ts
import {Component, signal} from '@angular/core';
import {form, FormField} from '@angular/forms/signals';

@Component({
  // ...
  imports: [FormField],
})
export class Example {
  // 1. Define your model with initial values (avoid undefined)
  userModel = signal({
    name: '', // Text inputs: use '' for empty, never null or undefined
    email: '',
    age: null as number | null, // Empty optional number: null is allowed (undefined is not)
    address: {
      street: '',
      city: '',
    },
    hobbies: [] as string[], // Use [] for arrays, NOT null
  });

  // WRONG - DO NOT DO THIS:
  // badModel = signal({
  //   name: null,      // ERROR: text inputs don't accept null, use '' instead
  //   age: undefined,  // ERROR: undefined fields are dropped, use null instead
  //   items: null      // ERROR: use [] instead
  // });

  // 2. Create the form
  userForm = form(this.userModel);
}
```

## Validation

Import validators from `@angular/forms/signals`.

```ts
import {required, email, min, max, minLength, maxLength, pattern} from '@angular/forms/signals';
```

Use them in the schema function passed to `form()`:

```ts
userForm = form(this.userModel, (schemaPath) => {
  // Required
  required(schemaPath.name, {message: 'Name is required'});

  // Conditional required.
  required(schemaPath.name, {
    when({valueOf}) {
      return (valueOf(schemaPath.age) ?? 0) > 10;
    },
  });
  // when is a config option on required(), the standard validators (email/min/max/minLength/maxLength/pattern, v22+), validateAsync(), validateHttp(), disabled(), hidden(), readonly(). In v21 only required() takes it.

  // Email
  email(schemaPath.email, {message: 'Invalid email'});

  // Min/Max for numbers
  min(schemaPath.age, 18);
  max(schemaPath.age, 100);

  // MinLength/MaxLength for strings/arrays
  minLength(schemaPath.password, 8);
  maxLength(schemaPath.description, 500);

  // Pattern (Regex)
  pattern(schemaPath.zipCode, /^\d{5}$/);
});
```

## FieldState vs FormField: The Parental Requirement

It's important to understand the difference between **FormField** (the structure) and **FieldState** (the actual data/signals).

**RULE**: You must **CALL** a field as a function to access its state signals (valid, touched, dirty, hidden, etc.).

```ts
// f is a FormField (structural)
const f = form(signal({cat: {name: 'pirojok-the-cat', age: 5}}));

f.cat.name; // FormField: You can't get flags from here!
f.cat.name.touched(); // ERROR: touched() does not exist on FormField

f.cat.name(); // FieldState: Calling it gives you access to signals
f.cat.name().touched(); // VALID: Accessing the signal
f.cat().name.touched(); // ERROR: f.cat() is state, it doesn't have children!
```

Similarly in a template:

```html
<!-- WRONG: Property 'hidden' does not exist on type 'FormField' -->
@if (bookingForm.hotelDetails.hidden()) { ... }

<!-- RIGHT: Call it first -->
@if (bookingForm.hotelDetails().hidden()) { ... }
```

## Disabled / Readonly / Hidden

Control field status using rules in the schema.

```ts
import {disabled, readonly, hidden} from '@angular/forms/signals';

userForm = form(this.userModel, (schemaPath) => {
  // Conditionally disabled
  disabled(schemaPath.password, {when: ({valueOf}) => !valueOf(schemaPath.createAccount)});

  // Conditionally hidden (does NOT remove from model, just marks as hidden)
  hidden(schemaPath.shippingAddress, {when: ({valueOf}) => valueOf(schemaPath.sameAsBilling)});

  // Readonly
  readonly(schemaPath.username);
});
```

## Binding

Import `FormField` and use the `[formField]` directive.

```ts
import {FormField} from '@angular/forms/signals';
```

All props on state, such as `disabled`, `hidden`, `readonly` and `name` are bound automatically.
Do _NOT_ bind the `name` field.

**CRITICAL: FORBIDDEN ATTRIBUTES**
When using `[formField]`, you MUST NOT set the following attributes in the template (either static or bound):

- `min`, `max` (Use validators in the schema instead)
- `value`, `[value]`, `[attr.value]` (Already handled by `[formField]`)
- `[attr.min]`, `[attr.max]`
- `[disabled]`, `[readonly]` (Already handled by `[formField]`)

Do NOT do this: `<input min="1" [formField]>` or `<input [value]="val" [formField]>`.

```html
<!-- Input -->
<input [formField]="userForm.name" />

<!-- Checkbox -->
<input type="checkbox" [formField]="userForm.isAdmin" />

<!-- Select -->
<select [formField]="userForm.country">
  <option value="us">US</option>
</select>

<!-- userForm.name can NOT be nullable, because input does not accept null-->
<input [formField]="userForm.name" />
```

## Reactive Forms

**Do NOT import** `FormControl`, `FormGroup`, `FormArray`, or `FormBuilder` from `@angular/forms`. Signal Forms replace these concepts entirely.
Signal forms does NOT have a builder.

## Accessing State

Each field in the form is a function that returns its state.

```ts
// Access the field by calling it
const emailState = this.userForm.email();

// Value (WritableSignal)
const value = this.userForm().value();

// Validation State (Signals)
const isValid = this.userForm().valid();
const isInvalid = this.userForm().invalid();
const errors = this.userForm().errors(); // Array of errors
const isPending = this.userForm().pending(); // Async validation pending

// Interaction State (Signals)
const isTouched = this.userForm().touched();
const isDirty = this.userForm().dirty();

// Availability State (Signals)
const isDisabled = this.userForm().disabled();
const isHidden = this.userForm().hidden();
const isReadonly = this.userForm().readonly();
```

IMPORTANT!: Make sure to call the field to get it state.

```ts
form().invalid()
form.field().dirty()
form.field.subfield().touched()
form.a.b.c.d().value()
form.address.ssn().pending()
form().reset()

// The only exception is length:
form.children.length
form.length // NOTE: no parenthesis!
form.client.addresses.length  // No "()"

@for (income of form.addresses; track $index) {/**/}
```

## Submitting

Use the `submit()` function. It automatically marks all fields as touched before running the action.

**CRITICAL**: The callback to `submit()` MUST be `async` and MUST return a Promise.

`submit()` also accepts an options object (`submit(form, { action: async (f) => { ... } })`). Either way it returns `Promise<boolean>`, and while a submit is still running, another call returns `false` without running the action. The action can return server errors (`[{ fieldTree, kind: 'server', message }]`) or `undefined`.

```ts
import { submit } from '@angular/forms/signals';

// CORRECT - async callback
onSubmit() {
  submit(this.userForm, async () => {
    // This only runs if the form is valid
    await this.apiService.save(this.userModel());
    console.log('Saved!');
  });
}

// WRONG - missing async keyword
onSubmit() {
  submit(this.userForm, () => {  // ERROR: must be async
    console.log('Saved!');
  });
}
```

## Handling Errors

`field().errors()` returns the errors array of ValidationError:

```ts
interface ValidationError {
  readonly kind: string;
  readonly message?: string;
}
```

Do _NOT_ return null from validators.
When there are no errors, return undefined

Rule context, paths inside rules, arrays and nested `@for`, the submit button, async and resource validation, and conditional validation: [signal-forms-advanced.md](signal-forms-advanced.md). A complete multi-section form: [signal-forms-example.md](signal-forms-example.md).

## Common Pitfalls (DO NOT DO THESE)

| Error Scenario         | WRONG (Common Mistake)                        | RIGHT (Correct Way)                                         |
| :--------------------- | :-------------------------------------------- | :---------------------------------------------------------- |
| **Accessing Flags**    | `form.field.valid()`                          | `form.field().valid()`                                      |
| **Accessing value**    | `form.field.value()`                          | `form.field().value()`                                      |
| **Setting value**      | `form.field.set(x)`                           | Update model signal: `this.model.update(...)`               |
| **Form root flags**    | `form.invalid()`                              | `form().invalid()`                                          |
| **Double-calling**     | `form.field()()`                              | `form.field().value()`                                      |
| **Rules Context**      | `({ touched }) => touched()`                  | `({ state }) => state.touched()`                            |
| **Calling Paths**      | `applyWhen(p.foo, () => p.foo() === 'x')`     | `applyWhen(p.foo, ({ valueOf }) => valueOf(p.foo) === 'x')` |
| **applyWhen args**     | `applyWhen(condition, () => {...})`           | `applyWhen(path, condition, schemaFn)` - needs 3 args       |
| **Array length**       | `form.items().length`                         | `form.items.length` (structural)                            |
| **Multi-select array** | `<select [formField]="form.tags">` (string[]) | One boolean field per option, or a custom `FormValueControl<string[]>` |
| **readonly attribute** | `<input readonly [formField]>`                | Use `readonly()` rule in schema                             |
| **min/max attributes** | `<input min="1" max="10">`                    | Use `min()` and `max()` rules in schema                     |
| **value binding**      | `<input [value]="val">`                       | Do NOT use `[value]` with `[formField]`                     |
| **when option (v21)**  | `pattern(p.x, /.../, {when: ...})` in v21     | v22+: `pattern(p.x, /.../, {when: ...})` is valid; v21: wrap in `applyWhen()` |
| **Submit callback**    | `submit(form, () => { ... })`                 | `submit(form, async () => { ... })`                         |
| **Async params**       | `params: s.field`                             | `params: ({ value }) => value()`                            |
| **Async onError**      | Omitting `onError`                            | `onError` is REQUIRED in `validateAsync`                    |
| **resource() API**     | `request: signal`                             | `params: signal`                                            |
| **applyEach args**     | `applyEach(s.items, (item, index) => ...)`    | `applyEach(s.items, (item) => ...)`                         |
| **Nested @for**        | `$parent.$index`                              | Use `let outerIndex = $index`                               |
| **FormState import**   | `import { FormState }`                        | `FormState` does not exist, use `FieldState`                |
| **Null in model**      | `signal({ name: null })` (text input)         | `signal({ name: '' })`; `null` only for non-text fields     |
| **Validate syntax**    | `validate(s.field, { value } => ...)`         | `validate(s.field, ({ value }) => ...)`                     |
| **Checkbox Array**     | `[formField]="form.tags"` (string[])          | Checkboxes ONLY bind to `boolean`                           |

## Recovering from Build Errors

If you encounter build errors, here are the most common fixes:

### `Property 'value' does not exist on type 'FieldTree'`

**Problem**: Accessing `.value()` directly on a field without calling it first.

```ts
// WRONG
const val = this.form.field.value();
// RIGHT
const val = this.form.field().value();
```

### `Property 'set' does not exist on type 'FieldTree'`

**Problem**: Trying to set values on the form tree. Signal Forms are model-driven.

```ts
// WRONG
this.form.address.street.set('Main St');
// RIGHT - update the model signal instead
this.model.update((m) => ({...m, address: {...m.address, street: 'Main St'}}));
```

### `Type 'string[]' is not assignable to type 'string'`

**Problem**: Binding `[formField]` to an array field with a single-value `<select>`.

```html
<!-- WRONG - assignees is string[], select expects string -->
<select [formField]="form.assignees">
  ...
</select>

<!-- RIGHT - <select multiple> is not supported by [formField].
     Model one boolean per option and bind checkboxes, or use a custom FormValueControl<string[]>.
     Remodelled: assignees: { us: boolean; eu: boolean } -->
<input type="checkbox" [formField]="form.assignees.us" /> US
<input type="checkbox" [formField]="form.assignees.eu" /> EU
```
