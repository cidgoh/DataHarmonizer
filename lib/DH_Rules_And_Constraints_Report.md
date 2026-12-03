# DataHarmonizer — Rules and Value Constraints Report

This report covers DataHarmonizer's (DH) runtime support for LinkML `rules` (ClassRule
preconditions/postconditions) and the related constraint fields `minimum_value`,
`maximum_value`, `minimum_cardinality`, and `maximum_cardinality`.

---

## 1. LinkML `rules` (ClassRule)

### 1.1 Are rules read and enforced?

**Yes.** When a `schema.yaml` file is loaded that contains `rules:` on a class, DH reads
those rules at runtime and enforces them during full-sheet validation and per-row
revalidation triggered by cell edits.

The implementation is in `lib/Validator.js` (lines 484–534, 589–614).  For each row:

1. All `preconditions.slot_conditions` are evaluated as validators.
2. If **all** preconditions pass (each validator returns no error), the
   `postconditions.slot_conditions` are enforced.
3. If any precondition fails, the `elseconditions.slot_conditions` are enforced instead
   (if present).
4. Rules with `deactivated: true` are skipped entirely.

Each `slot_condition` within a `ClassExpression` is passed through the same
`getValidatorForSlot()` function used for ordinary per-column validation, so the full
range of per-slot constraint checking is available inside rule conditions.

---

### 1.2 What can a rule precondition test?

A precondition `slot_condition` for a named field can test:

| Mechanism | LinkML slot_condition attribute | Example |
|---|---|---|
| Field has a specific menu choice | `equals_string: "SomeValue"` | fire when `host_disease == "COVID-19"` |
| Field has a specific number | `equals_number: 42` | fire when `passage_number == 0` |
| Field is non-empty | `value_presence: PRESENT` | fire when any value is present |
| Field is empty | `value_presence: ABSENT` | fire when field is blank |
| Field value ≥ N | `minimum_value: N` | fire when numeric field is in range |
| Field value matches regex | `pattern: "^GENEPIO"` | fire when CURIE prefix is present |
| Field value is from an enum subset | `range: SomeEnum` | fire when value is a valid menu choice |
| Any of several sub-conditions | `any_of: [...]` | OR logic across sub-conditions |

**Menu selection as a precondition** is fully supported.  To fire a rule when field
`host_disease` is set to `"COVID-19"`, write:

```yaml
preconditions:
  slot_conditions:
    host_disease:
      name: host_disease
      equals_string: "COVID-19"
```

If the slot condition does not specify its own `range`, the validator automatically
inherits the range from the full slot definition (Validator.js line 721–724), so enum
membership is checked implicitly.

---

### 1.3 What can a rule postcondition (or elsecondition) enforce?

A postcondition `slot_condition` for a named field can enforce the same constraint set
listed above.  Practically, the most useful are:

| Goal | LinkML slot_condition attribute |
|---|---|
| Make another field **required** | `required: true` |
| Make another field **forbidden** (must be blank) | `value_presence: ABSENT` |
| Require another field to be **non-empty** | `value_presence: PRESENT` |
| Restrict another field to a **specific value** | `equals_string: "X"` |
| Set a **numeric range** on another field | `minimum_value: N` / `maximum_value: N` |
| Set a **date range** on another field | `minimum_value: "2020-01-01"` (or `{today}`) |
| Restrict another field to a **specific enum** | `range: NarrowEnum` |

So all of the following scenarios are expressible as LinkML rules and enforced by DH:

- **Menu → required**: if `specimen_type == "Blood"` then `blood_volume` is required.
- **Menu → optional/absent**: if `no_collection == "True"` then `collection_date` must be blank.
- **Menu → specific date/numeric value or range**: if `age_category == "Neonate"` then `age_in_days <= 28`.
- **Menu → menu restriction**: if `host == "Human"` then `host_common_name` must be a valid value from `HumanNameMenu`.
- **Date → date constraint**: if `symptom_onset_date` is present then `specimen_collection_date >= symptom_onset_date`.

---

### 1.4 Limitations of rule support

- **Only `slot_conditions` on a flat `ClassExpression` are supported** in the
  `preconditions`/`postconditions`/`elseconditions`.  Nested boolean expressions
  (e.g. `any_of` at the ClassExpression level, not inside a slot_condition) are not
  wired into `#buildSlotConditionGettersAndValidators()`.
- **No UI feedback specifies which rule was violated** — the user sees the same red-cell
  error styling as an ordinary validation failure.
- **`elseconditions`** are enforced (the code path exists), but they are uncommon in
  practice.
- **`bidirectional`** and **`open_world`** rule flags are not checked.

---

### 1.5 Schema Builder round-trip — RULES ARE SILENTLY DROPPED (DATA LOSS BUG)

This is the critical issue.

The Schema Builder's YAML export function (`SchemaEditor.js`, the `switch (tab_name)`
block starting at line 6779) handles these tab names:

```
Schema | Prefix | Class | UniqueKey | Slot / ClassSlot |
Annotation | Enum | PermissibleValue | Setting | Extension | EnumSource
```

There is **no `case 'Rule':`**.

When a schema that contains `rules:` entries on a class is loaded into DH and then
saved back out through the Schema Builder, **all rules are silently omitted from the
saved YAML**.  There is no warning, no prompt, and no indication that rules were
present.

**Consequence:** Any schema that depends on rules for conditional validation is
irreversibly damaged if edited and saved through the Schema Builder.  This is a lossy
round-trip bug.

The Rule tab itself is also a placeholder — the class definition in `schema.yaml` has
a name and description but no `slots` or `slot_usage` entries, so no rows can be
entered or displayed.

