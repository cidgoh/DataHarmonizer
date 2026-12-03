# DataHarmonizer Schema Builder — LinkML Meta Coverage

This document compares DataHarmonizer's **Schema Builder** (the `DH_LinkML` template at
`web/templates/schema_editor/schema.yaml`) against the canonical **LinkML meta-schema**
(`https://w3id.org/linkml/meta.yaml`).

The Schema Builder exposes a subset of LinkML features as **directly editable** spreadsheet
columns across its tabs.  A ✓ in a cell means the feature is exposed as an editable column in
that tab.  A ○ means the feature is parsed and honoured by DataHarmonizer at runtime but is
**not** editable through the Schema Builder UI.  A blank cell means the feature is not covered.

The **DH Schema Builder** column therefore answers: *"Can a schema author set this feature by
editing a cell in the Schema Builder spreadsheet?"*  It does **not** measure whether
DataHarmonizer can consume a hand-written YAML file that contains the feature.

---

## Tabs (Schema Objects)

| Abbreviation | DH Schema Builder Tab   | LinkML meta-schema Class |
|---|---|---|
| **Schema**   | Schema                  | `SchemaDefinition`       |
| **Class**    | Class                   | `ClassDefinition`        |
| **Slot**     | Slot                    | `SlotDefinition`         |
| **Enum**     | Enum                    | `EnumDefinition`         |
| **PV**       | Permissible Value       | `PermissibleValue`       |
| **Type**     | *(no tab)*              | `TypeDefinition`         |
| **UK**       | Unique Key              | `UniqueKey`              |
| **Rule**     | Rule *(placeholder)*    | `ClassRule`              |

---

## Coverage Matrix

### Identity & Naming

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `name` | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ | |
| `id` (schema URI) | ✓ | | | | | | | |
| `title` | ✓ | ✓ | ✓ | ✓ | ✓ | | | |
| `aliases` | | | ✓ | | | | | |
| `local_names` | | | | | | | | |

### Documentation & Editorial Metadata

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `description` | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ | |
| `comments` | | | ✓ | | | | | |
| `notes` | | | ✓ | | ✓ | | ✓ | |
| `todos` ¹ | | | ✓ | | | | | |
| `examples` | | | ✓ | | | | | |
| `see_also` | ✓ | ✓ | | | | | | |
| `in_language` | ✓ | | | | | | | |
| `version` | ✓ | ✓ | ✓ | | | | | |

### Semantic URIs & Mappings

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `class_uri` | | ✓ | | | | | | |
| `slot_uri` | | | ✓ | | | | | |
| `enum_uri` | | | | ✓ | | | | |
| `meaning` (PV URI) | | | | | ✓ | | | |
| `exact_mappings` | | | ✓ | | ✓ | | | |
| `broad_mappings` | | | | | ✓ | | | |
| `close_mappings` | | | | | | | | |
| `narrow_mappings` | | | | | | | | |
| `related_mappings` | | | | | | | | |

### Inheritance & Reuse

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `is_a` | | ✓ | | | ✓ ² | | | |
| `inherits` (enum) | | | | ✓ | | | | |
| `mixins` | | | | | ○ ¹⁴ | | | |
| `abstract` | | | | | | | | |
| `mixin` | | | | | | | | |
| `apply_to` | | | | | | | | |
| `union_of` | | | | | | | | |

### Slot Cardinality & Optionality

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `required` | | | ✓ | | | | | |
| `recommended` | | | ✓ | | | | | |
| `multivalued` | | | ✓ | | | | | |
| `minimum_cardinality` | | | ✓ | | | | | |
| `maximum_cardinality` | | | ✓ | | | | | |

### Slot Range & Value Constraints

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `range` | | | ✓ | | | | | |
| `any_of` ³ | | | ○ | | | | | |
| `all_of` ³ | | | ○ | | | | | |
| `exactly_one_of` ³ | | | ○ | | | | | |
| `none_of` ³ | | | ○ | | | | | |
| `minimum_value` | | | ✓ | | | | | |
| `maximum_value` | | | ✓ | | | | | |
| `pattern` | | | ✓ | | | | | |
| `structured_pattern` | | | ✓ | | | | | |
| `equals_expression` | | | ✓ | | | | | |
| `equals_string` | | | | | | | | |
| `equals_number` | | | | | | | | |
| `ifabsent` | | | ✓ | | | | | |
| `implicit_prefix` | | | | | | | | |

### Slot Identity & Key Semantics

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `identifier` | | | ✓ | | | | | |
| `key` | | | | | | | | |
| `designates_type` | | | | | | | | |
| `readonly` | | | | | | | | |

### Slot Presentation & Ordering

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `rank` | | | ✓ | | | | | |
| `slot_group` | | | ✓ | | | | | |
| `inlined` | | | ✓ | | | | | |
| `inlined_as_list` | | | ✓ | | | | | |
| `domain` | | | | | | | | |
| `domain_of` | | | | | | | | |
| `inverse` | | | | | | | | |

