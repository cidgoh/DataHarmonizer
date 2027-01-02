# FoodOn_templates

DataHarmonizer schema for the FoodOn organism template tables that drive
`src/ontology/scripts/organism_parts.py` / `run_organism_parts.sh` in
[FoodOntology/foodon](https://github.com/FoodOntology/foodon/tree/master/src/ontology/imports),
plus the `src/templates/robot_meat_cuts.tsv` ROBOT template and the compiled
organism terms (the combined ID mapping tables).

Schema annotations: `application: robot`, `list_delimiter: |`.
Choose **Container** in the template menu to open all tables as tabs.
Double-click a tab to see its name, coding name, description and comments
(Compiled Organism's comments describe Refresh).
`exampleInput/FoodOn_templates_data.json` holds every table in one
DataHarmonizer JSON data file; `exampleInput/FoodOn_<Class>_example.tsv`
holds each table on its own.

## Classes (tabs)

Column titles are the sheet headers exactly, in the sheet's order. Tabs appear
in this order:

| Class | Source |
|---|---|
| Animal | "animals" tab, FoodOn Animal Tables |
| MeatCut | `src/templates/robot_meat_cuts.tsv` (ROBOT template) |
| Seafood | "seafood" tab, FoodOn Animal Tables |
| Plant | "plants" tab, FoodOn Plant Tables |
| Fungi | "fungi" tab, FoodOn Plant Tables |
| AnimalPart | "animal parts" tab, FoodOn Animal Tables |
| SeafoodPart | "seafood parts" tab, FoodOn Animal Tables |
| PlantPart | "plant parts" tab, FoodOn Plant Tables |
| FungusPart | "fungus parts" tab, FoodOn Plant Tables |
| CompiledOrganism | "Compiled Organism": the compiled terms, one ROBOT template for all organism modules (below) |

Organism tabs have no ROBOT directives: each row is an organism that
organism_parts.py expands into many terms. In the parts tabs, the columns after
`Minimum` are organism group columns (species, Alternative_name or ALL, `|`
separated); an organism tab's `template` names one of them.

In ROBOT tables (MeatCut, CompiledOrganism, Label) each slot's `robot`
annotation holds its ROBOT directive, and row 1 of the table (and of the
example files) is the directive row. The plant parts sheet's ROBOT-instruction
row is dropped: a parts tab is not a ROBOT template, and organism_parts.py skips
that row too.

## Compiled Organism: one ROBOT template

CompiledOrganism (formerly the ID mapping tab) combines `imports/animal/resources/id_mapping_table.tsv` and
`imports/plant/resources/id_mapping_table.tsv` (a `module` column says which)
and carries every column of the template organism_parts.py writes, with its
ROBOT directive in row 1.

- `ontology ID` (the FoodOn id, was FOODON_ID) is the first column: required,
  and unique through the class's unique key.
- `Sheet_ID` is the class identifier (LinkML allows one per class): required
  and unique, so DataHarmonizer refuses an edit that would repeat one.
- Filled by Refresh from the organism and parts tabs: parent class, label,
  Equivalence axiom, Subclass axiom, definition, comment, Exact Synonym, Broad
  Synonym, curation status, Alternative Label.
- Curator-owned, kept from the mapping tables: created, contributor, see also,
  the Legacy synonym and comment columns, Database Cross Reference, Editors
  Note, Imported From, Definition Source, image, Image License, Image rights
  Holder.
- Bookkeeping, no directive: module, Sheet_ID, Sheet_Label, FOODON_Label,
  Mapping_Type, Curation Notes, and `generated` (FALSE for a row the current
  tabs no longer produce; its id stays reserved).

Image License and Image rights Holder carry `>A dc:license` and
`>A dc:rightsHolder` respectively; organism_parts.py writes these two
directives in the opposite order to its column headers.

### Refresh

The Compiled Organism class has the annotation `javascript: addRefreshButton`.
DataHarmonizer runs that function from `export.js` (its `javascript` section)
when the tab is created, and it puts a **Refresh** button beside the tab's
name. A schema opened from a file or the Schema Builder gets the button (and the
Export formats below) when its id matches the menu's FoodOn_templates entry.
Refresh runs `organism_parts.js`, a port of organism_parts.py's term
generation, on the Animal, Animal part, Plant and Plant part tabs:

- Animal rows with Compiled ticked take the Animal part rows whose group column
  (named by the row's `template`) lists the species, its Alternative_name or
  ALL; `top` takes every row. Plant rows with Compiled ticked take the Plant
  part row each of their six menu picks names through the menu item's meaning.
  Part rows with DISABLED ticked are never used.
- Each term's Sheet_ID is "<part row ID>-<species>". The Compiled Organism row with the
  same module and Sheet_ID keeps its id and curator columns; its generated
  columns are rewritten and `generated` is set TRUE.
- A term with no row gets a new row with the next free id in the shared range
  FOODON:02020001 to FOODON:02599999 (highest id in use plus one; next
  FOODON:02230499), the time as `created` and the contributor you give.
- Rows a module no longer produces get `generated` FALSE.
- Refresh shows the counts, new ids and any picks it could not compile, and
  asks before writing. Seafood and Fungi have no compile rule yet and are left
  as they are.

On the 2027-01-02 exports the port's output equals organism_parts.py's for
all 2,617 animal and 818 plant terms.

### Export

File > Export offers, from the rows with `generated` TRUE:

- **Compiled Organism as OWL (.ofn)**: OWL Functional Syntax written by
  `lib/utils/robot.js` from the slots' directives (ontology IRI
  `http://purl.obolibrary.org/obo/foodon/imports/organism_parts.owl`).
- **Compiled Organism as ROBOT template (.tsv)**: the same rows as the template ROBOT
  reads (header row, directive row, data), as organism_parts.py writes it.

Both warn first when Compiled Organism doesn't match the organism tabs, and the OWL
export lists any cell it couldn't write. DataHarmonizer's own File > Save as
OWL writes every ROBOT tab (Meat cut and all Compiled Organism rows, generated or not),
so use Export for FoodOn's organism file.

On the 2027-01-02 data the OWL export declares exactly the classes and
properties FoodOn's committed animal_parts.ofn and plant_parts.ofn declare,
and 27,638 of its 27,958 axioms appear in those files; the rest follow the
current sheets (see Curation notes).

## Label: names of outside terms

Class expressions name terms by label ('in taxon' some 'Malus domestica').
ROBOT finds these in foodon-full.owl; the OWL writer finds them in the ROBOT
tabs' own labels and in the **Label** tab (ontology ID, label, type, source,
class). It holds the 216 names that the Compiled Organism and Meat cut
expressions and parent columns need and no tab defines: 7 relations (in taxon,
derives from, has part, has quality, has member, produced by, is specified
output of) and 209 classes (taxa, plant anatomy, qualities and other FoodOn
classes), each looked up in FoodOn's edit file, imports and components. Class
names the tab(s) that use each label: 198 Compiled Organism only, 7 Meat cut
only (beef tenderloin, brisket, curing of food, lard, mincing, side (meat cut),
sweetbread food product), 11 both. Add a row when an OWL save reports a name
that is not found.

## Menus (enums)

All menus from both sheets' Menus tabs: animal and seafood menus (FoodOn Animal
Tables) and plant and fungus menus (FoodOn Plant Tables), plus
`AnimalTemplateMenu` (the animal parts group columns), `LogicMenu`,
`CurationStatusMenu` and `ModuleMenu`.