**Recommended fix:** At a minimum, the YAML exporter should detect when the loaded
schema has `rules` entries on any class and either (a) pass them through to the saved
YAML unchanged (round-trip preservation), or (b) emit a warning that rules were present
but could not be saved.  Full editing support would require completing the Rule tab
with appropriate slot columns.

---

## 2. `minimum_value` and `maximum_value`

### 2.1 Support summary

| Aspect | Status |
|---|---|
| Read from YAML | ✓ |
| Enforced at validation | ✓ |
| Editable in Schema Builder | ✓ (Slot tab) |
| Saved on export | ✓ (included in `copyAttributes` list) |

### 2.2 Supported types

Both fields work for **numeric** and **date/datetime** slot types.  LinkML technically
restricts these to numeric types, but DH extends the check to dates (Validator.js line
234–251).

The special value **`{today}`** is supported: `maximum_value: "{today}"` enforces that
a date field cannot be in the future.

### 2.3 `todos` as a DH extension for dynamic date constraints

Because LinkML did not historically support `minimum_value`/`maximum_value` on date
slots, DH introduced a convention of storing these in the `todos` field:

```yaml
todos:
  - ">={2020-01-01}"          # static minimum date
  - "<={today}"               # maximum = today
  - ">={symptom_onset_date}"  # minimum = value of another field
  - "<={collection_date}"     # maximum = value of another field
```

Validator.js (lines 48–126) parses these at runtime and injects them into the slot's
`minimum_value`/`maximum_value` before validating.  The cross-field variants
(`>={other_field}` and `<={other_field}`) use `{}` braces around the slot name and
are supported for both date and numeric fields.

This `todos` mechanism is editable and round-trips correctly through the Schema Builder
(SchemaEditor.js line 6885 converts the delimited string back to an array on save).

### 2.4 `any_of` and min/max nesting

When a slot's `range` field contains multiple values (e.g. `integer;NullValueMenu`),
the Schema Builder serialises them as `any_of: [{range: integer}, {range: NullValueMenu}]`.
The `minimum_value` and `maximum_value` values are automatically moved into the numeric
`any_of` entry at export time (SchemaEditor.js lines 6875–6879).

---

## 3. `minimum_cardinality` and `maximum_cardinality`

### 3.1 Support summary

| Aspect | Status |
|---|---|
| Read from YAML | ✓ |
| Enforced at validation | ✓ |
| Editable in Schema Builder | ✓ (Slot tab) |
| Saved on export | ✓ (included in `copyAttributes` list) |

### 3.2 Behaviour

These constraints apply only to slots where `multivalued: true`.  Validation splits the
cell value on the configured delimiter (`;` or `|`) and counts the parts:

- `minimum_cardinality: 2` → error "Too few entries" if fewer than 2 values are present.
- `maximum_cardinality: 5` → error "Too many entries" if more than 5 values are present.

An empty cell passes both checks (the empty-string case is caught by `required` / blank
handling before cardinality is checked).

### 3.3 Interaction with SQLite export

When DH saves a multivalued field to SQLite, the values are stored as a JSON array
(e.g. `'["a","b","c"]'`) and a `CHECK (json_valid(...) AND json_type(...) = 'array')`
constraint is applied to the column.  Cardinality min/max are **not** expressed in the
SQLite DDL — they are enforced only within DH's JavaScript validator.

---

## 4. Summary Table

| Feature | Read | Enforce | Schema Builder edit | Save/round-trip | Notes |
|---|:---:|:---:|:---:|:---:|---|
| `rules` preconditions | ✓ | ✓ | — placeholder tab | **✗ DROPPED** | Lossy — see §1.5 |
| `rules` postconditions | ✓ | ✓ | — | **✗ DROPPED** | |
| `rules` elseconditions | ✓ | ✓ | — | **✗ DROPPED** | |
| `rules.deactivated` | ✓ | ✓ | — | **✗ DROPPED** | |
| `minimum_value` | ✓ | ✓ | ✓ | ✓ | Numeric & date; `{today}` supported |
| `maximum_value` | ✓ | ✓ | ✓ | ✓ | Numeric & date; `{today}` supported |
| `todos` (date/cross-field) | ✓ | ✓ | ✓ | ✓ | DH extension; `>={field}` / `<={field}` |
| `minimum_cardinality` | ✓ | ✓ | ✓ | ✓ | Multivalued fields only |
| `maximum_cardinality` | ✓ | ✓ | ✓ | ✓ | Multivalued fields only |
| `equals_string` / `equals_number` | ✓ | ✓ | — | ✓ ¹ | Usable in rule slot_conditions |
| `value_presence` (PRESENT/ABSENT) | ✓ | ✓ | — | ✓ ¹ | Usable in rule slot_conditions |

¹ These attributes are preserved when present in a hand-authored schema YAML slot
definition, but are not exposed as editable columns in the Schema Builder.

---

## 5. Recommended Actions

1. **Fix rule round-tripping (high priority):** Add rule passthrough in
   `SchemaEditor.js` — when the loaded schema has `rules` on a class and no Rule-tab
   rows exist for that class, copy the original `rules` array verbatim into the saved
   YAML. This prevents silent data loss without requiring a complete Rule-tab UI.

2. **Complete the Rule tab (future work):** The Rule tab class definition in
   `web/templates/schema_editor/schema.yaml` needs slots for at minimum:
   `class_id`, `name`, `preconditions` (slot_conditions), `postconditions`
   (slot_conditions), `elseconditions`, and `deactivated`.

3. **Update `DH_LinkML_Meta_Coverage.md`:** The `rules` row should note the runtime
   support with ○ and the round-trip drop bug.