### Slot Logical Properties (OWL)

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `symmetric` | | | | | | | | |
| `asymmetric` | | | | | | | | |
| `reflexive` | | | | | | | | |
| `irreflexive` | | | | | | | | |
| `transitive` | | | | | | | | |
| `transitive_form_of` | | | | | | | | |
| `reflexive_in_domain_of` | | | | | | | | |
| `inherited` | | | | | | | | |

### Unit of Measure

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `unit` (UCUM) | | | ✓ | | | | | |

### Class Structure

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `slots` (slot list) | | ○ ⁴ | | | | | | |
| `slot_usage` | | ✓ ⁵ | | | | | | |
| `attributes` | | ✓ ⁵ | | | | | | |
| `tree_root` | | ✓ | | | | | | |
| `classification_rules` | | | | | | | | |
| `subclass_of` | | | | | | | | |
| `rules` | | ○ ⁶ | | | | | | |
| `any_of` (class-level) | | | | | | | | |
| `all_of` (class-level) | | | | | | | | |
| `exactly_one_of` (class-level) | | | | | | | | |
| `none_of` (class-level) | | | | | | | | |

### Unique Keys & Constraints

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `unique_keys` (declaration) | | | | | | | ✓ | |
| `unique_key_slots` | | | | | | | ✓ | |

### Class Rules

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `preconditions` | | | | | | | | ○ ⁶ |
| `postconditions` | | | | | | | | ○ ⁶ |
| `elseconditions` | | | | | | | | ○ ⁶ |
| `bidirectional` | | | | | | | | |
| `open_world` | | | | | | | | |

### Enum Permissible Values

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `permissible_values` | | | | ○ ⁷ | ✓ | | | |
| `is_a` (PV hierarchy) | | | | | ✓ ² | | | |

### Enum External Vocabulary (EnumSource / ReachableFrom)

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `reachable_from` / source ontology URI | | | | ✓ ⁸ | | | | |
| `source_nodes` (branch root terms) | | | | ✓ ⁸ | | | | |
| include / exclude criteria | | | | ✓ ⁸ | | | | |
| `is_direct` (direct download flag) | | | | ✓ ⁸ | | | | |
| `include_self` | | | | ✓ ⁸ | | | | |
| `relationship_types` | | | | ✓ ⁸ | | | | |
| `code_set_tag` | | | | | | | | |
| `code_set_version` | | | | | | | | |
| `pv_formula` | | | | | | | | |
| `matches` | | | | | | | | |

### Schema-Level Metadata

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `imports` | ✓ | | | | | | | |
| `prefixes` | ✓ ⁹ | | | | | | | |
| `default_prefix` | ✓ | | | | | | | |
| `default_range` | | | | | | | | |
| `default_uri_prefix` | | | | | | | | |
| `subsets` | | | | | | | | |
| `types` | ○ ¹⁰ | | | | | | | |
| `settings` | ✓ ¹¹ | | | | | | | |
| `annotations` | ✓ ¹² | ✓ ¹² | ✓ ¹² | | | | | |
| `extensions` | ✓ ¹³ | | | | | | | |

### TypeDefinition

| Feature | Schema | Class | Slot | Enum | PV | Type | UK | Rule |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `typeof` | | | | | | | | |
| `base` | | | | | | | | |
| `uri` (xsd type mapping) | | | | | | | | |
| `repr` | | | | | | | | |
| `union_of` (type-level) | | | | | | | | |
| `pattern` (type-level) | | | | | | | | |
| `minimum_value` (type-level) | | | | | | | | |
| `maximum_value` (type-level) | | | | | | | | |

---

## Column Key

| Symbol | Meaning |
|---|---|
| **✓** | Feature is exposed as a **directly editable** column in the named DH Schema Builder tab. |
| **○** | Feature is **parsed and honoured** by DataHarmonizer at runtime, but cannot be directly edited through the Schema Builder spreadsheet UI. |
| *(blank)* | Feature is **not supported** — DataHarmonizer neither reads nor writes this feature. |

---

## Footnotes

1. **`todos`** — In the Schema Builder the `todos` slot is repurposed for DH-specific *conditional
   constraints* (e.g. `<={today}` or `<={other_field}`).  The underlying YAML field is `todos`,
   but its semantics differ from the LinkML editorial "work in progress" list.

2. **`is_a` on PermissibleValue** — Exposed as "Parent Code" in the Permissible Value tab.  Used
   to build an in-enumeration hierarchy of parent/child codes.

3. **`any_of` / `all_of` / `exactly_one_of` / `none_of` on SlotDefinition** — All four LinkML
   boolean constraint operators are parsed and enforced by the DH validator at runtime
   (`Validator.js`).  The Slot `range` field in the Schema Builder accepts multiple values and
   serialises them as `any_of: [{range: X}, {range: Y}]`, so `any_of` is indirectly editable
   through the UI; the other three operators require hand-authored YAML.  Set semantics applied:
   `any_of` passes if at least one sub-constraint passes; `all_of` requires all to pass;
   `exactly_one_of` requires exactly one to pass; `none_of` requires none to pass.  Shared
   limitation: when a slot has no direct `range` and relies solely on one of these operators,
   the numeric/date type for range checks is inferred from the first listed sub-slot's range.