The sheets show menu hierarchy with leading `. .` runs in each title. Here the
dots are removed: each item's `is_a` is the item named in the Menus tab's parent
column when that item is in the same menu, otherwise the nearest item above it
with less indentation. The parent column is kept as the annotation
`parent_class`, the ALL column as the annotation `all`, the note column as
`comments`. `meaning` is the FoodOn id. Menu picks in the data are written
without dots, `|`-separated.

## Rebuilding

```
python3 scripts/build_foodon_templates.py \
  --dir <folder of sheet exports named "FoodOn Animal Tables - animals.tsv" etc.> \
  --animal-menus <Animal Tables Menus tab>.tsv \
  --plant-menus  <Plant Tables Menu tab>.tsv \
  --meat-cuts    <foodon>/src/templates/robot_meat_cuts.tsv \
  --id-mapping animal=<foodon>/src/ontology/imports/animal/resources/id_mapping_table.tsv \
  --id-mapping plant=<foodon>/src/ontology/imports/plant/resources/id_mapping_table.tsv \
  --labels scripts/labels.tsv \
  --schema schema.yaml --json data.json
python3 -c "import yaml,json; json.dump(yaml.safe_load(open('schema.yaml')), open('schema.json','w'))"
node scripts/refresh_data.mjs schema.json data.json refreshed.json
python3 scripts/build_foodon_templates.py <same options> --data-json refreshed.json \
  --schema schema.yaml --json exampleInput/FoodOn_templates_data.json --examples exampleInput
```