4. **`slots` list on ClassDefinition** — Managed implicitly: when a Slot row's `class_id` matches
   a class, DH assembles `slots`, `slot_usage`, and `attributes` on export.  There is no Class-tab
   column for directly editing the `slots` list.

5. **`slot_usage` / `attributes`** — Both are created via the Slot tab by setting `slot_type` to
   `slot_usage` or `attribute` and providing a `class_id`.

6. **`rules` / ClassRule** — The Rule tab is a **placeholder** in the current Schema Builder: no
   slot columns are defined and no data can be entered.  DH does parse and enforce rule
   `preconditions`, `postconditions`, and `elseconditions` from hand-authored YAML at runtime to
   drive conditional validation logic, but the tab itself is not yet functional.  Rules with
   `deactivated: true` are skipped; `bidirectional` and `open_world` flags are not checked.

7. **`permissible_values` on EnumDefinition** — Individual permissible values are managed in the
   separate **Permissible Value** tab.  The Enum tab itself has no inline column for PV entries.

8. **EnumSource tab** — Covers the LinkML `reachable_from` / `include` / `exclude` constructs for
   dynamically sourcing enum terms from external ontologies.  The DH `EnumSource` representation
   is a DH-specific abstraction and does not map 1-to-1 to the LinkML spec fields.

9. **`prefixes`** — Managed via the separate **Prefix** tab.

10. **`types`** — Custom type definitions (e.g. `WhitespaceMinimizedString`) live in the schema
    YAML's `types:` block but have no dedicated Schema Builder tab.  Existing types appear as
    selectable options in the Slot `range` dropdown but cannot be created or modified through the
    Schema Builder.

11. **`settings`** — Named regular-expression patterns for use in `structured_pattern` expressions;
    managed via the **Setting** tab.

12. **`annotations`** — Key-value schema annotations (such as `application`, `foreign_key`,
    `delimiter`) are managed via the **Annotation** tab, which covers `schema`, `class`, and
    `slot` annotation types.  Enum and PermissibleValue annotations are not yet exposed.

13. **`extensions`** — Locale translation strings and other extension data are managed via the
    **Extension** tab.

14. **`mixins` on PermissibleValue** — DH actively resolves PV `mixins` at runtime: a PV's
    display label inherits titles from each listed mixin parent, and the duplicate-label suffix
    logic in `DataHarmonizer.js` merges both `is_a` and `mixins` parents (`DataHarmonizer.js`
    lines 3210–3254; `AppContext.js` line 891).  However, the Schema Builder's Permissible Value
    tab has no `mixins` column — the field must be authored by hand in the schema YAML.

---

## Summary

Of approximately 95 distinct LinkML meta-schema features surveyed, the DH Schema Builder directly
exposes roughly **50** as editable fields, covering the most commonly needed features for building
data-collection schemas.

**Well-covered areas:**

- Core slot attributes: `range`, `required`, `recommended`, `multivalued`, `identifier`,
  `minimum_value`, `maximum_value`, `pattern`, `structured_pattern`, `equals_expression`,
  `ifabsent`, `rank`, `slot_group`, `inlined`
- Semantic URIs: `class_uri`, `slot_uri`, `enum_uri`, `meaning`
- Mappings: `exact_mappings`, `broad_mappings`
- Enum hierarchies: `is_a` (PV), `inherits` (enum)
- External ontology sourcing: via EnumSource tab
- Schema infrastructure: `prefixes`, `settings`, `annotations`, `extensions`, `imports`
- Unique keys and class identity (`tree_root`, `identifier`)

**Not yet editable in the Schema Builder:**

- Inheritance: `mixins` (parsed for PV at runtime — not editable in Schema Builder), `abstract`, `mixin` (class-level), `union_of`, `apply_to`
- OWL slot properties: `symmetric`, `asymmetric`, `transitive`, `reflexive`, `irreflexive`, …
- Advanced boolean constraints at slot level (`all_of`, `exactly_one_of`, `none_of`) — runtime-validated (○) but not editable in the Schema Builder; class-level boolean constraints (`any_of`, `all_of`, `exactly_one_of`, `none_of` on `ClassDefinition`) remain unsupported
- Class rules (`ClassRule`): `preconditions`, `postconditions`, `elseconditions` — runtime-parsed and enforced (○) but the Rule tab is a placeholder with no editable columns
- TypeDefinition editing
- Schema subsets
- `default_range`, `default_uri_prefix`
- Slot properties: `domain`, `inverse`, `readonly`, `designates_type`, `key`
- Enum dynamic sourcing: `pv_formula`, `matches`, `code_set_tag`, `code_set_version`