The second pass fills Compiled Organism the way Refresh does. Add
`--id-mapping seafood=...` and `--id-mapping fungus=...` when those modules
have mapping tables.

## Curation notes (2027-01-02 data)

- Not generated: Seafood and Fungi (no compile rule: seafood parts has only the
  Minimum group column and Fungi has no template column; 4 values in a seafood
  parts column with no header were dropped). alpaca and wagyu beef have no
  template (both unticked).
- Older rows: 325 animal and 14 plant Compiled Organism rows are not produced by the
  current tabs (generated FALSE).
- Repeated keys: DataHarmonizer flags these under the Sheet_ID identifier and
  the ontology ID key. 6 plant mapping ids appear twice (FOODON:00005231, 00004261,
  00004260, 03310917, 03305285, 00003628). 16 animal Sheet_IDs appear twice with
  different ids, mostly poultry eggs (e.g. chicken egg white FOODON:02020155 and
  FOODON:02022209); Refresh uses the first, as organism_parts.py does.
- Repeated species: Animals 6, Seafood 33 (and 88 rows with no species),
  Plants 5.
- Misplaced values: the animal mapping row for turkey breast (bone-in, raw),
  FOODON:02022275, has another record spilling into its image columns; Seafood
  has a logic cell "crab food product" and an ID written FOODON_00005670; Fungi
  has an ID cell "Morchella tomentosa".
- "Myrica" labels both FOODON_03414963 and NCBITaxon_3509; ROBOT used the
  FoodOn class, and so does the Label tab.
- For material terms the current sheets give parents such as animal material
  where the committed animal_parts.ofn has narrower ones (bovid material):
  that file came from older data or another script version; organism_parts.py
  doesn't read the Animals tab's material_parent column.
- 63 generated labels differ from their Sheet_Label (e.g. beef food product is
  now cow food product). 119 generated rows have no created date
  (organism_parts.py stamps each run's time; Refresh leaves them blank).
- 18 menu items are indented under another parent than their parent column
  names; the parent column was used.
- Meat cut: 4 raw steak rows (FOODON:02000182, 02000184, 02000186, 02000192)
  end their class expression with an unclosed quote ('raw), and one quotes
  'beef brisket flat half ' with a trailing space; ROBOT reads both, and so does
  the OWL writer. buffalo round (FOODON:02000457) has "\" as its see also.
- File > Save as OWL (all rows) finds 7 labels used by two Compiled Organism
  rows: the six poultry egg whites and winged bean, each also on an older row
  with generated FALSE. Export, which writes generated rows only, doesn't.

## Notes

- `organism_parts.py` reads plant menu picks as ", "-separated titles *with*
  their leading dots; data saved from DataHarmonizer (`|`-separated, no dots)
  needs the script to strip dots and split on `|` before matching.
- This version (0.3.0) was built on 2027-01-02 from exports of the eight
  organism and parts tabs; the two Menus tabs came from the FoodOn repository
  copies (`imports/animal/menu/menus.tsv`, `imports/plant/resources/menus.tsv`).
