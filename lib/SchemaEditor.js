import $ from 'jquery';
import HotShim from './grid/HotShim.jsx';
import i18next from 'i18next';
import {deleteEmptyKeyVals, setJSON, getAnnotationValue, compareRankThenName} from '../lib/utils/general';
import { dropRangeForeignKeys } from '../lib/utils/foreignKeys';
import { getNumericConstraints, MULTIVALUED_DELIMITER } from '../lib/utils/fields';
import YAML from 'yaml';
import { dhAlert, dhConfirm, dhChoose } from '../lib/utils/dialog';
import { pickSaveTarget } from '../lib/utils/files';
import { FORM_READY, FORM_PAYLOAD, schemaFromText } from './form/load.js';
import { applySchemaEdits } from './form/formSync.js';
import { formVariations } from './form/model.js';
import { FormTab } from './form/FormTab.js';
import { formTextEntries, getAtPath, setFormTranslation, formPivotColumn, pivotColumnsFor, SCHEMA_PIVOT_COLUMNS, PIVOT_COLUMN_HEADERS } from './form/formLocale.js';
import { openHtmlEditor } from './form/htmlEditor.js';
import nestedProperty from 'nested-property';

// The Form tab (lib/form/FormTab.js). With false the tab is not added, while
// a schema's forms (extensions.forms) are still loaded, kept in step with
// renames and deletes, and saved.
const SHOW_FORM_TAB = true;

// Schema Builder tabs whose renames and deletes carry into a schema's forms.
const FORM_SYNC_TABS = { Class: 'class', Slot: 'slot', ClassSlot: 'slot', Enum: 'enum', PermissibleValue: 'pv' };

// True when a cell change leaves the value the same. Values loaded from a
// schema can be numbers or booleans while edits arrive as text, so a stored 0
// and a written "0" count as the same value, as do null and ''.
/** Flatten a locale array value (e.g. examples/comments) to a |-delimited string. */
/** Html as the plain text a grid cell shows (a form's wording, descriptions ...). */
function _htmlAsText(v) {
	if (v === undefined || v === null || v === '') return v;
	return String(v).replace(/<(br|\/p|\/li|\/h\d)\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
		.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
		.replace(/\n{2,}/g, '\n').trim();
}

function _flattenLocaleArr(v) {
	if (!Array.isArray(v)) return v;
	if (v.length === 0) return '';
	return typeof v[0] === 'object'
		? v.map(x => x.value ?? String(x)).join('|')
		: v.join('|');
}

function _sameCellValue(a, b) {
	if (a === b) return true;
	const plain = (v) => v === null || v === undefined || typeof v !== 'object';
	return plain(a) && plain(b) && String(a ?? '') === String(b ?? '');
}

export class SchemaEditor {

	/** DH Tab maps to schema.extensions.locales.value[locale][part][key1][part2][key2] 
	* The key names link between locales hierarchy part dictionary keys and the
	* DH row slots that user is focused on.
	* tab: [schema_part, key1, [part2, key2], [attribute_list]
	*/
	TRANSLATABLE = {
	'Schema':   [null, null, null, null, ['title','description']],
	'Class':    ['classes', 'name', null, null, ['title','description']],
	'Slot':     ['slots', 'name', null, null, ['title','description','comments','examples']],
	'Enum':     ['enums', 'name', null, null, ['title','description']],
	'SlotUsage':  ['classes', 'class_id', 'slot_usage',  'name', ['title','description','comments','examples']],
	'Attribute':  ['classes', 'class_id', 'attributes',  'name', ['title','description','comments','examples']],
	// ClassSlot is the DH backing SlotUsage and Attribute; it is NOT in DH_MAP so
	// _buildTranslationData skips it (no duplicate rows).  Listed here so the
	// context-menu disabled() check passes when right-clicking in the Table fields tab.
	'ClassSlot':  ['classes', 'class_id', 'slot_usage',  'name', ['title','description','comments','examples']],
	'PermissibleValue': ['enums', 'enum_id', 'permissible_values', 'text', ['title','description']]
	}

	// These are SchemaEditor dynamically handled menu items: A schema's classes, data types, slots, and slot groups vary.
	// In contrast, the SchemaSlotTypeMenu is constant across all schemas, and so is not in this list.
	SCHEMAMENUS = ['SchemaMenu','SchemaClassMenu','SchemaSlotMenu','SchemaSlotGroupMenu','SchemaEnumMenu','UniqueKeySlotMenu'];

	// Maps each DH tab to the menu it populates (null if none) and the ordered
	// list of dependent tabs whose menus must also be refreshed when this tab's
	// data changes.  Dependents are listed in topological order (parents before
	// children) so that a misconfiguration cannot create an infinite loop.
	// Not every tab has an associated menu.
	TAB_MENU_MAP = {
		Schema:        { menu: 'SchemaMenu',        dependents: ['Class', 'Slot', 'ClassSlot', 'Enum', 'EnumValue', 'UniqueKey', 'ClassSlotList', 'Prefix'] },
		Class:         { menu: 'SchemaClassMenu',   dependents: ['ClassSlot', 'UniqueKey', 'ClassSlotList'] },
		Slot:          { menu: 'SchemaSlotMenu',    dependents: ['UniqueKey', 'ClassSlotList'] },
		ClassSlot:     { menu: null,                dependents: [] },
		Enum:          { menu: 'SchemaEnumMenu',    dependents: ['EnumValue'] },
		UniqueKey:     { menu: 'UniqueKeySlotMenu', dependents: [] },
		ClassSlotList: { menu: null,                dependents: [] },
		EnumValue:     { menu: null,                dependents: [] },
		Prefix:        { menu: null,                dependents: [] },
	};

	/** Per-tab "show all records" state.  Keys are DH template_name strings.
	 *  true = show all rows; false (default) = FK-filtered by parent selection.
	 *  Primary tabs are toggled via the Display menu checkbox.
	 *  Secondary (sub-panel) tabs have their own checkbox in the tab strip.
	 */
	_tabShowAll = {};
	_getTabShowAll(name) { return this._tabShowAll[name] ?? false; }
	_setTabShowAll(name, val) { this._tabShowAll[name] = !!val; }

	/**
	 * Stash of class-level `rules` arrays captured from each loaded schema.
	 * Keyed as { [loaded_schema_name]: { [class_name]: rules_array } }.
	 * Populated by loadSchemaYAML(); consumed by _buildSchemaYaml() to
	 * round-trip rules through the Schema Builder without losing them.
	 */
	_loadedSchemaRules = {};

	/**
	 * Types and root-class (e.g. Container) attributes of each loaded schema,
	 * keyed by schema name like _loadedSchemaRules.  Schema Builder has no tab
	 * for either, so _buildSchemaYaml() writes them back as they were loaded:
	 * the root class's attribute names are the keys JSON data files use.
	 */
	_loadedSchemaTypes = {};
	_loadedRootAttributes = {};

	/**
	 * Translation locales of each schema on the Schema tab, by schema name:
	 * Map(schema_name -> schema.extensions.locales.value), i.e.
	 * {[locale]: {title, description, classes, slots, enums ...}}.
	 * Set by loadSchemaYAML() (and by a JSON workspace load), written back to
	 * schema.extensions.locales by _buildSchemaYaml(), renamed with its schema
	 * and dropped when its schema row is deleted, so a schema loaded later
	 * under the same name starts clean.
	 */
	schemaLocales = new Map();

	/**
	 * Form layouts of each schema on the Schema tab, by schema name:
	 * Map(schema_name -> schema.extensions.forms.value), i.e.
	 * {[form name]: {title, class, sections, slots, enums, messages, rules}}.
	 * Kept like schemaLocales: set on load, edited on the Form tab, written
	 * back to schema.extensions.forms by _buildSchemaYaml().
	 */
	schemaForms = new Map();

	/** A schema's forms, or null. With create, an empty one is stored first. */
	getSchemaForms(schema_name, create = false) {
		if (!schema_name) return create ? {} : null;
		this.schemaForms ??= new Map();
		let forms = this.schemaForms.get(schema_name) || null;
		if (!forms && create) {
			forms = {};
			this.schemaForms.set(schema_name, forms);
		}
		return forms;
	}

	/** Set (or with null, drop) a schema's forms. */
	setSchemaForms(schema_name, forms) {
		if (!schema_name) return;
		this.schemaForms ??= new Map();
		if (forms && typeof forms === 'object' && Object.keys(forms).length) this.schemaForms.set(schema_name, forms);
		else this.schemaForms.delete(schema_name);
	}

	/** Name of the schema on a Schema tab row (visual), or null. */
	_schemaNameAtRow(row) {
		const dh = this.context.dhs?.Schema;
		if (!dh || row === null || row === undefined || row < 0 || row >= dh.hot.countRows()) return null;
		const name = dh.hot.getDataAtCell(row, dh.slot_name_to_column['name']);
		return name ? String(name) : null;
	}

	/** A schema's locales, or null. With create, an empty one is stored first. */
	getSchemaLocales(schema_name, create = false) {
		if (!schema_name) return create ? {} : null;
		let locales = this.schemaLocales.get(schema_name) || null;
		if (!locales && create) {
			locales = {};
			this.schemaLocales.set(schema_name, locales);
		}
		return locales;
	}

	/** The locales of the schema on a Schema tab row (visual), or null. */
	getSchemaLocalesAtRow(row, create = false) {
		return this.getSchemaLocales(this._schemaNameAtRow(row), create);
	}

	/** Store a schema's locales; a missing or non-object value removes them. */
	setSchemaLocales(schema_name, locales) {
		if (!schema_name) return;
		if (locales && typeof locales === 'object') this.schemaLocales.set(schema_name, locales);
		else this.schemaLocales.delete(schema_name);
	}

	/**
	 * Schema tab afterChange: move a schema's locales to its new name. A row
	 * named for the first time whose locales column already lists locales
	 * gets an empty entry for each.
	 */
	_schemaLocalesFollowName(dh, changes, source) {
		if (!changes || source === 'loadData') return;
		const name_col = dh.slot_name_to_column['name'];
		const name_prop = dh.hot.colToProp(name_col);
		const locales_col = dh.slot_name_to_column['locales'];
		for (const [row, prop, old_value, new_value] of changes) {
			if (prop !== name_col && prop !== name_prop) continue;
			const before = old_value ? String(old_value) : '';
			const after = new_value ? String(new_value) : '';
			if (before === after) continue;
			// Loaded rules, types and root-class attributes follow the name too.
			if (before && after) {
				for (const stash of [this._loadedSchemaRules, this._loadedSchemaTypes, this._loadedRootAttributes]) {
					if (stash && before in stash && !(after in stash)) {
						stash[after] = stash[before];
						delete stash[before];
					}
				}
			}
			if (before && this.schemaForms?.has(before)) {
				const forms = this.schemaForms.get(before);
				this.schemaForms.delete(before);
				if (after) this.schemaForms.set(after, forms);
			}
			if (before && this.schemaLocales.has(before)) {
				const locales = this.schemaLocales.get(before);
				this.schemaLocales.delete(before);
				if (after) this.schemaLocales.set(after, locales);
			} else if (!before && after && !this.schemaLocales.has(after) && locales_col !== undefined) {
				const listed = String(dh.hot.getDataAtCell(row, locales_col) || '')
					.split(MULTIVALUED_DELIMITER).map((x) => x.trim()).filter(Boolean);
				if (listed.length) this.schemaLocales.set(after, Object.fromEntries(listed.map((l) => [l, {}])));
			}
		}
	}

	/** Keep only the locales of schemas still on the Schema tab. */
	pruneSchemaLocales() {
		const dh = this.context.dhs?.Schema;
		if (!dh) return;
		const col = dh.slot_name_to_column['name'];
		const names = new Set();
		for (let p = 0; p < dh.hot.countSourceRows(); p++) {
			const name = dh.hot.getSourceDataAtCell(p, col);
			if (name) names.add(String(name));
		}
		for (const name of [...this.schemaLocales.keys()]) {
			if (!names.has(name)) this.schemaLocales.delete(name);
		}
		for (const name of [...(this.schemaForms?.keys() ?? [])]) {
			if (!names.has(name)) this.schemaForms.delete(name);
		}
	}

	/**
	 * Cached property-usage stats from the most recent OWL import.
	 * Populated by renderStatisticsTab(propUsageStats) and displayed in
	 * the Statistics tab.  null = no OWL import stats available yet.
	 */
	_propUsageStatsBySchema = {};

	/**
	 * Duplicate label entries from the most recent OWL data load.
	 * Each entry: { label, entries: [{iri, tabs:[]}] }
	 * Populated by setOwlDuplicateLabels() after openOwlDataFile() completes.
	 */
	_owlDuplicateLabels = [];

	/**
	 * NamedIndividual type issues from the most recent OWL data load.
	 * Each entry: { label, iri, issues: [{propLabel, rangeLabel, typeLabel?, issue}] }
	 * Populated by setOwlTypeIssues() after openOwlDataFile() completes.
	 */
	_owlTypeIssues = [];

	/** FileSystemFileHandle from the last schema open/save picker, used as
	 *  startIn for showSaveFilePicker so the save dialog defaults to the
	 *  same folder the schema was loaded from (or last saved to).
	 */
	_lastSchemaHandle = null;

	constructor(schema, context) {
		this.schema = schema;
		this.context = context;
		this._injectRootClassSlot();
	}

	/**
	 * Inject the `root_class` slot into the DH_LinkML schema object at runtime.
	 *
	 * `root_class` is a DataHarmonizer UI field (not a real LinkML Schema attribute)
	 * that lets users designate which class gets `tree_root: true` in the saved YAML.
	 * It must not exist in the on-disk schema files (it is not part of the LinkML
	 * specification), but it must exist in the runtime schema so that `useTemplate()`
	 * builds the HOT column for the Schema tab.
	 *
	 * This method is called from the constructor, BEFORE `makeDHsFromRelations()`
	 * creates the individual tab DataHarmonizer instances, so the injected attribute
	 * is picked up naturally by `useTemplate()` without any HOT re-render.
	 */
	_injectRootClassSlot() {
		const schemaClass = this.schema?.classes?.Schema;
		if (!schemaClass) return;                        // guard: wrong schema
		if (schemaClass.attributes?.root_class) return; // guard: already present

		schemaClass.attributes = schemaClass.attributes || {};
		schemaClass.attributes.root_class = {
			name:        'root_class',
			title:       'Root Table',
			description: 'The name of the class that acts as the root table (tree_root: true) '
								 + 'for this schema. There can be at most one per schema. '
								 + 'DataHarmonizer by default uses "Container" as the generic name '
								 + 'of this class.',
			from_schema: this.schema.id || '',
			rank:        11,
			ifabsent:    'string(Container)',
			alias:       'root_class',
			owner:       'Schema',
			domain_of:   ['Schema'],
			slot_group:  'attributes',
			range:       'WhitespaceMinimizedString',
		};

		// slot_usage carries rank/slot_group for completeness (mirrors what
		// schema_induction.js would normally produce from schema.yaml).
		schemaClass.slot_usage = schemaClass.slot_usage || {};
		schemaClass.slot_usage.root_class = {
			name:       'root_class',
			rank:       11,
			slot_group: 'attributes',
		};
	}

	/**
	 * Inject programmatically-defined DH_LinkML classes into the schema before
	 * `crudGetRelations()` runs so that FK relationships are built automatically.
	 * Called as a static method from AppContext.reload() -- the class definition
	 * lives here rather than in schema.yaml.
	 *
	 * Renames the existing Slot class into two classes:
	 *   • ClassSlot -- renamed copy of the original Slot (keeps class_id FK so it
	 *                 is a child of both Schema and Class in the FK hierarchy).
	 *                 Receives class-scoped rows: slot_usage + attribute types.
	 *   • Slot      -- overwritten with a no-class_id version.  Has no Class FK,
	 *                 so it receives only schema.slots entries (slot_type='slot').
	 *                 slot_type column is hidden in its HOT via initTab.
	 */
	/**
	 * Schema Editor holds the tables of several schemas at once, so each row
	 * is qualified by the schema it belongs to. DH_LinkML's own tables leave
	 * that slot out; AppContext.reload() adds it with addScopeSlot().
	 */
	static SCHEMA_SCOPE = {
		root:        'Schema',
		slot:        'schema_id',
		target:      'name',
		title:       'Schema ID',
		slot_group:  'key',
		description: 'The script-compatible name of the {{schema}} this record is contained in.',
	};

	static injectDynamicClasses(schema) {
		if (!schema?.classes) return;
		if (schema.classes['ClassSlot']) return; // guard: already present
		const slotClass = schema.classes['Slot'];
		if (!slotClass) return;

		// ClassSlot: renamed copy of the original Slot class (with class_id FK intact).
		schema.classes['ClassSlot'] = {
			...slotClass,
			name:  'ClassSlot',
		};

		// Slot (overwrite): same column layout as original Slot but without class_id.
		// Removing class_id means Slot's HOT has no FK dependency on a Class row,
		// so it always shows all schema-level slots regardless of Class selection.
		const slotSlots = (slotClass.slots || []).filter(s => s !== 'class_id');

		const slotSlotUsage = { ...(slotClass.slot_usage || {}) };
		delete slotSlotUsage['class_id'];

		const slotUniqueKeys = {};
		for (const [keyName, keyDef] of Object.entries(slotClass.unique_keys || {})) {
			slotUniqueKeys[keyName] = {
				...keyDef,
				unique_key_slots: (keyDef.unique_key_slots || []).filter(s => s !== 'class_id'),
			};
		}

		// Also remove class_id from the pre-compiled .attributes dict (which is what
		// DataHarmonizer actually uses to build HOT columns, not class.slots).
		const slotAttributes = { ...(slotClass.attributes || {}) };
		delete slotAttributes['class_id'];

		schema.classes['Slot'] = {
			...slotClass,
			name:        'Slot',
			slots:       slotSlots,
			slot_usage:  slotSlotUsage,
			unique_keys: slotUniqueKeys,
			attributes:  slotAttributes,
		};
	}


	initMenus() {
		// Ensures all mentioned SCHEMAMENUS have a minimal enumeration. They are
		// populated later by refreshMenus().
		this.SCHEMAMENUS.forEach((item) => {
			if (!(item in this.schema.enums)) {
				this.schema.enums[item] = {name: item}; 
			}
		});
		// SchemaTypeMenu is built from the static DH_LinkML type list -- it never
		// changes at runtime, so populate it once here rather than on every refreshMenus() call.
		const dtPermValues = {};
		Object.entries(this.schema.types || {}).forEach(([data_type, type_obj]) => {
			dtPermValues[data_type] = { name: type_obj.name, text: data_type, description: type_obj.description || '' };
		});
		this.schema.enums['SchemaTypeMenu'] ??= { name: 'SchemaTypeMenu' };
		this.schema.enums['SchemaTypeMenu'].permissible_values = dtPermValues;
		// Update column settings for every slot that references SchemaTypeMenu so the
		// dropdown is populated from the start (getColumns() runs before initMenus()).
		for (const tab_dh of Object.values(this.context.dhs || {})) {
			for (const slot_obj of Object.values(tab_dh.slots)) {
				if (Object.values(slot_obj.sources || {}).includes('SchemaTypeMenu')) {
					this.context.setSlotRangeLookup(slot_obj);
					const colIdx = tab_dh.slot_name_to_column[slot_obj.name];
					if (colIdx !== undefined)
						tab_dh.updateColumnSettings(colIdx, { source: tab_dh.updateSources(slot_obj) });
				}
			}
		}
		// "Record(s) by selected schema" option is commented out in toolbar.html pending further work.
		// Restore both the HTML block and this line when ready.
		// $('#display-records-by-schema-radio').closest('label').show();
		// Rebuild menus when Display mode toggles (all records ↔ records by selected key)
		// so SchemaSlotGroupMenu (and SchemaClassMenu) immediately reflect the new filter.
		$('#display-dropdown-btn-group input').off('change.schemaEditor').on('change.schemaEditor', () => {
			this.refreshMenus();
		});
	}

	/** Schema editor functionality: This function refreshes both the given 
	* enumeration menu (or default list of them), and ALSO updates the slot 
	* select/multiselect lists that reference them, for editing purposes.
	* 
	* 1) Regenerate given menus
	*    CASE A: No schema loaded.  Revert to dh.schema for source of types, 
	*      classes, enums.
	*    CASE B: A schema has been loaded.  In addition to dh.schema data types, 
	*      Use Class & Enum template hot data.
	* 
	* 2) Find any DH class / tab's slot that mentions changed enums, and 
	*      regenerate its "cached" flatVocabulary etc.
	* 
	* @param {Array} enums list of special enumeration menus. Default list
	* covers all menus that schema editor might have changed dynamically.
	* @param {string} source A convenience conditional for some calls that should
	* regenerate menu(s) but only if triggering event is related.
	*/
	/**
	 * Return a deduped, ordered list of menu names that must be refreshed when
	 * the given tab's data changes: the tab's own menu (if any) followed by the
	 * menus of each dependent tab (if any), in the topological order declared
	 * in TAB_MENU_MAP.  Tabs with no associated menu are silently skipped.
	 *
	 * Falls back to SCHEMAMENUS for unknown tab names so that an unconfigured
	 * tab always triggers a full refresh rather than a silent no-op.
	 */
	getMenusForTab(tab_name) {
		const entry = this.TAB_MENU_MAP[tab_name];
		if (!entry) return this.SCHEMAMENUS;
		const seen = new Set();
		const result = [];
		for (const t of [tab_name, ...entry.dependents]) {
			const m = this.TAB_MENU_MAP[t]?.menu;
			if (m && !seen.has(m)) { seen.add(m); result.push(m); }
		}
		return result;
	}

	/**
	 * Convenience wrapper: refresh all menus associated with the given tab and
	 * its dependents, respecting the source guard in refreshMenus().
	 */
	refreshMenusForTab(tab_name, source = null) {
		this.refreshMenus(this.getMenusForTab(tab_name), source);
	}

	refreshMenus(enums = this.SCHEMAMENUS, source = null) {

		 // If an instance of schema editor has been created.
		if (this.context.schemaEditor) {
			// An 'upload' source means data set for entire table, so we are in a position to generate the menu.
			if (source && ['updateData', 'batch_updates'].includes(source))
				return;

			// Guard against being called before all DH tabs are registered.
			if (!this.context.dhs['Schema']) return;
			const schema = this.schema;
			for (const enum_name of enums) {
				// Initialize TypeMenu, ClassMenu and EnumMenu

				let user_schema_name = this.getSchemaEditorSelectedSchema();
				// Here in Schema Builder, user hasn't selected a particular schema.
				if (!user_schema_name)
					user_schema_name = 'DH_LinkML';

				const permissible_values = {};

				switch (enum_name) {

					// A list of all loaded schemas by name (not sensitive to selected schema)
					case 'SchemaMenu': {
						const schema_dh = this.context.dhs['Schema'];
						const schema_name_ptr = schema_dh.slot_name_to_column['name'];
						for (let row=0; row < schema_dh.hot.countSourceRows(); row ++) {
							const schema_name = schema_dh.hot.getSourceDataAtCell(row, schema_name_ptr);
							if (schema_name && !(schema_name in permissible_values)) {
								permissible_values[schema_name] = {text: schema_name, title: schema_name};
							}
						};
						break;
					}


					case 'SchemaClassMenu': {
						// Read directly from the live Class DH so edits on the Table tab
						// are reflected immediately -- same pattern as SchemaMenu.
						// "All records" display → include all uniquely-named classes across schemas.
						// "Records by selected key" display → restrict to the user-selected schema (if any).
						const class_dh = this.context.dhs['Class'];
						if (class_dh) {
							const show_all   = ($('input[name="display-main-type"]:checked').val() ?? '') === 'all';
							const name_col   = class_dh.slot_name_to_column['name'];
							const desc_col   = class_dh.slot_name_to_column['description'];
							const schema_col = class_dh.slot_name_to_column['schema_id'];
							for (let row = 0; row < class_dh.hot.countSourceRows(); row++) {
								const row_schema = class_dh.hot.getSourceDataAtCell(row, schema_col);
								if (!show_all && row_schema !== user_schema_name) continue;
								const class_name = class_dh.hot.getSourceDataAtCell(row, name_col);
								if (class_name && !(class_name in permissible_values)) {
									permissible_values[class_name] = {
										text: class_name,
										title: (show_all && row_schema) ? `${row_schema} - ${class_name}` : class_name,
										description: class_dh.hot.getSourceDataAtCell(row, desc_col) || ''
									};
								}
							}
						}
						break;
					}

					case 'SchemaEnumMenu':
						// Get the enums from the Enums tab, filtered for schema
						// selected in Schema tab.
						this.getDynamicMenu(schema, schema.enums, 'Enum', user_schema_name, permissible_values);
						break;

					case 'SchemaSlotMenu':
						// Get the enums from the Enums tab, filtered for schema
						// selected in Schema tab.
						this.getDynamicMenu(schema, schema.slots, 'Slot', user_schema_name, permissible_values);
						break;

					case 'SchemaSlotGroupMenu': {
						// Build list of slot_groups from Slot tab source data.
						// (The SlotGroup tab no longer exists; slot_group values live on Slot rows.)
						const slotDh = this.context.dhs['Slot'];
						if (slotDh) {
							const show_all = ($('input[name="display-main-type"]:checked').val() ?? '') === 'all';
							const schemaId = show_all ? null : user_schema_name;
							for (let r = 0; r < slotDh.hot.countSourceRows(); r++) {
								if (schemaId && slotDh.hot.getSourceDataAtCell(r, slotDh.schema_name_column) !== schemaId) continue;
								const sgName = slotDh.hot.getSourceDataAtCell(r, slotDh.slot_group_column);
								if (sgName && !(sgName in permissible_values)) {
									permissible_values[sgName] = { text: sgName, title: sgName };
								}
							}
						}
						break;
					}

					case 'UniqueKeySlotMenu': {
						// Build entries for every slot_usage and attribute in the Slot tab,
						// grouped by class in the order classes appear in the Class tab.
						// Each entry stores the slot name as the value (text) and the slot
						// title as the display label (title); class_id is stored in
						// description for per-row filtering in the afterBeginEditing hook.
						// Class titles are cached in this._ukClassTitles for optgroup labels.
						const slotDh  = this.context.dhs['Slot'];
						const classDh = this.context.dhs['Class'];
						if (slotDh && classDh) {
							const show_all = ($('input[name="display-main-type"]:checked').val() ?? '') === 'all';

							// Pass 1 -- collect slot info from the Slot tab
							const slotInfoMap = new Map(); // "classId::slotName" → {name, title, classId, rank, slot_group}
							for (let row = 0; row < slotDh.hot.countSourceRows(); row++) {
								const rowSchema = slotDh.hot.getSourceDataAtCell(row, slotDh.schema_name_column);
								if (!show_all && rowSchema !== user_schema_name) continue;
								const rowType  = slotDh.hot.getSourceDataAtCell(row, slotDh.slot_type_column);
								if (rowType !== 'slot_usage' && rowType !== 'attribute') continue;
								const rowClass = slotDh.hot.getSourceDataAtCell(row, slotDh.slot_class_id_column);
								const rowName  = slotDh.hot.getSourceDataAtCell(row, slotDh.slot_name_column);
								const rowTitle = slotDh.hot.getSourceDataAtCell(row, slotDh.slot_title_column);
								if (!rowClass || !rowName) continue;
								const key = `${rowClass}::${rowName}`;
								if (!slotInfoMap.has(key)) {
									const rowRank  = slotDh.hot.getSourceDataAtCell(row, slotDh.slot_rank_column);
									const rowGroup = slotDh.hot.getSourceDataAtCell(row, slotDh.slot_group_column);
									slotInfoMap.set(key, {
										name:       rowName,
										title:      rowTitle || rowName,
										classId:    rowClass,
										rank:       (rowRank !== null && rowRank !== '') ? parseInt(rowRank) : null,
										slot_group: rowGroup || '',
									});
								}
							}

							// Pass 2 -- iterate Class tab in source order so optgroups match Class-tab ordering
							this._ukClassTitles = new Map();
							const classNameCol   = classDh.slot_name_column;
							const classTitleCol  = classDh.slot_name_to_column['title'];
							const classSchemaCol = classDh.schema_name_column;
							for (let row = 0; row < classDh.hot.countSourceRows(); row++) {
								const classSchema = classDh.hot.getSourceDataAtCell(row, classSchemaCol);
								if (!show_all && classSchema !== user_schema_name) continue;
								const classId    = classDh.hot.getSourceDataAtCell(row, classNameCol);
								if (!classId) continue;
								const classTitle = classDh.hot.getSourceDataAtCell(row, classTitleCol) || classId;
								this._ukClassTitles.set(classId, classTitle);
								for (const [, info] of slotInfoMap) {
									if (info.classId !== classId) continue;
									const pvKey = `${classId}::${info.name}`;
									if (!(pvKey in permissible_values)) {
										permissible_values[pvKey] = {
											text:        info.name,       // stored value = slot.name
											title:       info.title,      // display label = slot.title
											description: classId,         // class membership for filtering
											slot_group:  info.slot_group, // section label for optgroup header
											rank:        info.rank,       // display order within the section
										};
									}
								}
							}
						}
						break;
					}

				}

				// Reset menu's permissible_values to latest.
				if (! (enum_name in schema.enums)) {
					//console.log("Adding enumeration", enum_name);
					schema.enums[enum_name] = {name: enum_name};

				}
				schema.enums[enum_name].permissible_values = permissible_values;

			}

			// Then trigger update for any slot that has given menu in range.
			// Requires scanning each dh_template's slots for one that mentions
			// an enums enum, and updating each one's flatVocabulary if found.
			for (let tab_dh of Object.values(this.context.dhs)) {
				for (let slot_obj of Object.values(tab_dh.slots)) {
					for (let slot_enum_name of Object.values(slot_obj.sources || {})) {
						// Found a regenerated enum from above so recalculate slot lookups
						if (enums.includes(slot_enum_name)) {
							this.context.setSlotRangeLookup(slot_obj);
							if (slot_obj.sources) {
								//FUTURE: tab_dh.hot.propToCol(slot_obj.name) after grid col.data=[slot_name] implemented
								const colIdx = tab_dh.slot_name_to_column[slot_obj.name];
								const newSource = tab_dh.updateSources(slot_obj);
								// Use updateColumnSettings (not getColumnMeta().source=) so HOT's
								// getSettings().columns[col] and the live column-meta prototype stay in
								// sync. Direct prototype assignment leaves getSettings().columns stale,
								// causing HOT to restore source=[] on the next settings-related operation.
								tab_dh.updateColumnSettings(colIdx, { source: newSource });
							}
							break;
						}
					}
				}
			}
			this._ensureTranslationTab();
			if (SHOW_FORM_TAB) {
				this.formTab ??= new FormTab(this);
				this.formTab.ensure();
			}
			this._initSchemaTabSplitLayout();
			this._ensureStatisticsTab();
			this._initEnumSplitLayout();
			this._initClassUniqueKeySplitLayout();
			this._initSlotSplitLayout();
			this._refreshSlotClassDropdown();

			// Position the Slot (schema-level) tab immediately after Class in the nav bar.
			// Tabs are appended by makeDHsFromRelations in FK-dependency order; Slot may
			// land after ClassSlot.  Move it here once; _initSlotSplitLayout hides the
			// ClassSlot nav entry, leaving only Slot visible at this position.
			{
				const slotBar  = document.getElementById('tab-bar-Slot');
				const classBar = document.getElementById('tab-bar-Class');
				if (slotBar && classBar && classBar.nextSibling !== slotBar)
					classBar.after(slotBar);
			}

			// fit-content on the initially visible DH only -- applying it to
			// hidden tab-panes resolves to 0px and collapses HOT.
			// The shown.bs.tab.dh-split handler (registered by the first
			// _initSchemaTabSplitLayout / _initSplitLayout call) covers every
			// subsequent tab as it becomes visible.
			setTimeout(() => {
				this.context.getCurrentDataHarmonizer()
					?.hot?.rootElement?.style.setProperty('width', 'fit-content', 'important');
			}, 150);
		}
	}

	getSchemaEditorSelectedSchema() {
		const dh = this.context.dhs['Schema'];
		if (!dh) return null;
		// getSelected() returns undefined when deselectCell() has been called,
		// avoiding stale current_selection reads after programmatic deselection.
		if (!dh.hot.getSelected()?.length) return null;
		return dh.hot.getDataAtCell(dh.current_selection[0], dh.slot_name_to_column['name']);
	}

	getSchemaEditorSelectedClass() {
		const dh = this.context.dhs['Class'];
		if (!dh) return null;
		return dh.hot.getDataAtCell(dh.current_selection[0], dh.slot_name_to_column['name']);
	}


	/** For generating permissible_values for SchemaSlotTypeMenu, SchemaClassMenu,
	* SchemaEnumMenu menus from schema editor schema or user schema.
	*/
	getDynamicMenu(schema, schema_focus, template_name, user_schema_name, permissible_values) {   
		// When does this case ever happen?
		if (user_schema_name === 'DH_LinkML') {
			for (let focus_name of Object.keys(schema_focus)) {
				permissible_values[focus_name] = {
					name: focus_name,
					text: focus_name,
					description: schema_focus[focus_name].description
				}
			}
		}
		else {
			let focus_dh = this.context.dhs[template_name];
			let name_col = focus_dh.slot_name_to_column['name'];
			let description_col = focus_dh.slot_name_to_column['description'];
			for (let row of this.context.crudFindAllRowsByKeyVals(template_name, {schema_id: user_schema_name})) {
				let focus_name = focus_dh.hot.getSourceDataAtCell(row, name_col);
				if (focus_name) {//Ignore empty class_name field
					permissible_values[focus_name] = {
						name: focus_name,
						text: focus_name,
						description: focus_dh.hot.getSourceDataAtCell(row, description_col)
					}
				}
			}
		}
	}

	translationForm(dh) {
		const translationBtn = document.getElementById('translation-tab-btn');
		if (!translationBtn || translationBtn.classList.contains('disabled')) return;

		const keyMatches = this._getTranslationKeyMatchesForDH(dh);

		// Map DH template_name to the translation tab's filter-select value.
		const filterMap = {
			'Schema':           'schema',
			'Class':            'classes',
			'Slot':             'schema_slots',
			'Enum':             'enums',
			'ClassSlot':        'slots',
			'PermissibleValue': 'enums',
		};
		const targetFilter = filterMap[dh.template_name];

		const tabPane = document.getElementById('translation-tab-pane');
		const isAlreadyActive = tabPane?.classList.contains('active');

		const activatePivotAndSelect = () => {
			if (targetFilter) {
				const filterSel = document.getElementById('translation-filter-select');
				if (filterSel) filterSel.value = targetFilter;
			}
			const pivotCb = document.getElementById('translation-pivot-cb');
			if (pivotCb && !pivotCb.checked) {
				pivotCb.checked = true;
			}
			this._applyTranslationFilter();
			if (this.translationTabHot && keyMatches.length > 0) {
				setTimeout(() => this._selectTranslationRows(keyMatches), 50);
			}
		};

		if (isAlreadyActive) {
			activatePivotAndSelect();
		} else {
			$(translationBtn).tab('show');
			setTimeout(activatePivotAndSelect, 300);
		}
	}

	/**
	 * Build a list of {key, sub_key} pairs identifying which entities in the
	 * active DH selection correspond to rows in the Translation pivot view.
	 * @param {DataHarmonizer} dh
	 * @returns {Array<{key:string|null, sub_key:string|null}>}
	 */
	_getTranslationKeyMatchesForDH(dh) {
		const sel = dh.hot.getSelected();
		if (!sel?.length) return [];
		const startRow = sel[0][0];
		const endRow   = sel[0][2];
		const matches  = [];

		if (dh.template_name === 'Schema') {
			// All schema translation rows belong to a single entity; use null as sentinel.
			matches.push({ key: null, sub_key: null });
			return matches;
		}

		const nameCol = dh.slot_name_to_column['name'];
		if (['Class', 'Slot', 'Enum'].includes(dh.template_name)) {
			for (let r = startRow; r <= endRow; r++) {
				const name = dh.hot.getDataAtCell(r, nameCol);
				if (name) matches.push({ key: name, sub_key: null });
			}
			return matches;
		}

		if (dh.template_name === 'ClassSlot') {
			const classIdCol = dh.slot_name_to_column['class_id'];
			for (let r = startRow; r <= endRow; r++) {
				const classId = dh.hot.getDataAtCell(r, classIdCol);
				const name    = dh.hot.getDataAtCell(r, nameCol);
				if (classId && name) matches.push({ key: classId, sub_key: name });
			}
			return matches;
		}

		if (dh.template_name === 'PermissibleValue') {
			const enumIdCol = dh.slot_name_to_column['enum_id'];
			const textCol   = dh.slot_name_to_column['text'];
			for (let r = startRow; r <= endRow; r++) {
				const enumId = dh.hot.getDataAtCell(r, enumIdCol);
				const text   = dh.hot.getDataAtCell(r, textCol);
				if (enumId && text) matches.push({ key: enumId, sub_key: text });
			}
			return matches;
		}

		return matches;
	}

	/**
	 * In the Translation pivot HOT, select all rows belonging to the entity
	 * groups identified by keyMatches, then scroll to the first match.
	 * @param {Array<{key:string|null, sub_key:string|null}>} keyMatches
	 */
	_selectTranslationRows(keyMatches) {
		const hot = this.translationTabHot;
		if (!hot) return;
		const totalRows = hot.countRows();
		let firstMatchRow = -1;
		const ranges = [];

		for (let v = 0; v < totalRows; v++) {
			const dataRow = hot.getSourceDataAtRow(v);
			if (!dataRow || !dataRow._isBase) continue;

			const isMatch = keyMatches.some(kv => {
				if (kv.key === null) return dataRow.type === 'Schema';
				if (kv.sub_key)      return dataRow.key === kv.key && dataRow.sub_key === kv.sub_key;
				return dataRow.key === kv.key;
			});
			if (!isMatch) continue;

			// Extend selection to include all locale rows in this group.
			let endV = v;
			while (endV + 1 < totalRows && !hot.getSourceDataAtRow(endV + 1)?._isBase) endV++;

			if (firstMatchRow < 0) firstMatchRow = v;
			ranges.push([v, 0, endV, hot.countCols() - 1]);
		}

		if (firstMatchRow < 0) return;
		if (ranges.length === 1) {
			hot.selectCell(ranges[0][0], 0, ranges[0][2], hot.countCols() - 1);
		} else {
			hot.selectCells(ranges);
		}
		hot.scrollViewportTo({ row: firstMatchRow });
	}

	// -- Translation Tab --------------------------------------------------------

	/**
	 * Register a 1-M split layout: `primaryDHName` occupies the top 45% of its
	 * Bootstrap tab-pane; `secondaryDHName`'s HOT is moved into a fixed lower
	 * panel beneath it.  Any number of pairs can be registered; only the pair
	 * whose primary tab is currently active is shown at any time.
	 *
	 * Guarded by `this._splitLayouts` -- repeated calls for the same pair are
	 * no-ops.  `_initEnumSplitLayout` is a thin wrapper that calls this method.
	 *
	 * @param {string} primaryDHName   - DH name for the "one" side (e.g. 'Enum')
	 * @param {string} secondaryDHName - DH name for the "many" side (e.g. 'PermissibleValue')
	 * @param {Object} [opts]
	 * @param {string} [opts.panelId]    - Optional HTML id for the lower panel div
	 * @param {string} [opts.headerText] - Heading shown above the secondary table
	 */
	_initSplitLayout(primaryDHName, secondaryDHName, { panelId, headerText, splitRatio = '45%' } = {}) {
		this._splitLayouts = this._splitLayouts ?? new Map();
		const key = `${primaryDHName}/${secondaryDHName}`;
		if (this._splitLayouts.has(key)) return;

		const primaryDH   = this.context.dhs?.[primaryDHName];
		const secondaryDH = this.context.dhs?.[secondaryDHName];
		if (!primaryDH || !secondaryDH) return;

		// primaryDH.root     = outer .tab-pane -- Bootstrap adds 'active' here.
		//                      No HOT-imposed inline height so setProperty() wins.
		// secondaryHotRoot   = inner .dh-hot-root -- HOT stamps height:100% here.
		//                      Moved into lowerPanel; the Bootstrap .tab-pane is
		//                      left in the grid (opacity:0 when that tab is hidden).
		const primaryOuterPane = primaryDH.root;
		const secondaryHotRoot = secondaryDH.hot.rootElement;
		const grid = document.getElementById('data-harmonizer-grid');
		if (!primaryOuterPane || !secondaryHotRoot || !grid) return;

		// -- Capture the help-sidebar reference at init time ------------------
		// HelpSidebar is created during initHot(), which runs before this method,
		// so it is already present.  Storing the reference here scopes each split
		// to its own pane and avoids querySelector calls in the hot show/hide path.
		const helpSidebar = primaryOuterPane.querySelector(':scope > .help-sidebar');

		// -- Build the lower panel --------------------------------------------
		const lowerPanel = document.createElement('div');
		lowerPanel.className = 'dh-lower-panel';
		if (panelId) lowerPanel.id = panelId;

		const secHeader = document.createElement('div');
		secHeader.textContent = headerText ?? secondaryDHName;
		secHeader.className = 'dh-lower-panel-label';

		// Wrap secondaryHotRoot in a flex-growing div so HOT's height:100% resolves
		// against the wrapper's flex-determined height, not the full lowerPanel.
		const secWrapper = document.createElement('div');
		secWrapper.className = 'dh-lower-panel-body';
		secWrapper.appendChild(secondaryHotRoot);

		lowerPanel.appendChild(secHeader);
		lowerPanel.appendChild(secWrapper);
		grid.appendChild(lowerPanel);

		// The secondary nav-tab is now embedded in the lower panel -- hide it.
		const secTabItem = document.getElementById(`tab-bar-${secondaryDHName}`);
		if (secTabItem) secTabItem.style.display = 'none';

		// -- Fit-width helper (shared by showSplit and resizeActive) ---------
		// Size a grid box to min(its columns' width, available grid width).
		// getContentWidth() leaves the vertical scrollbar room so it doesn't
		// overlap content.
		const _applyFitWidth = (hot, wrapperEl, maxW) => {
			const content = hot.getContentWidth?.();
			const w = Math.min(content || maxW, maxW);
			hot.rootElement?.style.setProperty('width', w + 'px', 'important');
			if (wrapperEl) {
				wrapperEl.style.setProperty('width', w + 'px', 'important');
				wrapperEl.style.alignSelf = 'flex-start';
			}
		};

		// -- Show / hide helpers ----------------------------------------------
		// Target primaryDH.root (outer .tab-pane), not hot.rootElement (inner
		// .dh-hot-root).  HOT stamps inline height:100% only on the inner div;
		// the outer pane has no HOT-imposed inline height, so setProperty() wins.
		const showSplit = () => {
			// Hide any other visible lower panels first so the shared dh-split-active
			// class is never briefly absent between two splits.
			grid.querySelectorAll('.dh-lower-panel.visible').forEach(p => {
				if (p !== lowerPanel) p.classList.remove('visible');
			});
			grid.classList.add('dh-split-active');
			lowerPanel.classList.add('visible');
			primaryOuterPane.style.setProperty('height', splitRatio, 'important');
			lowerPanel.style.top = `calc(${splitRatio} + 6px)`;

			// The help-sidebar is position:absolute within primaryOuterPane, so it
			// would be clipped to 45%.  Reparent it to the grid container
			// (position:relative via dh-split-active CSS) so it spans full height.
			if (helpSidebar && helpSidebar.parentNode !== grid) grid.appendChild(helpSidebar);

			// secondaryHotRoot was reparented while lowerPanel was display:none so
			// HOT cached zero dimensions.  Give the browser a frame to lay out the
			// panel before calling render() + refreshDimensions().
			setTimeout(() => {
				primaryDH.hot.refreshDimensions();
				secondaryDH.hot.render();
				secondaryDH.hot.refreshDimensions();
				// Re-apply concise view: on initial load _applyConciseView() ran against
				// the hidden element (slot_name_to_column may not yet be populated),
				// so the column-hide was a no-op until the split is first shown.
				this.context.toolbar?._applyConciseView(secondaryDH);
				const avail = grid.clientWidth;
				_applyFitWidth(primaryDH.hot, primaryOuterPane, avail);
				_applyFitWidth(secondaryDH.hot, secWrapper, avail);
				// Apply the current primary-row FK filter to the secondary panel.
				// Handles tab-switch-with-row-already-selected; row-click is handled
				// by the afterSelectionEnd hook registered below.
				const report_type = $('input[name="display-main-type"]:checked').val() ?? '';
				if (report_type !== 'all') {
					const secReport = this.context.dependent_rows?.get(secondaryDHName);
					if (secReport) this.context.tabFilter(secondaryDH, secReport.fkey_vals ?? {});
				}
			}, 100);
		};

		const hideSplit = () => {
			lowerPanel.classList.remove('visible');
			// Remove the shared grid class only when no other lower panel is visible.
			if (!grid.querySelector('.dh-lower-panel.visible')) {
				grid.classList.remove('dh-split-active');
			}
			primaryOuterPane.style.removeProperty('height');
			primaryOuterPane.style.removeProperty('width');
			// Return this pane's help-sidebar from grid back to its original parent.
			if (helpSidebar && helpSidebar.parentNode === grid) primaryOuterPane.appendChild(helpSidebar);
		};

		// -- Shared tab-change listener (registered once per SchemaEditor) ----
		// Bootstrap 4 fires tab events through jQuery's event bus; use .on().
		// All registered splits share one binding (namespace .dh-split).
		// Run all hideSplits before the matching showSplit so dh-split-active
		// is never briefly absent when switching between two split tabs.
		if (!this._splitTabListenerRegistered) {
			this._splitTabListenerRegistered = true;
			$('#data-harmonizer-tabs').on('shown.bs.tab.dh-split', 'a', (e) => {
				const tabName = e.target.getAttribute('data-name');
				for (const [, layout] of this._splitLayouts) {
					if (layout.primaryDHName !== tabName) layout.hideSplit();
				}
				for (const [, layout] of this._splitLayouts) {
					if (layout.primaryDHName === tabName) layout.showSplit();
				}
				// Tab is now visible -- fit-content resolves to column-sum width.
				this.context.getCurrentDataHarmonizer()
					?.hot?.rootElement?.style.setProperty('width', 'fit-content', 'important');
			});
		}

		// Store in the shared registry.
		// resizeActive: re-applies fit-width after concise-view toggle changes column count.
		const resizeActive = () => {
			if (!lowerPanel.classList.contains('visible')) return;
			const avail = grid.clientWidth;
			_applyFitWidth(primaryDH.hot, primaryOuterPane, avail);
			_applyFitWidth(secondaryDH.hot, secWrapper, avail);
		};
		this._splitLayouts.set(key, { primaryDHName, showSplit, hideSplit, resizeActive });

		// Fire showSplit immediately if the primary tab is currently active.
		// The 'active' class lives on the outer .tab-pane, not on hot.rootElement.
		if (primaryOuterPane.classList.contains('active')) showSplit();

		// -- Primary row → secondary auto-filter -----------------------------
		// When the user clicks a different primary-DH row while the split is
		// visible, filter the secondary panel to show only matching rows.
		// The standard afterSelectionEnd hook (DataHarmonizer.js) runs first and
		// calls crudCalculateDependentKeys synchronously, so dependent_rows is
		// already up to date by the time this hook fires.
		// setTimeout(0) defers until HOT's internal render cycle from that call
		// has settled, avoiding re-entrant render state issues.
		primaryDH.hot.addHook('afterSelectionEnd', () => {
			if (!lowerPanel.classList.contains('visible')) return;
			const report_type = $('input[name="display-main-type"]:checked').val() ?? '';
			if (report_type === 'all') return;
			setTimeout(() => {
				const secReport = this.context.dependent_rows?.get(secondaryDHName);
				if (secReport) this.context.tabFilter(secondaryDH, secReport.fkey_vals ?? {});
			}, 0);
		});

		// HOT's context-menu row operations (remove, insert) can reset the
		// hiddenColumns plugin state, causing FK columns to reappear.
		// Re-applying concise view after each structural change restores it.
		secondaryDH.hot.addHook('afterRemoveRow', () => {
			setTimeout(() => this.context.toolbar?._applyConciseView(secondaryDH), 0);
		});
		secondaryDH.hot.addHook('afterCreateRow', () => {
			setTimeout(() => this.context.toolbar?._applyConciseView(secondaryDH), 0);
		});
	}

	/**
	 * Enum tab: primary HOT on top, Permissible Values tab below.
	 */
	_initEnumSplitLayout() {
		this._initTabbedSplitLayout('Enum', [
			{ name: 'PermissibleValue', label: 'Permissible Values' },
			{ name: 'EnumSource',       label: 'Enum Source', expertOnly: true },
		], { panelId: 'enum-pv-lower-panel', splitRatio: '45%' });
	}

	/**
	 * Class tab: primary HOT on top, Slot List and Unique Keys tabs below.
	 */
	_initClassUniqueKeySplitLayout() {
		this._initTabbedSplitLayout('Class', [
			{ name: 'ClassSlotList', label: 'Slots' },
			{ name: 'UniqueKey', label: 'Unique Keys' },
		], { panelId: 'class-uk-lower-panel', splitRatio: '52%' });
	}

	/**
	 * Slot (schema-level) tab: schema.slots on top, Class Slots & Attributes below.
	 */
	_initSlotSplitLayout() {
		if (!('_slotClassFilter' in this)) this._slotClassFilter = 'All';
		if (!('_slotNameFilter' in this)) this._slotNameFilter = null;
		this._initTabbedSplitLayout('Slot', [
			{ name: 'ClassSlot', label: 'Table fields' },
		], {
			panelId: 'slot-lower-panel',
			splitRatio: '45%',
			filterProvider: (name) => {
				if (name !== 'ClassSlot') return undefined;
				// Read the currently-selected schema-level slot name to filter ClassSlot rows.
				const slotDH = this.context.dhs?.['Slot'];
				if (slotDH) {
					const sel = slotDH.hot.getSelected();
					if (sel?.length) {
						const nameCol = slotDH.slot_name_to_column['name'];
						this._slotNameFilter = slotDH.hot.getDataAtCell(sel[0][0], nameCol) || null;
					}
				}
				const filter = {};
				if (this._slotClassFilter === '__slot_filter__') {
					if (this._slotNameFilter) filter.name = this._slotNameFilter;
				} else if (this._slotClassFilter !== 'All') {
					filter.class_id = this._slotClassFilter;
				}
				return filter;
			},
		});
		this._ensureSlotClassDropdown();
	}

	/**
	 * Insert the class-filter <select> into the slot lower panel's tab strip.
	 * Called once from _initSlotSplitLayout; guarded against double-insertion.
	 */
	_ensureSlotClassDropdown() {
		const panel = document.getElementById('slot-lower-panel');
		if (!panel || panel.querySelector('.slot-class-filter')) return;
		const tabStrip = panel.querySelector('.dh-lower-tab-strip');
		if (!tabStrip) return;

		const wrapper = document.createElement('div');
		wrapper.className = 'slot-class-filter';
		wrapper.style.cssText =
			'display:inline-flex;align-items:center;align-self:center;margin-left:16px;gap:6px;';

		const lbl = document.createElement('span');
		// Use DH_TERMS for the label; fall back to 'Filter by:' if not found.
		const _terms = this.context.getDhTermVars?.() || {};
		lbl.textContent = _terms['Filter by:'] ?? 'Filter by:';
		lbl.setAttribute('data-label-template', 'Filter by:');
		lbl.style.cssText = 'font-size:0.85rem;white-space:nowrap;';

		const select = document.createElement('select');
		select.className = 'form-select form-select-sm';
		select.style.cssText = 'width:auto;min-width:120px;';

		wrapper.append(lbl, select);

		// Insert before the Add-row group so the dropdown sits between the
		// "Class Slots & Attributes" label and the Add N row(s) control.
		const addRowGroup = tabStrip.querySelector('.input-group');
		if (addRowGroup) tabStrip.insertBefore(wrapper, addRowGroup);
		else tabStrip.appendChild(wrapper);

		this._slotClassFilterSelect = select;

		select.addEventListener('change', () => {
			this._slotClassFilter = select.value;
			const dh = this.context.dhs?.['ClassSlot'];
			if (!dh) return;
			const filter = {};
			if (this._slotClassFilter === '__slot_filter__') {
				if (this._slotNameFilter) filter.name = this._slotNameFilter;
			} else if (this._slotClassFilter !== 'All') {
				filter.class_id = this._slotClassFilter;
			}
			this.context.tabFilter(dh, filter);
		});
	}

	/**
	 * Rebuild the class-filter dropdown options from the currently-loaded
	 * Class DH data.  Preserves the current selection when possible.
	 * Called from refreshMenus() on every schema load / menu refresh.
	 */
	_refreshSlotClassDropdown() {
		const select = this._slotClassFilterSelect;
		if (!select) return;
		const classDH = this.context.dhs?.['Class'];
		if (!classDH) return;

		const nameCol      = classDH.slot_name_to_column['name'];
		const schemaCol    = classDH.slot_name_to_column['schema_id'];
		const activeSchema = this.getSchemaEditorSelectedSchema();
		const previous     = select.value;

		const classNames = [];
		for (let r = 0; r < classDH.hot.countSourceRows(); r++) {
			if (classDH.hot.isEmptyRow(r)) continue;
			// Restrict to the currently selected schema (same pattern as SchemaClassMenu).
			// If no schema row is selected yet, fall back to showing all classes.
			if (activeSchema && schemaCol != null) {
				const rowSchema = classDH.hot.getSourceDataAtCell(r, schemaCol);
				if (rowSchema !== activeSchema) continue;
			}
			const name = classDH.hot.getSourceDataAtCell(r, nameCol);
			if (name) classNames.push(name);
		}
		classNames.sort();

		select.innerHTML = '';
		const _terms = this.context.getDhTermVars?.() || {};
		const allOpt = document.createElement('option');
		allOpt.value = 'All';
		allOpt.textContent = _terms['Show all classes'] ?? 'Show all classes';
		allOpt.setAttribute('data-label-template', 'Show all classes');
		select.appendChild(allOpt);
		const slotFilterOpt = document.createElement('option');
		slotFilterOpt.value = '__slot_filter__';
		slotFilterOpt.textContent = 'Selected schema slot';
		select.appendChild(slotFilterOpt);
		for (const cn of classNames) {
			const opt = document.createElement('option');
			opt.value = cn;
			opt.textContent = cn;
			select.appendChild(opt);
		}

		// Restore previous selection when it still exists; otherwise reset to All.
		if (previous && previous !== 'All' &&
				[...select.options].some(o => o.value === previous)) {
			select.value = previous;
		} else {
			select.value = 'All';
			this._slotClassFilter = 'All';
		}
	}

	/**
	 * Generic tabbed split layout: primary HOT on top (splitRatio height),
	 * secondary tab strip in the lower panel.  One secondary DH is visible at
	 * a time; all receive FK filtering regardless of which tab is active.
	 * Includes an "Add row(s)" control and column-header help delegation.
	 *
	 * @param {string}   primaryDHName    - key into this.context.dhs
	 * @param {Array}    secondarySpecs   - array of string DH names, or
	 *                                     {name, label} objects
	 * @param {object}   [options]
	 * @param {string}   [options.panelId]        - id attr on the lower panel div
	 * @param {string}   [options.splitRatio]     - primary pane height (default '45%')
	 * @param {boolean}  [options.expertOnly]     - hide panel unless expert mode on
	 * @param {Function} [options.filterProvider] - (secName) => fkey_vals | undefined.
	 *   When provided, called for each secondary DH on every primary-row selection.
	 *   Returning an object (even {}) applies that filter and bypasses dependent_rows.
	 *   Returning undefined falls back to the standard dependent_rows FK filter.
	 */
	_initTabbedSplitLayout(primaryDHName, secondarySpecs, {
		panelId,
		splitRatio = '45%',
		expertOnly = false,
		filterProvider = null,
	} = {}) {
		this._splitLayouts = this._splitLayouts ?? new Map();
		const key = `${primaryDHName}/tabbed`;
		if (this._splitLayouts.has(key)) return;

		const primaryDH = this.context.dhs?.[primaryDHName];
		// Normalize specs to {name, label} objects.
		const specs      = secondarySpecs.map(s =>
			typeof s === 'string' ? { name: s, label: s } : s);
		const secDHs     = specs.map(s => this.context.dhs?.[s.name]);
		const secNames   = specs.map(s => s.name);

		if (!primaryDH || secDHs.some(dh => !dh)) return;

		const primaryOuterPane = primaryDH.root;
		const grid = document.getElementById('data-harmonizer-grid');
		if (!primaryOuterPane || !grid) return;

		// Capture help-sidebar at init time so show/hide has a stable reference.
		const helpSidebar = primaryOuterPane.querySelector(':scope > .help-sidebar');

		// -- Build lower panel ------------------------------------------------
		const lowerPanel = document.createElement('div');
		lowerPanel.className = 'dh-lower-panel';
		if (panelId) lowerPanel.id = panelId;

		// -- Tab strip --------------------------------------------------------
		const tabStrip = document.createElement('div');
		tabStrip.className = 'dh-lower-tab-strip';

		const specExpertOnly = specs.map(s => !!s.expertOnly);

		const _terms = this.context.getDhTermVars?.() || {};
		const labels = specs.map(({ label, name }) => {
			const h = document.createElement('div');
			// Look up DH_TERMS by class name; fall back to the spec's label string.
			h.textContent = _terms[name] ?? label;
			h.className = 'dh-lower-panel-label';
			// Store class name so the LinkML-terms toggle can re-label this button.
			h.setAttribute('data-label-template', name);
			return h;
		});
		// Hide per-spec expert-only tab labels on init when expert mode is off.
		specs.forEach((spec, i) => {
			if (spec.expertOnly && !this.context.expert_user) labels[i].style.display = 'none';
		});
		labels.forEach(lbl => tabStrip.appendChild(lbl));

		// -- "All records" checkbox -- same label as Display menu, follows after tab labels --
		const showAllLabel = document.createElement('label');
		showAllLabel.className = 'dh-lower-show-all';
		const showAllCb = document.createElement('input');
		showAllCb.type = 'checkbox';
		showAllCb.className = 'dh-lower-show-all-cb';
		const showAllSpan = document.createElement('span');
		showAllSpan.textContent = 'Show all records';
		showAllLabel.appendChild(showAllCb);
		showAllLabel.appendChild(showAllSpan);
		tabStrip.appendChild(showAllLabel);

		lowerPanel.appendChild(tabStrip);

		// -- Body wrappers (one per secondary DH, only active one is visible) -
		const wrappers = secDHs.map(dh => {
			const w = document.createElement('div');
			w.className = 'dh-lower-panel-body';
			w.style.display = 'none';
			w.appendChild(dh.hot.rootElement);
			return w;
		});
		wrappers.forEach(w => lowerPanel.appendChild(w));
		grid.appendChild(lowerPanel);

		// Hide main tab-bar entries for all embedded secondary DHs.
		for (const name of secNames) {
			const tabItem = document.getElementById(`tab-bar-${name}`);
			if (tabItem) tabItem.style.display = 'none';
		}

		let activeTabIdx = 0;

		// -- Fit-width helper -------------------------------------------------
		const _applyFitWidth = (hot, wrapperEl, maxW) => {
			const content = hot.getContentWidth?.();
			const w = Math.min(content || maxW, maxW);
			hot.rootElement?.style.setProperty('width', w + 'px', 'important');
			if (wrapperEl) {
				wrapperEl.style.setProperty('width', w + 'px', 'important');
				wrapperEl.style.alignSelf = 'flex-start';
			}
		};

		// -- Activate one secondary tab ----------------------------------------
		// -- Footer "Add" dropdown updater ------------------------------------
		// Builds the one-or-two-item target list for the footer's Add dropdown.
		// Primary is always present; the active secondary appears only when its
		// FK dependencies are currently satisfied (a parent row is selected).
		const updateFooterTargets = (selectName = null) => {
			const footer = this.context.footer;
			if (!footer) return;
			const primaryLabel = _terms[primaryDHName] ?? primaryDHName;
			const targets = [{ name: primaryDHName, label: primaryLabel }];
			let secEligibleName = null;

			if (lowerPanel.classList.contains('visible')) {
				const secDH = secDHs[activeTabIdx];
				const isExpertOnly = specExpertOnly[activeTabIdx];
				if (secDH && (!isExpertOnly || this.context.expert_user)) {
					const parents = this.context.crudGetParents?.(secDH.template_name) ?? {};
					let eligible = true;
					if (Object.keys(parents).length > 0) {
						const [, errors] = this.context.crudGetForeignKeyValues?.(parents) ?? [null, true];
						eligible = !errors;
					}
					if (eligible) {
						const secLabel = _terms[secNames[activeTabIdx]] ?? specs[activeTabIdx].label;
						targets.push({ name: secNames[activeTabIdx], label: secLabel });
						secEligibleName = secNames[activeTabIdx];
					}
				}
			}
			footer.updateAddRowTargets(targets, selectName ?? secEligibleName);
		};

		// -- Secondary-tab FK eligibility helper -----------------------------
		// Returns true when the secondary at idx may receive new rows (FK satisfied)
		// OR when "Show all records" is checked for that tab.
		const _secIsEligible = (idx) => {
			if (this._getTabShowAll(secNames[idx])) return true;
			const dh = secDHs[idx];
			if (!dh) return false;
			const parents = this.context.crudGetParents?.(dh.template_name) ?? {};
			if (Object.keys(parents).length === 0) return true;
			const [, errors] = this.context.crudGetForeignKeyValues?.(parents) ?? [null, true];
			return !errors;
		};

		// Update the disabled state of every secondary tab label to reflect FK eligibility.
		const _updateSecLabelStates = () => {
			specs.forEach((_, i) => {
				const eligible = _secIsEligible(i);
				labels[i].classList.toggle('disabled', !eligible);
			});
		};

		const activateSecondaryTab = (idx) => {
			activeTabIdx = idx;
			const avail = grid.clientWidth;
			labels.forEach((lbl, i) => lbl.classList.toggle('active', i === idx));
			wrappers.forEach((w, i) => { w.style.display = i === idx ? 'block' : 'none'; });
			const dh = secDHs[idx];
			dh.hot.render();
			dh.hot.refreshDimensions();
			this.context.toolbar?._applyConciseView(dh);
			_applyFitWidth(dh.hot, wrappers[idx], avail);
			// Sync the "Show all records" checkbox to this tab's state.
			showAllCb.checked = this._getTabShowAll(secNames[idx]);
			updateFooterTargets(secNames[idx]);
		};

		// Wire label clicks.
		labels.forEach((lbl, i) => {
			lbl.addEventListener('click', () => {
				if (!lowerPanel.classList.contains('visible')) return;
				activateSecondaryTab(i);
			});
		});

		// -- "Show all records" checkbox change handler -----------------------
		showAllCb.addEventListener('change', () => {
			const name = secNames[activeTabIdx];
			const dh   = secDHs[activeTabIdx];
			const checked = showAllCb.checked;
			this._setTabShowAll(name, checked);
			if (checked) {
				this.context.tabFilter(dh, {});
			} else {
				const report = this.context.dependent_rows?.get(name);
				this.context.tabFilter(dh, report?.fkey_vals ?? {});
			}
			_updateSecLabelStates();
			updateFooterTargets(secNames[activeTabIdx]);
		});

		// -- Column-header help delegation -------------------------------------
		// hot.rootElement was reparented into lowerPanel so clicks no longer
		// bubble to dh.root where the original handler lives.
		// Open the field-description popup -- same behaviour as clicking a primary
		// table column header (which uses the jQuery handler in DataHarmonizer.js).
		$(lowerPanel).on('click', '.secondary-header-text', (e) => {
			const field_reference = $(e.currentTarget)
				.parents('.secondary-header-cell').attr('data-ref');
			const dh = secDHs[activeTabIdx];
			const field = dh.slots?.find(f => f.title === field_reference);
			if (!field) return;
			$('#field-description-text').html(dh.getComment(field));
			$('#field-description-modal').modal('show');
		});

		// -- Show / hide helpers ----------------------------------------------
		const showSplit = () => {
			if (expertOnly && !this.context.expert_user) return;

			grid.querySelectorAll('.dh-lower-panel.visible').forEach(p => {
				if (p !== lowerPanel) p.classList.remove('visible');
			});
			grid.classList.add('dh-split-active');
			lowerPanel.classList.add('visible');
			primaryOuterPane.style.setProperty('height', splitRatio, 'important');
			lowerPanel.style.top = `calc(${splitRatio} + 6px)`;

			if (helpSidebar && helpSidebar.parentNode !== grid) grid.appendChild(helpSidebar);

			setTimeout(() => {
				primaryDH.hot.refreshDimensions();
				const avail = grid.clientWidth;
				_applyFitWidth(primaryDH.hot, primaryOuterPane, avail);
				activateSecondaryTab(activeTabIdx);

				// Apply per-tab FK filter to each secondary (independent of primary show-all).
				for (const name of secNames) {
					if (!this._getTabShowAll(name)) {
						const report = this.context.dependent_rows?.get(name);
						const dh     = this.context.dhs?.[name];
						if (report && dh) this.context.tabFilter(dh, report.fkey_vals ?? {});
					}
				}
				_updateSecLabelStates();
				updateFooterTargets();
			}, 100);
		};

		const hideSplit = () => {
			lowerPanel.classList.remove('visible');
			if (!grid.querySelector('.dh-lower-panel.visible')) {
				grid.classList.remove('dh-split-active');
			}
			primaryOuterPane.style.removeProperty('height');
			primaryOuterPane.style.removeProperty('width');
			for (const wrapper of wrappers) {
				wrapper.style.removeProperty('width');
				wrapper.style.removeProperty('align-self');
			}
			if (helpSidebar && helpSidebar.parentNode === grid) primaryOuterPane.appendChild(helpSidebar);
		};

		// -- Shared tab-change listeners (registered once per SchemaEditor) -----
		if (!this._splitTabListenerRegistered) {
			this._splitTabListenerRegistered = true;

			// Pre-transition: sync hidden radio + primary show-all checkbox to the
			// incoming tab's per-tab show-all state BEFORE AppContext's
			// shown.bs.tab fires refreshTabDisplay(), so it reads the correct value.
			// Also show/hide the bar: only relevant for tabs that have a parent FK
			// (Class, Slot, Enum, Annotation) -- not for root tabs (Schema, Translation).
			$('#data-harmonizer-tabs').on('show.bs.tab.dh-show-all', 'a', (e) => {
				const tabName = e.target.getAttribute('data-name');
				const showAll = this._getTabShowAll(tabName);
				$('#display-all-records-radio').prop('checked', showAll);
				$('#display-records-by-key-radio').prop('checked', !showAll);
				$('#show-all-records-cb').prop('checked', showAll);
				const hasParents = Object.keys(this.context.crudGetParents?.(tabName) ?? {}).length > 0;
				const bar = document.getElementById('dh-primary-show-all');
				if (bar) bar.style.display = hasParents ? '' : 'none';
			});

			// Pre-transition: remove all split layouts BEFORE Bootstrap adds .active to
			// the incoming tab pane.  This prevents the CSS rule
			//   #data-harmonizer-grid.dh-split-active > .tab-pane.active { height:45% }
			// from briefly applying to non-split tabs (Annotation, Translation), which
			// caused HOT to cache the wrong (half-height) viewport during its render.
			$('#data-harmonizer-tabs').on('show.bs.tab.dh-split-pre', 'a', () => {
				for (const [, layout] of this._splitLayouts) {
					layout.hideSplit();
				}
			});

			$('#data-harmonizer-tabs').on('shown.bs.tab.dh-split', 'a', (e) => {
				const tabName = e.target.getAttribute('data-name');
				// hideSplit() already called in show.bs.tab.dh-split-pre above.
				let matched = false;
				for (const [, layout] of this._splitLayouts) {
					if (layout.primaryDHName === tabName) { layout.showSplit(); matched = true; }
				}
				// For standalone primary tabs not part of any split layout (e.g. Annotation),
				// update the footer directly since no showSplit() runs for them.
				if (!matched) {
					this._updateFooterForTab(tabName);
					// hideSplit() ran in show.bs.tab, so the container is already full-height
					// before Bootstrap fires shown.bs.tab.  One frame is still needed to let
					// the browser flush the reflow before HOT recalculates its viewport.
					setTimeout(() => {
						this.context.getCurrentDataHarmonizer()?.hot?.refreshDimensions();
					}, 0);
				}

				this.context.getCurrentDataHarmonizer()
					?.hot?.rootElement?.style.setProperty('width', 'fit-content', 'important');
			});
		}

		// resizeActive: re-applies fit-width after concise-view toggle.
		const resizeActive = () => {
			if (!lowerPanel.classList.contains('visible')) return;
			const avail = grid.clientWidth;
			_applyFitWidth(primaryDH.hot, primaryOuterPane, avail);
			activateSecondaryTab(activeTabIdx);
		};

		// updateExpertTabs: show/hide per-spec expert-only labels; fall back to
		// first non-expert tab if the active tab becomes hidden.
		const updateExpertTabs = (expert_user) => {
			if (!specExpertOnly.some(Boolean)) return; // no per-spec gating in this layout
			specs.forEach((spec, i) => {
				if (!spec.expertOnly) return;
				labels[i].style.display = expert_user ? '' : 'none';
			});
			// If the currently active tab just became hidden, switch to the first visible one.
			if (!expert_user && specExpertOnly[activeTabIdx]) {
				const firstVisible = specs.findIndex((_, i) => !specExpertOnly[i]);
				if (firstVisible >= 0) activateSecondaryTab(firstVisible);
			}
		};

		this._splitLayouts.set(key, { primaryDHName, showSplit, hideSplit, resizeActive, updateExpertTabs });

		if (primaryOuterPane.classList.contains('active')) showSplit();

		// -- Primary row → secondary auto-filter -----------------------------
		primaryDH.hot.addHook('afterSelectionEnd', () => {
			if (!lowerPanel.classList.contains('visible')) return;
			setTimeout(() => {
				// Skip while the primary editor is open.  With rapid double-clicks,
				// the deferred tabFilter from the first click's afterSelectionEnd
				// fires after the second click has opened the inline editor.
				// tabFilter calls render() on the secondary DH which triggers
				// HOT's internal listen() → unlisten-all, blurring the primary editor.
				if (primaryDH.hot.getActiveEditor()?.isOpened()) return;
				for (const name of secNames) {
					const dh = this.context.dhs?.[name];
					if (!dh) continue;
					// filterProvider, when set, supplies fkey_vals directly (bypasses
					// dependent_rows and per-tab state).  undefined means use the default.
					const override = filterProvider ? filterProvider(name) : undefined;
					if (override !== undefined) {
						this.context.tabFilter(dh, override);
					} else if (!this._getTabShowAll(name)) {
						// Per-tab state: only FK-filter when this secondary is not in show-all mode.
						const report = this.context.dependent_rows?.get(name);
						if (report) this.context.tabFilter(dh, report.fkey_vals ?? {});
					}
				}
				// Refresh dropdown and disabled states -- FK eligibility may have changed.
				_updateSecLabelStates();
				updateFooterTargets();
			}, 0);
		});

		// -- Re-apply concise view after row insert/remove --------------------
		for (const dh of secDHs) {
			dh.hot.addHook('afterRemoveRow', () => {
				setTimeout(() => this.context.toolbar?._applyConciseView(dh), 0);
			});
			dh.hot.addHook('afterCreateRow', () => {
				setTimeout(() => this.context.toolbar?._applyConciseView(dh), 0);
			});
		}

		// -- Search-target focus tracking -------------------------------------
		// When the user clicks a cell in a secondary HOT, make the search field
		// operate on that DH so < / > navigation works within the secondary table.
		// Clicking back in the primary HOT restores it as the search target.
		const retriggerSearch = () => {
			if ($('#search-field').val()) $('#search-field').trigger('search');
		};
		// Use native mousedown (not afterSelectionEnd) so clicking the primary HOT
		// always clears the secondary search target, even when the same cell is
		// already selected (afterSelectionEnd doesn't fire in that case).
		// Also set a lock flag: tabFilter's resumeExecution() causes HOT to re-fire
		// afterSelectionEnd on secondary DHs (sometimes with shifted visual-row
		// coords that bypass the deduplication guard in DataHarmonizer.js:894).
		// We want to ignore those HOT-internal re-fires after the user clicked
		// primary, so the lock stays set until the user explicitly clicks secondary.
		primaryOuterPane.addEventListener('mousedown', () => {
			this._primarySearchFocusLock = true;
			// When a secondary DH had an open editor and the user clicks the primary
			// pane, HOT's finishEditing() schedules listen()/rootElement.focus() via
			// rAF/setTimeout that would steal focus back to the secondary DH.
			// Calling unlisten() here (capture phase, before HOT's own handlers)
			// cancels that deferred focus reclaim so keyboard input stays in primary.
			for (const secDH of secDHs) {
				secDH.hot.unlisten();
			}
			if (this.currentSearchDH != null) {
				this.currentSearchDH = null;
				retriggerSearch();
			}
		}, { capture: true });
		for (const secDH of secDHs) {
			// Clear the lock when the user actually clicks in a secondary HOT.
			// Also unlisten the primary DH so its deferred listen()/rootElement.focus()
			// (scheduled when its editor closed) cannot steal focus back from secondary.
			secDH.hot.rootElement.addEventListener('mousedown', () => {
				this._primarySearchFocusLock = false;
				primaryDH.hot.unlisten();
			}, { capture: true });
			secDH.hot.addHook('afterSelectionEnd', (row, column) => {
				// If the primary HOT was the last thing clicked, this afterSelectionEnd
				// is a HOT-internal re-fire from tabFilter's resumeExecution() -- ignore it.
				if (this._primarySearchFocusLock) return;
				if (this.currentSearchDH !== secDH) {
					this.currentSearchDH = secDH;
					retriggerSearch();
				}
				// Mirror primary table behaviour: update the shared help sidebar when a
				// secondary cell is clicked.  The sidebar may be reparented to the grid
				// container during showSplit(); setContent() updates content without
				// opening it, so Column Help only appears if the user has opened it.
				if (column >= 0 && secDH.slots?.[column] && primaryDH.helpSidebar) {
					primaryDH.helpSidebar.setContent(secDH.getComment(secDH.slots[column]));
				}
			});
		}
	}

	/**
	 * Schema tab: primary HOT on top, Prefix / Setting / Extension tabs below.
	 * Expert-only (hidden when expert mode is off).
	 */
	_initSchemaTabSplitLayout() {
		this._initTabbedSplitLayout('Schema', [
			{ name: 'Prefix',    label: 'Prefix' },
			{ name: 'Setting',   label: 'Setting' },
			{ name: 'Extension', label: 'Extension' },
		], { panelId: 'schema-lower-panel', splitRatio: '45%', expertOnly: true });
	}

	/**
	 * Called by Toolbar.js after concise-view is toggled.
	 * Re-applies fit-width sizing to every currently visible split panel so that
	 * adding or removing FK columns (schema_id etc.) resizes the HOT boxes
	 * accordingly -- both primary and secondary HOTs.
	 */
	_resizeActiveSplitPanels() {
		if (!this._splitLayouts) return;
		// Delay so HOT's column-visibility update has time to repaint before we
		// read scrollWidth.
		setTimeout(() => {
			for (const [, layout] of this._splitLayouts) {
				layout.resizeActive?.();
			}
		}, 50);
	}

	/**
	 * Update the footer "Add row(s)" dropdown for a standalone top-level tab
	 * that is not the primary of any split layout (e.g. Annotation, Translation).
	 * @param {string} tabName
	 */
	_updateFooterForTab(tabName) {
		const footer = this.context.footer;
		if (!footer) return;
		const dh = this.context.dhs?.[tabName];
		if (!dh) { footer.updateAddRowTargets([]); return; }
		const terms = this.context.getDhTermVars?.() || {};
		const label = terms[tabName] ?? tabName;
		footer.updateAddRowTargets([{ name: tabName, label }], tabName);
	}

	/**
	 * Called by Toolbar.js when the expert-mode checkbox is toggled.
	 * Shows or hides any expert-gated lower panels (e.g. the Schema tab's
	 * Prefix / Setting panel) to mirror the old tab-bar show/hide behaviour.
	 *
	 * @param {boolean} expert_user - new value of expert mode
	 */
	updateExpertSplitVisibility(expert_user) {
		// Panel-level expert-only: Schema lower panel (entire panel shown/hidden).
		const schemaLayout = this._splitLayouts?.get('Schema/tabbed');
		if (schemaLayout) {
			if (expert_user) {
				// Show the lower panel only if the Schema tab is currently active.
				const schemaDH = this.context.dhs?.Schema;
				if (schemaDH?.root?.classList.contains('active')) schemaLayout.showSplit();
			} else {
				schemaLayout.hideSplit();
			}
		}

		// Per-spec expert-only tabs: show/hide individual tab labels within any panel.
		if (this._splitLayouts) {
			for (const [, layout] of this._splitLayouts) {
				layout.updateExpertTabs?.(expert_user);
			}
		}
	}

	/**
	 * Inject the Translation tab nav-link and pane into the Bootstrap tab strip
	 * once. Guarded so repeated calls (e.g. from refreshMenus) are no-ops.
	 */
	_ensureTranslationTab() {
		if (document.getElementById('translation-tab-btn')) return;

		const li = document.createElement('li');
		li.className = 'nav-item disabled';
		li.id = 'tab-bar-Translation';
		// Hidden unless expert-user mode is on; disabled until a schema row is selected.
		if (!this.context.expert_user) li.style.display = 'none';
		li.innerHTML = `<a class="nav-link disabled" id="translation-tab-btn"
				href="#translation-tab-pane" data-toggle="tab" role="tab">Translation</a>`;
		document.getElementById('data-harmonizer-tabs').appendChild(li);

		const pane = document.createElement('div');
		pane.id = 'translation-tab-pane';
		pane.className = 'tab-pane fade';
		pane.innerHTML = `
			<div style="display:flex;flex-direction:column;height:100%">
				<div id="translation-filter-bar"
						 class="px-2 py-1 border-bottom bg-white align-items-center flex-wrap gap-2"
						 style="flex-shrink:0;display:none">
					<label class="mb-0 fw-semibold small" for="translation-filter-select">Show translations for:</label>
					<select id="translation-filter-select" class="form-select form-select-sm mx-2" style="width:auto">
						<option value="all">All</option>
						<option value="schema" selected>Schema</option>
						<option value="schema_slots" data-label-template="Schema slots library">Schema slots library</option>
						<option value="classes" data-label-template="Classes">Classes</option>
						<option value="slots" data-label-template="Class slots and attributes">Class slots and attributes</option>
						<option value="enums" data-label-template="Enumerations">Enumerations</option>
						<option value="forms" data-label-template="Forms">Forms</option>
					</select>
					<label class="form-check form-check-inline mb-0 small border-start ms-2 ps-2" style="cursor:pointer;user-select:none">
						<input type="checkbox" id="translation-pivot-cb" class="form-check-input"> Pivot by language
					</label>
					<div id="translation-tab-locale-controls"
							 class="border-start ms-1 ps-2 d-flex flex-wrap align-items-center gap-2"></div>
				</div>
				<div id="translation-status-msg" class="px-3 py-2 text-muted small border-bottom bg-white" style="flex-shrink:0;display:none"></div>
				<div id="translation-tab-hot-container" style="flex:1;min-height:0;overflow:hidden;"></div>
			</div>`;
		document.getElementById('data-harmonizer-grid').appendChild(pane);

		document.getElementById('translation-filter-select').addEventListener('change', () => {
			this._applyTranslationFilter();
		});

		document.getElementById('translation-pivot-cb').addEventListener('change', () => {
			this.translationHiddenLocaleCols = new Set();
			this._applyTranslationFilter();
		});

		document.getElementById('translation-tab-locale-controls').addEventListener('change', (e) => {
			const cb = e.target.closest('.translation-locale-cb');
			if (!cb || !this.translationTabHot) return;
			const colIdx = parseInt(cb.dataset.colIdx);
			if (cb.checked) {
				this.translationHiddenLocaleCols?.delete(colIdx);
			} else {
				(this.translationHiddenLocaleCols ??= new Set()).add(colIdx);
			}
			const val = document.getElementById('translation-filter-select')?.value || 'all';
			this.translationTabHot.updateSettings({
				hiddenColumns: { columns: this._translationHiddenCols(val), indicators: false },
			});
			this.translationTabHot.render();
		});

		// Rebuild grid whenever the tab becomes active -- English content on other
		// tabs may have changed since the last visit.
		$('#translation-tab-btn').on('shown.bs.tab', () => {
			this.translationCurrentSchema = null; // force rebuild regardless of schema
			this._refreshTranslationTab();
			// Hide the "Add row(s)" control -- it has no meaning for the Translation tab.
			// Hiding the entire footer would collapse the layout and push content off-screen.
			$('#add-row').closest('.input-group').addClass('d-none');
			// Clear the dropdown so it doesn't suggest adding to a table while hidden.
			this.context.footer?.updateAddRowTargets([]);
		});
		// Restore the add-rows control when the user switches away from the Translation tab.
		// The incoming tab's showSplit handler will repopulate the dropdown.
		$('#translation-tab-btn').on('hide.bs.tab', () => {
			$('#add-row').closest('.input-group').removeClass('d-none');
		});
	}
	// ---------------------------------------------------------------------------
	// Statistics report tab
	// ---------------------------------------------------------------------------

	/**
	 * Inject the Statistics tab nav-link and pane into the Bootstrap tab strip
	 * once, prepended so it is the first (default) tab in Schema view.
	 * Guarded so repeated calls are no-ops.
	 */
	_ensureStatisticsTab() {
		// Statistics is embedded as the first tab in the Schema lower panel,
		// before Prefix / Setting / Extension.  The panel is built by
		// _initSchemaTabSplitLayout (called just before this method).
		if (document.getElementById('statistics-lower-pane')) return;

		const lowerPanel = document.getElementById('schema-lower-panel');
		if (!lowerPanel) return;

		const tabStrip = lowerPanel.querySelector('.dh-lower-tab-strip');
		if (!tabStrip) return;

		// -- Label ---------------------------------------------------------------
		const lbl = document.createElement('div');
		lbl.textContent = 'Statistics';
		lbl.className = 'dh-lower-panel-label';
		lbl.id = 'statistics-lower-label';
		// Prepend before all existing labels (Prefix / Setting / Extension).
		tabStrip.insertBefore(lbl, tabStrip.firstChild);

		// -- Body pane -----------------------------------------------------------
		const pane = document.createElement('div');
		pane.className = 'dh-lower-panel-body';
		pane.id = 'statistics-lower-pane';
		pane.style.cssText = 'display:none;overflow-y:auto;';
		// Insert before the first HOT wrapper so Statistics is index 0 among bodies.
		const firstBody = lowerPanel.querySelector('.dh-lower-panel-body');
		if (firstBody) lowerPanel.insertBefore(pane, firstBody);
		else           lowerPanel.appendChild(pane);

		// -- Click: activate Statistics ------------------------------------------
		lbl.addEventListener('click', () => {
			if (!lowerPanel.classList.contains('visible')) return;
			this._activateStatisticsPane();
		});

		// -- Deactivate Statistics when another lower-panel label is clicked ------
		// Capture phase ensures we run before the existing per-label click handlers
		// (registered inside the _initTabbedSplitLayout closure) so the DOM is
		// consistently cleaned up before they activate their own tab.
		lowerPanel.addEventListener('click', (e) => {
			const clicked = e.target.closest('.dh-lower-panel-label');
			if (!clicked || clicked.id === 'statistics-lower-label') return;
			document.getElementById('statistics-lower-label')?.classList.remove('active');
			const sp = document.getElementById('statistics-lower-pane');
			if (sp) sp.style.display = 'none';
			// Restore the "Show all records" checkbox (hidden while Statistics is active).
			const showAll = lowerPanel.querySelector('.dh-lower-show-all');
			if (showAll) showAll.style.visibility = '';
		}, true);

		// -- Make Statistics the default visible tab when Schema opens -----------
		// Wrap layout.showSplit so Statistics is activated after the internal
		// 100ms HOT-activation timeout (activateSecondaryTab) settles.
		const layout = this._splitLayouts?.get('Schema/tabbed');
		if (layout && !layout._statisticsDefault) {
			layout._statisticsDefault = true;
			const origShowSplit = layout.showSplit;
			layout.showSplit = () => {
				origShowSplit();
				setTimeout(() => {
					if (document.getElementById('schema-lower-panel')
							?.classList.contains('visible'))
						this._activateStatisticsPane();
				}, 110);
			};
		}

		// -- Reset to Statistics on every Schema row selection -------------------
		// Also disables the label when the selected row is blank.
		const schemaDH = this.context.dhs?.Schema;
		if (schemaDH?.hot) {
			schemaDH.hot.addHook('afterSelectionEnd', () => {
				if (!lowerPanel.classList.contains('visible')) return;
				setTimeout(() => this._activateStatisticsPane(), 0);
			});
		}
	}

	/**
	 * Show and populate the Statistics pane inside the Schema lower panel.
	 * Deactivates any currently active secondary tab first.
	 */
	_activateStatisticsPane() {
		const lowerPanel = document.getElementById('schema-lower-panel');
		if (!lowerPanel) return;

		// Determine whether a valid (non-blank) schema row is selected.
		const schemaDH = this.context.dhs?.Schema;
		const sel  = schemaDH?.hot?.getSelected()?.[0];
		const pr   = sel != null ? (schemaDH.hot.toPhysicalRow(sel[0]) ?? -1) : -1;
		const nameCol = schemaDH?.slot_name_to_column?.['name'] ?? -1;
		const schemaName = pr >= 0 && nameCol >= 0
			? String(schemaDH.hot.getSourceDataAtCell(pr, nameCol) ?? '').trim()
			: '';
		const isBlank = !schemaName;

		// Deactivate all labels and hide all wrappers.
		lowerPanel.querySelectorAll('.dh-lower-panel-label')
			.forEach(l => l.classList.remove('active'));
		lowerPanel.querySelectorAll('.dh-lower-panel-body')
			.forEach(w => { w.style.display = 'none'; });

		// Activate Statistics label; disable it when no schema is selected.
		const lbl = document.getElementById('statistics-lower-label');
		if (lbl) {
			lbl.classList.toggle('disabled', isBlank);
			lbl.classList.add('active');
		}

		const pane = document.getElementById('statistics-lower-pane');
		if (pane) {
			pane.innerHTML = isBlank
				? '<p class="text-muted small" style="padding:1rem 1.4rem;">No schema selected.</p>'
				: this._buildStatisticsHtml();
			pane.style.display = 'block';
		}

		// Hide "Show all records" -- it has no meaning for the Statistics pane.
		const showAll = lowerPanel.querySelector('.dh-lower-show-all');
		if (showAll) showAll.style.visibility = 'hidden';
	}

	/**
	 * Build/refresh the Statistics tab content and activate the tab.
	 *
	 * @param {Object} [propUsageStats] - optional property-usage stats from
	 *   buildSchemaFromOwlData().  When provided, caches it and shows the
	 *   property coverage table.  When omitted, the last cached stats (if any)
	 *   are shown alongside fresh schema-level counts.
	 */
	renderStatisticsTab(propUsageStats) {
		this._ensureStatisticsTab();
		if (propUsageStats !== undefined) {
			// Key stats by schema name so switching schemas shows the correct
			// per-schema property coverage table.
			const schemaDh = this.context?.dhs?.['Schema'];
			const c   = schemaDh?.slot_name_to_column ?? {};
			const sel = schemaDh?.hot?.getSelected()?.[0];
			const r   = sel ? sel[0] : 0;
			const name = String(schemaDh?.hot?.getSourceDataAtCell(r, c['name'] ?? -1) ?? '').trim();
			if (name) this._propUsageStatsBySchema[name] = propUsageStats;
		}

		// Update content in place; do not force-activate the pane so that a
		// background schema load does not steal focus from the user's active tab.
		const pane = document.getElementById('statistics-lower-pane');
		if (pane) pane.innerHTML = this._buildStatisticsHtml();
	}

	/**
	 * Store duplicate label data from an OWL data load and refresh Statistics.
	 * Called by Toolbar.openOwlDataFile after parseRobotOfn completes.
	 *
	 * @param {Array} list  [{label, entries:[{iri,tabs:[]}]}]
	 */
	setOwlDuplicateLabels(list) {
		this._owlDuplicateLabels = Array.isArray(list) ? list : [];
		this.renderStatisticsTab();
	}

	/**
	 * Store NamedIndividual type issue data from an OWL data load and refresh Statistics.
	 * Called by Toolbar.openOwlDataFile after parseRobotOfn completes.
	 *
	 * @param {Array} list  [{label, iri, issues:[{propLabel, rangeLabel, typeLabel?, issue}]}]
	 */
	setOwlTypeIssues(list) {
		this._owlTypeIssues = Array.isArray(list) ? list : [];
		this.renderStatisticsTab();
	}

	/**
	 * Set both quality-issue fields from an OWL schema import in one call,
	 * triggering a single Statistics re-render.
	 * Called by Toolbar._runOwlImportWizard after analyzeOwlQuality().
	 *
	 * @param {{ duplicateLabels: Array, typeIssueIndividuals: Array }} quality
	 */
	setOwlImportQuality(quality) {
		this._owlDuplicateLabels = Array.isArray(quality?.duplicateLabels)      ? quality.duplicateLabels      : [];
		this._owlTypeIssues      = Array.isArray(quality?.typeIssueIndividuals) ? quality.typeIssueIndividuals : [];
		this.renderStatisticsTab();
	}

	/**
	 * Generate the Statistics pane HTML from the current Schema Editor state
	 * plus any cached OWL-import property-usage stats.
	 */
	_buildStatisticsHtml() {
		const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

		// -- Schema overview from the Schema DH ------------------------------
		const dhs = this.context?.dhs ?? {};
		const schemaDh = dhs['Schema'];
		let schemaName = '', schemaTitle = '', schemaVersion = '', schemaApp = '';
		if (schemaDh?.hot) {
			const sel = schemaDh.hot.getSelected()?.[0];
			const r   = sel ? sel[0] : 0;
			const c   = schemaDh.slot_name_to_column ?? {};
			const get = k => String(schemaDh.hot.getSourceDataAtCell(r, c[k] ?? -1) ?? '').trim();
			schemaName    = get('name');
			schemaTitle   = get('title') || schemaName;
			schemaVersion = get('version');
			schemaApp     = get('application');
		}
		// 'application' is stored as a schema-level annotation (annotation_type:'schema',
		// name:'application'), not as a Schema DH column, so look it up from the Annotation DH.
		if (!schemaApp && schemaName) {
			const annotDh = dhs['Annotation'];
			if (annotDh?.hot) {
				const ac    = annotDh.slot_name_to_column ?? {};
				const nRows = annotDh.hot.countRows();
				for (let r = 0; r < nRows; r++) {
					const sid  = String(annotDh.hot.getSourceDataAtCell(r, ac['schema_id']      ?? -1) ?? '').trim();
					const atyp = String(annotDh.hot.getSourceDataAtCell(r, ac['annotation_type']?? -1) ?? '').trim();
					const anam = String(annotDh.hot.getSourceDataAtCell(r, ac['name']           ?? -1) ?? '').trim();
					const aval = String(annotDh.hot.getSourceDataAtCell(r, ac['value']          ?? -1) ?? '').trim();
					if (sid === schemaName && atyp === 'schema' && anam === 'application') {
						schemaApp = aval;
						break;
					}
				}
			}
		}

		// -- Schema Editor DH row counts (filtered to the selected schema) ----
		const countDhRows = name => {
			const dh = dhs[name];
			if (!dh?.hot) return 0;
			const schemaCol = dh.schema_name_column ?? -1;
			if (schemaCol < 0 || !schemaName) return Math.max(0, dh.hot.countRows());
			let count = 0;
			const nRows = dh.hot.countRows();
			for (let r = 0; r < nRows; r++) {
				if (String(dh.hot.getSourceDataAtCell(r, schemaCol) ?? '').trim() === schemaName)
					count++;
			}
			return count;
		};
		const classCount = countDhRows('Class');
		const slotCount  = countDhRows('Slot');
		const enumCount  = countDhRows('Enum');
		const pvCount    = countDhRows('PermissibleValue');

		const badge = (label, n) =>
			`<div style="display:inline-flex;flex-direction:column;align-items:center;
				min-width:5rem;padding:0.4rem 0.9rem;border:1px solid #dee2e6;border-radius:6px;
				background:#f8f9fa;margin-right:0.6rem;margin-bottom:0.5rem;">
				<span style="font-size:1.3em;font-weight:600;color:#333;">${n}</span>
				<span style="font-size:0.78em;color:#666;">${esc(label)}</span>
			</div>`;

		const appBadge = schemaApp
			? `<span style="background:#e9f4ff;border-radius:3px;padding:1px 6px;
					font-size:0.8em;font-weight:500;color:#0066aa;">${esc(schemaApp)}</span> `
			: '';

		const headerHtml =
			`<h5 style="margin-bottom:0.3rem;">${esc(schemaTitle || '(unnamed schema)')}</h5>
			<p style="color:#888;font-size:0.85em;margin-bottom:0.9rem;">
				${appBadge}${esc(schemaName)}${schemaVersion ? ' &nbsp;&middot;&nbsp; v' + esc(schemaVersion) : ''}
			</p>
			<div style="margin-bottom:1.1rem;">
				${badge('Classes', classCount)}${badge('Slots', slotCount)}${badge('Enums', enumCount)}${badge('Permissible values', pvCount)}
			</div>`;

		// -- Property coverage table (OWL import stats, keyed per schema) ----
		const stats = schemaName ? (this._propUsageStatsBySchema[schemaName] ?? null) : null;
		let propSectionHtml = '';

		// When no OWL-import stats exist for a robot schema, build a structural
		// property list from the Annotation DH (schema-level slot robot annotations).
		// Only SC object properties are shown here (annotation/data props are excluded
		// because they would include noisy standard annotation slots like label/definition).
		if (!stats && schemaApp === 'robot' && schemaName) {
			const annotDh = dhs['Annotation'];
			if (annotDh?.hot) {
				const ac = annotDh.slot_name_to_column ?? {};
				const nRows = annotDh.hot.countRows();
				const objProps = [], dataProps = [];
				for (let r = 0; r < nRows; r++) {
					const sid  = String(annotDh.hot.getSourceDataAtCell(r, ac['schema_id']      ?? -1) ?? '').trim();
					const atyp = String(annotDh.hot.getSourceDataAtCell(r, ac['annotation_type']?? -1) ?? '').trim();
					const anam = String(annotDh.hot.getSourceDataAtCell(r, ac['name']           ?? -1) ?? '').trim();
					const aval = String(annotDh.hot.getSourceDataAtCell(r, ac['value']          ?? -1) ?? '').trim();
					const snam = String(annotDh.hot.getSourceDataAtCell(r, ac['slot_name']      ?? -1) ?? '').trim();
					if (sid !== schemaName) continue;
					if (atyp !== 'slot') continue;
					if (anam !== 'robot') continue;
					if (!snam || !aval) continue;
					// SC object properties: "SC 'propLabel' some % SPLIT=|"
					if (/^SC '/.test(aval)) objProps.push(snam);
					// Data properties from OWL restrictions: use a SC_PROP-style pattern
					// (excludes standard annotation slots like AL rdfs:label@en which match A/AL)
					else if (/^(A|AL) /.test(aval) && !/^(A|AL) (rdfs:|IAO:|dcterms:|oboInOwl:|obo:|skos:)/.test(aval)) dataProps.push(snam);
				}
				if (objProps.length || dataProps.length) {
					const liItems = items => items.map(n => `<li style="font-size:0.88em;">${esc(n)}</li>`).join('');
					const objHtml = objProps.length
						? `<strong style="font-size:0.85em;">Object Properties</strong><ul style="margin:0.2rem 0 0.6rem;padding-left:1.4rem;">${liItems(objProps)}</ul>` : '';
					const datHtml = dataProps.length
						? `<strong style="font-size:0.85em;">Data Properties</strong><ul style="margin:0.2rem 0 0;padding-left:1.4rem;">${liItems(dataProps)}</ul>` : '';
					propSectionHtml =
						`<hr style="border-color:#dee2e6;margin:0.8rem 0;">
						<h6 style="margin-bottom:0.4rem;color:#444;">Object properties
							<span style="font-size:0.8em;font-weight:400;color:#888;">(schema structure — load OWL to see coverage counts)</span>
						</h6>
						${objHtml}${datHtml}`;
				}
			}
		}

		if (stats) {
			const { columns, rows, warnings } = stats;

			const headerCols = columns.map(col => {
					const name = col.isPrmt
						? `<span style="font-weight:400;">${esc(col.className)}</span>`
						: esc(col.className);
					return `<th style="text-align:center;padding:2px 8px;">${name}<br><span style="font-weight:400;font-size:0.85em;color:#666;">${col.totalCount} items</span></th>`;
				}).join('');

			const makeSection = (sectionRows, sectionTitle) => {
				if (!sectionRows.length) return '';
				const bodyRows = sectionRows.map(row => {
					const cells = columns.map(col => {
						const { count, pct, rejected } = row.counts[col.className] ?? { count: 0, pct: 0, rejected: 0 };
						const style = count > 0 ? 'color:#155724;' : 'color:#aaa;';
						const rejStr = (rejected ?? 0) > 0 ? ` <span style="color:#a00;">(${rejected}&nbsp;dropped)</span>` : '';
						return `<td style="text-align:center;padding:2px 8px;vertical-align:top;${style}">${count > 0 ? `${count} (${pct}%)${rejStr}` : (rejected > 0 ? `-- <span style="color:#a00;">(${rejected}&nbsp;dropped)</span>` : '--')}</td>`;
					}).join('');
					return `<tr><td style="padding:2px 8px;white-space:nowrap;vertical-align:top;">${esc(row.propLabel)}</td>${cells}</tr>`;
				}).join('');
				return `<tr style="background:#f0f4f8;">
							<td colspan="${columns.length + 1}" style="padding:3px 8px;font-weight:600;font-size:0.85em;color:#444;">${sectionTitle}</td>
						</tr>${bodyRows}`;
			};

			let propTable = '';
			if (rows.length) {
				const objRows  = rows.filter(r => r.kind !== 'data');
				const dataRows = rows.filter(r => r.kind === 'data');
				propTable =
					`<table style="width:100%;border-collapse:collapse;font-size:0.88em;">
						<thead style="background:#f8f9fa;position:sticky;top:0;">
							<tr><th style="padding:2px 8px;text-align:left;">Property</th>${headerCols}</tr>
						</thead>
						<tbody>
							${makeSection(objRows,  'Object Properties')}
							${makeSection(dataRows, 'Data Properties')}
						</tbody>
					</table>`;
			} else {
				propTable = `<p style="color:#666;font-size:0.9em;margin:0;">No object/data property restrictions found.</p>`;
			}

			const warnHtml = (warnings ?? []).length
				? `<div style="margin-top:1rem;padding:0.5rem 0.8rem;background:#fff8e1;border:1px solid #ffe082;
						border-radius:4px;font-size:0.85em;color:#856404;">
						<strong>&#9888; ${(warnings ?? []).length} warning(s):</strong>
						<ul style="margin:0.3rem 0 0;padding-left:1.3rem;">
							${(warnings ?? []).map(w => `<li>${esc(w)}</li>`).join('')}
						</ul>
					</div>`
				: '';

			propSectionHtml =
				`<hr style="border-color:#dee2e6;margin:0.8rem 0;">
				<h6 style="margin-bottom:0.2rem;color:#444;">Property slots
					<span style="font-size:0.8em;font-weight:400;color:#888;">(class count &middot; % coverage)</span>
				</h6>
				<p style="font-size:0.8em;color:#888;margin:0 0 0.5rem;">Note that complex property range classes are left in OWL import file to maintain.</p>
				<div style="border:1px solid #dee2e6;border-radius:4px;overflow-x:auto;">
					${propTable}
				</div>
				${warnHtml}`;
		}

		// -- Duplicate labels section (populated after OWL data/schema load) ----
		let dupSectionHtml = '';
		if (this._owlDuplicateLabels?.length > 0) {
			const dups        = this._owlDuplicateLabels;
			const dupErrors   = dups.filter(g => !g.caseOnly);
			const dupWarnings = dups.filter(g =>  g.caseOnly);

			// Render table rows for a set of groups; thicker border between groups.
			const renderRows = (groups) => groups.map(({ entries }, gi) =>
				entries.map((e, i) => {
					const tabCell   = e.tabs.map(t => esc(t)).join(', ');
					const topBorder = (gi > 0 && i === 0) ? 'border-top:2px solid #adb5bd;' : 'border-top:1px solid #dee2e6;';
					return `<tr>
						<td style="padding:3px 8px;${topBorder}">${esc(e.label ?? '')}</td>
						<td style="padding:3px 8px;font-family:monospace;font-size:0.9em;${topBorder}">${esc(e.iri)}</td>
						<td style="padding:3px 8px;color:#666;${topBorder}">${tabCell}</td>
					</tr>`;
				}).join('')
			).join('');

			const dupTable = (bodyRows) =>
				`<div style="border:1px solid #dee2e6;border-radius:4px;overflow-x:auto;
						max-height:220px;overflow-y:auto;display:inline-block;max-width:100%;">
					<table style="border-collapse:collapse;font-size:0.85em;">
						<thead style="background:#f8f9fa;">
							<tr>
								<th style="padding:3px 8px;text-align:left;">Label</th>
								<th style="padding:3px 8px;text-align:left;">IRI</th>
								<th style="padding:3px 8px;text-align:left;">Tabs / Type</th>
							</tr>
						</thead>
						<tbody>${bodyRows}</tbody>
					</table>
				</div>`;

			if (dupErrors.length > 0) {
				dupSectionHtml +=
					`<hr style="border-color:#dee2e6;margin:0.8rem 0;">
					<h6 style="margin-bottom:0.3rem;color:#a00;">&#9888; Duplicate labels
						<span style="font-size:0.8em;font-weight:400;color:#888;">
							(same label, different IRIs — fix in source ontology before reimporting from OWL)
						</span>
					</h6>
					${dupTable(renderRows(dupErrors))}`;
			}
			if (dupWarnings.length > 0) {
				dupSectionHtml +=
					`<hr style="border-color:#dee2e6;margin:0.8rem 0;">
					<h6 style="margin-bottom:0.3rem;color:#856404;">&#9888; Case-only duplicate labels
						<span style="font-size:0.8em;font-weight:400;color:#888;">
							(labels differ only in capitalisation — may cause lookup ambiguity)
						</span>
					</h6>
					${dupTable(renderRows(dupWarnings))}`;
			}
		}

		// -- NamedIndividual type issues section (populated after OWL data load) ----
		let typeIssueSectionHtml = '';
		if (this._owlTypeIssues?.length > 0) {
			const typeIssueRows = this._owlTypeIssues.map(({ label, iri, issues }) => {
				const displayName = label ? `${esc(label)} <span style="font-family:monospace;font-size:0.85em;color:#666;">(${esc(iri)})</span>` : `<span style="font-family:monospace;">${esc(iri)}</span>`;
				return issues.map((issue, i) => {
					const issueBadge = issue.issue === 'no_type'
						? `<span style="background:#ffeeba;color:#856404;padding:1px 5px;border-radius:3px;font-size:0.85em;">no type</span>`
						: `<span style="background:#f8d7da;color:#721c24;padding:1px 5px;border-radius:3px;font-size:0.85em;">out of range</span>`;
					const typeCell = issue.typeLabel ? esc(issue.typeLabel) : '<span style="color:#aaa;">—</span>';
					const rangeCell = issue.rangeLabel ? esc(issue.rangeLabel) : '<span style="color:#aaa;">—</span>';
					if (i === 0) {
						return `<tr>
							<td rowspan="${issues.length}" style="padding:3px 8px;vertical-align:top;
								border-top:1px solid #dee2e6;">${displayName}</td>
							<td style="padding:3px 8px;border-top:1px solid #dee2e6;">${esc(issue.propLabel)}</td>
							<td style="padding:3px 8px;border-top:1px solid #dee2e6;">${rangeCell}</td>
							<td style="padding:3px 8px;border-top:1px solid #dee2e6;">${typeCell}</td>
							<td style="padding:3px 8px;border-top:1px solid #dee2e6;">${issueBadge}</td>
						</tr>`;
					}
					return `<tr>
						<td style="padding:3px 8px;">${esc(issue.propLabel)}</td>
						<td style="padding:3px 8px;">${rangeCell}</td>
						<td style="padding:3px 8px;">${typeCell}</td>
						<td style="padding:3px 8px;">${issueBadge}</td>
					</tr>`;
				}).join('');
			}).join('');

			typeIssueSectionHtml =
				`<hr style="border-color:#dee2e6;margin:0.8rem 0;">
				<h6 style="margin-bottom:0.3rem;color:#444;">NamedIndividual type issues
					<span style="font-size:0.8em;font-weight:400;color:#888;">
						(missing or incompatible rdf:type for ObjectHasValue targets)
					</span>
				</h6>
				<div style="border:1px solid #dee2e6;border-radius:4px;overflow-x:auto;
						max-height:220px;overflow-y:auto;">
					<table style="width:100%;border-collapse:collapse;font-size:0.85em;">
						<thead style="background:#f8f9fa;position:sticky;top:0;">
							<tr>
								<th style="padding:3px 8px;text-align:left;">Individual</th>
								<th style="padding:3px 8px;text-align:left;">Property</th>
								<th style="padding:3px 8px;text-align:left;">Expected range</th>
								<th style="padding:3px 8px;text-align:left;">Actual type</th>
								<th style="padding:3px 8px;text-align:left;">Issue</th>
							</tr>
						</thead>
						<tbody>${typeIssueRows}</tbody>
					</table>
				</div>`;
		}

		const refreshBtn =
			`<button type="button"
				onclick="window._appContext?.schemaEditor?._activateStatisticsPane()"
				style="font-size:0.8em;padding:2px 8px;border:1px solid #aaa;background:#f8f9fa;
					border-radius:3px;cursor:pointer;">&#8635; Refresh</button>`;

		return `<div style="padding:1rem 1.4rem;box-sizing:border-box;">
			<div style="display:flex;justify-content:space-between;align-items:flex-start;">
				<div style="flex:1;">${headerHtml}</div>
				<div>${refreshBtn}</div>
			</div>
			${propSectionHtml}
			${dupSectionHtml}
			${typeIssueSectionHtml}
		</div>`;
	}

	/**
	 * Build the flat row array for the Translation HOT from every TRANSLATABLE
	 * entry that has matching rows in the loaded DH instances.
	 */
	_buildTranslationData(schema_name, locales, sortedLocales, locale_map, default_language) {
		const se = this;
		// Map TRANSLATABLE keys to the DH to query and an optional slot_type filter.
		const DH_MAP = {
			'Schema':           { dh_key: 'Schema',   slot_type_filter: null },
			'Class':            { dh_key: 'Class',     slot_type_filter: null },
			'Slot':             { dh_key: 'Slot',      slot_type_filter: v => !v || v === 'slot' },
			'SlotUsage':        { dh_key: 'ClassSlot', slot_type_filter: v => v === 'slot_usage' },
			'Attribute':        { dh_key: 'ClassSlot', slot_type_filter: v => v === 'attribute' },
			'Enum':             { dh_key: 'Enum',      slot_type_filter: null },
			'PermissibleValue': { dh_key: 'PermissibleValue', slot_type_filter: null },
		};

		const rows = [];

		for (const [tab_name, config] of Object.entries(this.TRANSLATABLE)) {
			const [schema_part, key_name, sub_part, sub_part_key_name, text_cols] = config;
			const { dh_key, slot_type_filter } = DH_MAP[tab_name] || {};
			const dh = this.context.dhs[dh_key];
			if (!dh) continue;

			// Helper: read a slot value from source data by slot name.
			// Some DHs store named-key objects {name: 'x', schema_id: 'y'};
			// others (e.g. Schema DH) store index-keyed objects {0: 'x', 1: 'y'}.
			// Try named key first; fall back to column index for index-keyed rows.
			const colIdxCache = {};
			const srcVal = (physRow, slot_name) => {
				const rowData = dh.hot.getSourceDataAtRow(physRow);
				if (!rowData) return undefined;
				if (Array.isArray(rowData)) {
					return rowData[colIdxCache[slot_name] ??
						(colIdxCache[slot_name] = dh.slot_name_to_column[slot_name])];
				}
				if (slot_name in rowData) return rowData[slot_name];
				// Index-keyed object: fall back to numeric column index
				const idx = colIdxCache[slot_name] ??
					(colIdxCache[slot_name] = dh.slot_name_to_column[slot_name]);
				return idx !== undefined ? rowData[idx] : undefined;
			};

			const totalRows = dh.hot.countSourceRows();
			let matched = 0;
			for (let physRow = 0; physRow < totalRows; physRow++) {

				// Filter by current schema using slot-name key access -- independent of
				// hidden-column visual index shifts (concise view).
				if (key_name) {
					if (srcVal(physRow, 'schema_id') !== schema_name) continue;
				} else {
					const row_name = srcVal(physRow, 'name');
					if (!row_name || row_name !== schema_name) continue;
				}

				// Apply slot_type filter for Slot/SlotUsage/Attribute
				if (slot_type_filter !== null) {
					if (!slot_type_filter(srcVal(physRow, 'slot_type'))) continue;
				}

				const key       = key_name          ? srcVal(physRow, key_name)          : null;
				const sub_key   = sub_part_key_name ? srcVal(physRow, sub_part_key_name) : null;
				const isSlotRow  = tab_name === 'Slot' || tab_name === 'SlotUsage' || tab_name === 'Attribute';
				const slot_group = isSlotRow ? (srcVal(physRow, 'slot_group') || '') : '';
				const _rank      = isSlotRow ? (parseInt(srcVal(physRow, 'rank')) || 0) : 0;
				matched++;

				for (const column_name of text_cols) {

					let baseVal = srcVal(physRow, column_name) || '';
					if (Array.isArray(baseVal) && baseVal.length > 0) {
						baseVal = typeof baseVal[0] === 'object'
							? baseVal.map(x => x.value ?? String(x)).join('|')
							: baseVal.join('|');
					}

					let pathTpl;
					if (sub_part) {
						pathTpl = `${schema_part}.${key}.${sub_part}.${sub_key}.${column_name}`;
					} else if (schema_part) {
						pathTpl = `${schema_part}.${key}.${column_name}`;
					} else {
						pathTpl = column_name;
					}

					// Assign a filter category for the filter-bar buttons.
					let _category;
					if (!schema_part)                                       _category = 'schema';
					else if (schema_part === 'classes' && !sub_part)        _category = 'classes';
					else if (schema_part === 'slots' ||
									 (schema_part === 'classes' && !!sub_part))     _category = 'slots';
					else                                                     _category = 'enums';

					const dataRow = {
						type:        !schema_part                           ? 'Schema'
											 : schema_part === 'slots'               ? 'schema slot'
											 : sub_part    === 'slot_usage'          ? 'class slot'
											 : sub_part    === 'attributes'          ? 'attribute slot'
											 : schema_part === 'classes' && !sub_part ? 'class'
											 : schema_part === 'enums'   && !sub_part ? 'enum'
											 : '',
						schema_part: schema_part || '',
						key:         key        || '',
						sub_part:    sub_part   || '',
						sub_key:     sub_key    || '',
						slot_group,
						field:       column_name,
						base:        baseVal,
						_pathTpl:    pathTpl,
						_groupIdx:        0,  // recomputed by _filterTranslationRows
						_insertionOrder:  rows.length,
						_rank,
						_category,
					};

					for (const [locale, locale_schema] of sortedLocales) {
						let value;
						if (sub_part) {
							value = locale_schema[schema_part]?.[key]?.[sub_part]?.[sub_key]?.[column_name] || '';
						} else if (schema_part) {
							value = locale_schema[schema_part]?.[key]?.[column_name] || '';
						} else {
							value = locale_schema?.[column_name] || '';
						}
						if (Array.isArray(value) && value.length > 0) {
							value = typeof value[0] === 'object'
								? value.map(x => x.value ?? String(x)).join('|')
								: value.join('|');
						}
						dataRow[locale] = value;
					}

					rows.push(dataRow);
				}
			}
		}

		// Sort by Key then Sub-Key, then recompute _groupIdx for the alternating tint.
		// Sort by Key then Sub-Key (alphabetical); _groupIdx will be assigned by
		// _filterTranslationRows so each filtered view gets its own correct tint.
		rows.sort((a, b) => {
			const kCmp = a.key.localeCompare(b.key);
			if (kCmp !== 0) return kCmp;
			return a.sub_key.localeCompare(b.sub_key);
		});

		// Forms: the text each of the schema's forms adds (Form tab), in form
		// order after the schema's own rows. Their translations sit in the form's
		// own locales.<language> part (see lib/form/formLocale.js), not in
		// extensions.locales.
		rows.push(...this._buildFormTranslationRows(schema_name, sortedLocales, rows.length));

		// -- Column definitions ---------------------------------------------------
		// Col 0: Type   Col 1: Slot Group   Col 2: Key   Col 3: Sub-Key
		// Col 4: Part (hidden)   Col 5: Sub-Part (hidden)   Col 6: Field   Col 7: Base
		const colDefs = [
			{ data: 'type',        readOnly: true, width: 60  },
			{ data: 'slot_group',  readOnly: true, width: 120 },
			{ data: 'key', readOnly: true, width: 250,
				renderer(hot, td, row, col, prop, value, cellProperties) {
					const dataRow = hot.getSourceDataAtRow(row);
					const display = !value && !dataRow?.schema_part ? schema_name : (value || '');
					HotShim.renderers.TextRenderer(hot, td, row, col, prop, display, cellProperties);
				}
			},
			{ data: 'sub_key',     readOnly: true, width: 130 },
			{ data: 'schema_part', readOnly: true, width: 80  },
			{ data: 'sub_part',    readOnly: true, width: 90  },
			{ data: 'field',       readOnly: true, width: 80  },
			{ data: 'base',        readOnly: true, wordWrap: true, width: 270,
				renderer(hot, td, row, col, prop, value, cellProperties) {
					const dataRow = hot.getSourceDataAtRow(row);
					HotShim.renderers.TextRenderer(hot, td, row, col, prop, dataRow?._formHtml ? _htmlAsText(value) : value, cellProperties);
				},
			},
		];
		const colHeaders = ['Type', 'Slot Group', 'Key', 'Sub-Key', 'Part', 'Sub-Part', 'Field', default_language];

		sortedLocales.forEach(([locale]) => {
			const localeName = locale_map[locale]?.title || locale;
			colDefs.push({
				data: locale,
				wordWrap: true,
				width: 270,
				renderer(hot, td, row, col, prop, value, cellProperties) {
					const dataRow = hot.getSourceDataAtRow(row);
					let display = dataRow?._formHtml ? _htmlAsText(value) : value;
					let inherited = false;
					// For empty class-slot (slot_usage) cells, show the inherited
					// schema-level slot translation as a grey/italic placeholder.
					if (!value && dataRow?.type === 'class slot' && se.translationLocales) {
						const inh = _flattenLocaleArr(se.translationLocales[prop]?.slots?.[dataRow.sub_key]?.[dataRow.field] ?? '');
						if (inh) {
							display = inh;
							inherited = true;
						}
					}
					HotShim.renderers.TextRenderer(hot, td, row, col, prop, display, cellProperties);
					if (inherited) td.classList.add('translation-inherited');
				},
			});
			colHeaders.push(localeName);
		});

		const pathTplColIdx = colDefs.length;
		colDefs.push({ data: '_pathTpl', readOnly: true });
		colHeaders.push('_pathTpl');

		return { rows, colDefs, colHeaders, pathTplColIdx };
	}

	/**
	 * The Translations tab's rows for the schema's forms: one per text a form
	 * adds (its title, section titles, question wording, menu labels,
	 * messages ...). Key is the form, Sub-Key the part, Type what it is.
	 */
	_buildFormTranslationRows(schema_name, sortedLocales, start = 0) {
		const forms = this.getSchemaForms(String(schema_name)) ?? {};
		const rows = [];
		for (const [variation, form] of Object.entries(forms)) {
			for (const e of formTextEntries(form)) {
				const row = {
					type: e.kind,
					schema_part: 'forms',
					key: variation,
					sub_part: e.kind,
					sub_key: e.key,
					slot_group: e.group ?? '', // the section it sits in
					field: e.field,
					base: e.base,
					_pathTpl: `forms.${variation}`, // a marker: written by _formPath, not by this path
					_formVar: variation,
					_formPath: e.path,
					_formHtml: e.html,
					// Pivot by language: the column this text shows in (Title, Wording, Description, Placeholder, Button).
					_pivotField: formPivotColumn(e.field),
					_groupIdx: 0,
					_insertionOrder: start + rows.length,
					_rank: 0,
					_category: 'forms',
				};
				for (const [locale] of sortedLocales) row[locale] = getAtPath(form?.locales?.[locale], e.path);
				rows.push(row);
			}
		}
		return rows;
	}

	/** Writes a form's translation (a Forms row of the Translations tab). */
	_writeFormTranslation(schema_name, variation, locale, path, value) {
		const form = this.getSchemaForms(String(schema_name))?.[variation];
		if (!form || !Array.isArray(path)) return;
		setFormTranslation(form, locale, path, value);
		// The Form tab's visual editor holds its own copy of the form: give it the new translations.
		this.formTab?.localesChanged?.(String(schema_name), variation);
	}

	/**
	 * A double click on a Forms row's html text (wording, descriptions,
	 * messages) opens the html editor for its translation.
	 */
	async _editFormTranslationHtml(row, col) {
		const hot = this.translationTabHot;
		const dataRow = hot?.getSourceDataAtRow(row);
		if (!dataRow) return;
		let locale, path, field, html;
		if (this.translationPivotMode) {
			if (dataRow._isBase || !dataRow._locale) return;
			field = hot.getSettings().columns?.[col]?.data;
			if (!dataRow[`_formHtml_${field}`]) return;
			locale = dataRow._locale;
			path = dataRow[`_formPath_${field}`];
			html = dataRow[field] ?? '';
		} else {
			if (!dataRow._formHtml) return;
			locale = hot.getSettings().columns?.[col]?.data;
			if (!locale || !(locale in (this.translationLocales ?? {}))) return;
			path = dataRow._formPath;
			field = dataRow.field;
			html = dataRow[locale] ?? '';
		}
		if (!path) return;
		const localeName = this._translationLocaleMap?.[locale]?.title || locale;
		const what = `${dataRow.type} ${dataRow.sub_key || dataRow.key}`.trim();
		const next = await openHtmlEditor({ title: `${localeName}: ${field} of ${what}`, html: html || dataRow[this.translationPivotMode ? `_base_${field}` : 'base'] || '' });
		if (next === null) return;
		const value = String(next).trim();
		this._writeFormTranslation(this._translationSchemaName, dataRow._formVar, locale, path, value);
		// The grid keeps its own copy of each row's cells: write the cell there too.
		const prop = this.translationPivotMode ? field : locale;
		dataRow[prop] = value;
		hot.setSourceDataAtCell(row, prop, value);
		hot.render();
	}

	/**
	 * Transform flat translation rows (one row per key+field) into pivot rows
	 * (one row per key+locale, with a column per kind of text: title,
	 * description, comments, examples for the schema's own text; title, wording,
	 * description, placeholder, button for a form's, see pivotColumnsFor()).
	 */
	_buildTranslationDataPivot(filteredRows, sortedLocales, locale_map, default_language, fields) {
		const TEXT_FIELDS = fields ?? pivotColumnsFor(filteredRows);

		// Group by (schema_part, key, sub_part, sub_key), preserving display order.
		const groupOrder = [];
		const groups = new Map();

		for (const row of filteredRows) {
			const groupKey = `${row.schema_part}|${row.key}|${row.sub_part}|${row.sub_key}`;
			// A Forms row shows in the pivot column its field maps to (wording as Title ...).
			const pField = row._pivotField ?? row.field;
			if (!groups.has(groupKey)) {
				groupOrder.push(groupKey);
				groups.set(groupKey, {
					type:            row.type,
					slot_group:      row.slot_group,
					key:             row.key,
					sub_key:         row.sub_key,
					schema_part:     row.schema_part,
					sub_part:        row.sub_part,
					_insertionOrder: row._insertionOrder,
					_category:       row._category,
					_groupIdx:       row._groupIdx,
					_formVar:        row._formVar,
					fields:          {},
				});
			}
			const group = groups.get(groupKey);
			group.fields[pField] = { base: row.base, _pathTpl: row._pathTpl, _formPath: row._formPath, _formHtml: row._formHtml };
			for (const [locale] of sortedLocales) {
				group.fields[pField][locale] = row[locale] ?? '';
			}
		}

		const pivotRows = [];

		for (const groupKey of groupOrder) {
			const group  = groups.get(groupKey);
			const gIdx   = group._groupIdx;

			// Base-language row (read-only).
			const baseRow = {
				type: group.type, slot_group: group.slot_group,
				key: group.key,   sub_key: group.sub_key,
				language: default_language,
				_locale: null, _isBase: true,
				_groupIdx: gIdx, _insertionOrder: group._insertionOrder, _category: group._category,
				schema_part: group.schema_part, _formVar: group._formVar,
			};
			for (const field of TEXT_FIELDS) {
				baseRow[field]              = group.fields[field]?.base   ?? '';
				baseRow[`_pathTpl_${field}`] = group.fields[field]?._pathTpl ?? null;
				baseRow[`_formHtml_${field}`] = !!group.fields[field]?._formHtml;
			}
			pivotRows.push(baseRow);

			// One editable row per locale.
			for (const [locale] of sortedLocales) {
				const localeName = locale_map[locale]?.title || locale;
				const localeRow = {
					type: group.type, slot_group: group.slot_group,
					key: group.key,   sub_key: group.sub_key,
					language: localeName,
					_locale: locale, _isBase: false,
					_groupIdx: gIdx, _insertionOrder: group._insertionOrder, _category: group._category,
					schema_part: group.schema_part, _formVar: group._formVar,
				};
				for (const field of TEXT_FIELDS) {
					localeRow[field]              = group.fields[field]?.[locale] ?? '';
					localeRow[`_pathTpl_${field}`] = group.fields[field]?._pathTpl ?? null;
					localeRow[`_formPath_${field}`] = group.fields[field]?._formPath ?? null;
					localeRow[`_formHtml_${field}`] = !!group.fields[field]?._formHtml;
					localeRow[`_base_${field}`] = group.fields[field]?.base ?? '';
				}
				pivotRows.push(localeRow);
			}
		}

		return pivotRows;
	}

	/**
	 * Column definitions for the pivot layout:
	 * Type | Slot Group | Key | Sub-Key | Language | then a column per kind of
	 * text in `fields` (Title | Description | Comments | Examples for the
	 * schema's own text; Title | Wording | Description | Placeholder | Button
	 * for a form's).
	 */
	_buildPivotColDefs(schema_name, se, fields = SCHEMA_PIVOT_COLUMNS) {
		const TEXT_FIELDS = fields;
		const colDefs = [
			{ data: 'type',       readOnly: true, width: 80 },
			{ data: 'slot_group', readOnly: true, width: 120 },
			{ data: 'key', readOnly: true, width: 200,
				renderer(hot, td, row, col, prop, value, cellProperties) {
					const dataRow = hot.getSourceDataAtRow(row);
					const display = !value && !dataRow?.schema_part ? schema_name : (value || '');
					HotShim.renderers.TextRenderer(hot, td, row, col, prop, display, cellProperties);
				},
			},
			{ data: 'sub_key',  readOnly: true, width: 130 },
			{ data: 'language', readOnly: true, width: 150 },
		];
		const colHeaders = ['Type', 'Slot Group', 'Key', 'Sub-Key', 'Language'];

		for (const field of TEXT_FIELDS) {
			const isMulti = field === 'comments' || field === 'examples';
			colDefs.push({
				data: field, wordWrap: true, width: 200,
				...(isMulti ? { editor: 'chips', multivaluedDelimiter: '|' } : {}),
				renderer(hot, td, row, col, prop, value, cellProperties) {
					const dataRow = hot.getSourceDataAtRow(row);
					let display = dataRow?.[`_formHtml_${prop}`] ? _htmlAsText(value) : value, inherited = false;
					if (!value && dataRow?.type === 'class slot' && !dataRow?._isBase) {
						const locale = dataRow._locale;
						const inh = locale
							? _flattenLocaleArr(se?.translationLocales?.[locale]?.slots?.[dataRow.sub_key]?.[field] ?? '')
							: '';
						if (inh) { display = inh; inherited = true; }
					}
					HotShim.renderers.TextRenderer(hot, td, row, col, prop, display, cellProperties);
					if (inherited) td.classList.add('translation-inherited');
				},
			});
			colHeaders.push(PIVOT_COLUMN_HEADERS[field] ?? (field.charAt(0).toUpperCase() + field.slice(1)));
		}

		return { colDefs, colHeaders };
	}

	/**
	 * Create (or recreate) the Translation tab's grid. Writes locale
	 * changes back to the locales object immediately on every cell change,
	 * including cut/paste. HOT-native undo reverses the writeback automatically
	 * because afterChange fires for UndoRedo.undo with the reverted value.
	 */
	_initTranslationHot(colDefs, colHeaders, pathTplColIdx, data) {
		const container = document.getElementById('translation-tab-hot-container');
		if (!container) return;

		this.translationPathTplColIdx = pathTplColIdx;

		if (this.translationTabHot) {
			// HOT already exists (schema switch or re-activation).
			// A single updateSettings call with data is more reliable than separate
			// updateSettings + loadData calls (avoids intermediate empty-data state).
			this.translationTabHot.updateSettings({
				columns: colDefs,
				colHeaders,
				hiddenColumns: { columns: [4, 5, pathTplColIdx], indicators: false },
				data,
			});
			this.translationTabHot.refreshDimensions();
			this.translationTabHot.render();
			return;
		}

		// First activation: create the single persistent HOT instance.
		// Initialise with real data.
		// `se` is captured so afterChange and cells() can always reach current
		// state without depending on a stale closure-captured locales reference.
		const se = this;
		this.translationTabHot = new HotShim(container, {
			data,
			columns: colDefs,
			colHeaders,
			width: '100%',
			height: '100%',
			fixedColumnsStart: 8,
			hiddenColumns: { columns: [4, 5, pathTplColIdx], indicators: false },
			wordWrap: true,
			autoRowSize: { syncLimit: 100 },
			rowHeights: 23,
			manualColumnResize: true,
			contextMenu: false,
			undo: true,
			multivaluedDelimiter: '|',
			search: {},
			cells(row, col) {
				const dataRow = se.translationTabHot?.getSourceDataAtRow(row);
				const prevRow = row > 0 ? se.translationTabHot?.getSourceDataAtRow(row - 1) : null;
				const alt     = dataRow?._groupIdx % 2 === 1;
				const extra   = [];

				if (se.translationPivotMode) {
					// -- Pivot mode -------------------------------------------------------
					// Separator above the first row of each new key+sub_key group.
					if (row > 0 && (prevRow?.key !== dataRow?.key || prevRow?.sub_key !== dataRow?.sub_key))
						extra.push('translation-key-separator');

					// Grey repeated identifier cells.
					if ((col === 0 || col === 2) && prevRow?.key === dataRow?.key)
						extra.push('translation-repeated-key');
					if (col === 1) {
						if (prevRow?.slot_group === dataRow?.slot_group)
							extra.push('translation-repeated-key');
						else
							extra.push('translation-slot-group-header');
					}
					if (col === 3 && prevRow?.key === dataRow?.key && prevRow?.sub_key === dataRow?.sub_key)
						extra.push('translation-repeated-key');
					// Language column (col 4) is never greyed -- each row must show its
					// language name clearly regardless of repetition.

					const extraCls = extra.join(' ');
					// Language column (col 4): read-only but NOT dimmed -- users need to see
					// which language they are editing on each row.
					if (col === 4) {
						const base = alt ? 'pivot-group-alt' : '';
						const cls = ['translation-field-bold', base, extraCls].filter(Boolean).join(' ');
						return { readOnly: true, className: cls };
					}
					// Other identifier columns (0–3) and base-language rows: readOnly+dimmed.
					if (col < 5 || dataRow?._isBase) {
						const base = alt ? 'htDimmed pivot-group-alt' : 'htDimmed';
						return { readOnly: true, className: extraCls ? `${base} ${extraCls}` : base };
					}
					// Field columns that have no path template for this entity type: N/A, dimmed.
					const fieldName = (se._translationPivotFields ?? SCHEMA_PIVOT_COLUMNS)[col - 5];
					if (fieldName && !dataRow?.[`_pathTpl_${fieldName}`]) {
						const base = alt ? 'htDimmed pivot-group-alt' : 'htDimmed';
						return { readOnly: true, className: extraCls ? `${base} ${extraCls}` : base };
					}
					// A form's html text: edited in the html editor (double click), not typed.
					if (dataRow?.[`_formHtml_${fieldName}`]) {
						const base = alt ? 'pivot-group-alt' : '';
						return { readOnly: true, className: [base, extraCls, 'translation-html'].filter(Boolean).join(' ') };
					}
					// comments / examples: free-text multivalued — chip editor.
					if (fieldName === 'comments' || fieldName === 'examples') {
						const base = alt ? 'pivot-group-alt' : '';
						return { editor: 'chips',
						         className: (base ? `${base} ${extraCls}` : extraCls) || undefined };
					}
					const base = alt ? 'pivot-group-alt' : '';
					return { className: extraCls ? (base ? `${base} ${extraCls}` : extraCls) : base };
				}

				// -- Non-pivot mode ---------------------------------------------------
				// Bold on title-field rows.
				if (dataRow?.field === 'title') extra.push('translation-title-row');

				// Double separator above the first row of each new Key group (skip row 0).
				if (row > 0 && prevRow?.key !== dataRow?.key) extra.push('translation-key-separator');

				// Grey Type (col 0) and Key (col 2) when the row above shares the same Key value.
				if ((col === 0 || col === 2) && prevRow?.key === dataRow?.key)
					extra.push('translation-repeated-key');

				// Grey Slot Group (col 1) when the row above shares the same slot_group value;
				// otherwise enlarge the font to mark a new group header.
				if (col === 1) {
					if (prevRow?.slot_group === dataRow?.slot_group)
						extra.push('translation-repeated-key');
					else
						extra.push('translation-slot-group-header');
				}

				// Grey Sub-Key (col 3) when the row above shares the same Key+Sub-Key pair.
				if (col === 3 && prevRow?.key === dataRow?.key && prevRow?.sub_key === dataRow?.sub_key)
					extra.push('translation-repeated-key');

				const extraCls = extra.join(' ');
				if (col < 8) {
					const base = alt ? 'htDimmed pivot-group-alt' : 'htDimmed';
					const bold = col === 6 ? ' translation-field-bold' : '';
					return { readOnly: true, className: (extraCls ? `${base} ${extraCls}` : base) + bold };
				}
				// For locale columns, block editing when the cell is showing an inherited
				// value (empty cell on a class-slot row with a schema-level translation).
				const localeProp = se.translationTabHot?.getSettings()?.columns?.[col]?.data;
				if (localeProp && se.translationLocales
						&& !dataRow?.[localeProp]
						&& dataRow?.type === 'class slot') {
					const inh = se.translationLocales[localeProp]?.slots?.[dataRow?.sub_key]?.[dataRow?.field];
					if (inh) {
						const base = alt ? 'htDimmed pivot-group-alt' : 'htDimmed';
						return { readOnly: true, className: [base, extraCls].filter(Boolean).join(' ') };
					}
				}
				// A form's html text: edited in the html editor (double click), not typed.
				if (dataRow?._formHtml) {
					const base = alt ? 'pivot-group-alt' : '';
					return { readOnly: true, className: [base, extraCls, 'translation-html'].filter(Boolean).join(' ') };
				}
				// comments / examples: free-text multivalued — chip editor.
				if (dataRow?.field === 'comments' || dataRow?.field === 'examples') {
					return { editor: 'chips', className: extraCls || undefined };
				}
				const base = alt ? 'pivot-group-alt' : '';
				return { className: [base, extraCls].filter(Boolean).join(' ') };
			},
			afterBeginEditing(row, col) {
				const editor = this.getActiveEditor();
				if (!editor?.TEXTAREA) return;
				const cell = this.getCell(row, col);
				if (!cell) return;
				// Translation cells show multi-line content -- match the textarea to the
				// cell's displayed size so editing feels continuous with the display.
				const rect = cell.getBoundingClientRect();
				editor.TEXTAREA.style.width = rect.width + 'px';
				editor.TEXTAREA.style.minWidth = rect.width + 'px';
				editor.TEXTAREA.style.height = rect.height + 'px';
				editor.TEXTAREA.style.overflowY = 'auto';
				editor.TEXTAREA.style.boxSizing = 'border-box';
			},
			afterChange(changes, source) {
				if (!changes || source === 'loadData') return;
				// Fetch locales live so we always write to the currently selected schema.
				const schema_dh = se.context.dhs?.Schema;
				if (!schema_dh) return;
				const sel = schema_dh.hot.getSelected();
				const schema_row = sel?.length ? sel[0][0] : schema_dh.current_selection?.[0];
				if (schema_row == null) return;
				const locales = se.getSchemaLocalesAtRow(schema_row);
				if (!locales) return;

				const ARRAY_FIELDS = new Set(['comments', 'examples']);
				const writeBack = (path, newVal, field) => {
					let value;
					if (ARRAY_FIELDS.has(field)) {
						const parts = (newVal ?? '').trim().split('|').map(s => s.trim()).filter(Boolean);
						value = parts.length > 0 ? parts : null;
					} else {
						value = (newVal ?? '').trim() || null;
					}
					if (value != null) {
						nestedProperty.set(locales, path, value);
					} else {
						const parts = path.split('.');
						const leaf  = parts.pop();
						const parent = parts.length ? nestedProperty.get(locales, parts.join('.')) : locales;
						if (parent && Object.prototype.hasOwnProperty.call(parent, leaf))
							delete parent[leaf];
					}
				};

				if (se.translationPivotMode) {
					// Pivot mode: prop is a column's kind of text ('title', 'description', 'wording' ...).
					// The locale and pathTpl are stored on the row.
					for (const [row, prop, , newVal] of changes) {
						const dataRow = this.getSourceDataAtRow(row);
						if (!dataRow || dataRow._isBase) continue;
						// A form's text: into the form's own locales part.
						if (dataRow[`_formPath_${prop}`]) {
							se._writeFormTranslation(se._translationSchemaName, dataRow._formVar, dataRow._locale, dataRow[`_formPath_${prop}`], newVal);
							continue;
						}
						const locale = dataRow._locale;
						if (!locale || !(locale in locales)) continue;
						const pathTpl = dataRow[`_pathTpl_${prop}`];
						if (!pathTpl) continue;
						writeBack(`${locale}.${pathTpl}`, newVal, prop);
					}
					return;
				}

				// Non-pivot mode: prop is a locale key.
				for (const [row, prop, , newVal] of changes) {
					const dataRow = this.getSourceDataAtRow(row);
					if (!dataRow?._pathTpl || !(prop in locales)) continue;
					// A form's text: into the form's own locales part.
					if (dataRow._formPath) {
						se._writeFormTranslation(se._translationSchemaName, dataRow._formVar, prop, dataRow._formPath, newVal);
						continue;
					}
					writeBack(`${prop}.${dataRow._pathTpl}`, newVal, dataRow.field);
				}
			},
		});
		// A form's html text: a double click opens the html editor.
		this.translationTabHot.addHook('afterOnCellMouseDown', (event, coords, td) => {
			if (coords.row < 0 || event.button !== 0 || event.detail < 2) return;
			if (!td?.classList.contains('translation-html')) return;
			const physRow = se.translationTabHot.toPhysicalRow(coords.row);
			if (physRow == null || physRow < 0) return;
			se._editFormTranslationHtml(physRow, coords.col);
		});
		this.translationTabHot.addHook('afterOnCellMouseDown', async (event, coords, td) => {
			if (coords.row < 0 || event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
			if (!td?.classList.contains('translation-inherited')) return;

			const physRow = se.translationTabHot.toPhysicalRow(coords.row);
			if (physRow == null || physRow < 0) return;
			const dataRow = se.translationTabHot.getSourceDataAtRow(physRow);
			if (!dataRow) return;

			const slotName = dataRow.sub_key;
			// Resolve locale and field for both pivot and non-pivot layouts.
			let locale, field;
			if (se.translationPivotMode) {
				locale = dataRow._locale;
				field  = (se._translationPivotFields ?? SCHEMA_PIVOT_COLUMNS)[coords.col - 5];
			} else {
				// Non-pivot: locale key is the column's data prop; field is on the row.
				locale = se.translationTabHot.getSettings().columns?.[coords.col]?.data;
				field  = dataRow.field;
			}
			if (!slotName || !locale || !field) return;

			const inheritedValue =
				_flattenLocaleArr(se.translationLocales?.[locale]?.slots?.[slotName]?.[field] ?? '');
			if (!inheritedValue) return;

			const localeName = se._translationLocaleMap?.[locale]?.title || locale;
			const esc = s => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;');
			const body =
				`<p>The <strong>${esc(field)}</strong> translation for locale `
				+ `<strong>${esc(localeName)}</strong> is inherited from the schema slot `
				+ `<strong>${esc(slotName)}</strong>:</p>`
				+ `<blockquote class="ms-3 text-muted fst-italic">${esc(inheritedValue)}</blockquote>`
				+ `<p class="mb-0">To override it, type directly in this cell, or click `
				+ `<em>Go to schema slot</em> to navigate there now.</p>`;

			const confirmed = await dhConfirm(body, {
				title: 'Inherited translation',
				okLabel: 'Go to schema slot',
				cancelLabel: 'Close',
				html: true,
			});
			if (!confirmed) return;

			const filterSel = document.getElementById('translation-filter-select');
			if (filterSel) { filterSel.value = 'schema_slots'; }
			se._applyTranslationFilter();
			setTimeout(() => se._selectTranslationRows([{ key: slotName, sub_key: null }]), 50);
		});

		this.translationTabHot.refreshDimensions();
	}

	/**
	 * Rebuild the Translation tab for the currently selected schema.
	 * Called on schema load, schema row selection change, and tab activation.
	 */
	_refreshTranslationTab(schema_name_opt) {
		const schema_dh = this.context.dhs?.Schema;
		if (!schema_dh) return;
		const sel = schema_dh.hot.getSelected();
		const schema_row = sel?.length ? sel[0][0] : schema_dh.current_selection?.[0];
		const nameCol = schema_dh.slot_name_to_column['name'];
		const schema_name_val = schema_row != null && schema_row >= 0
			? schema_dh.hot.getDataAtCell(schema_row, nameCol)
			: null;
		// Require both a selected row AND a non-empty name, matching the FK-dependency
		// pattern used by the other tabs (schema_id must be known before they enable).
		const hasSchema = !!schema_name_val;

		// Enable/disable the tab button based on whether a schema row is selected.
		// Toggle both the <a> and its parent <li>, matching the setDHTabStatus pattern.
		const _translationBtn = document.getElementById('translation-tab-btn');
		_translationBtn?.classList.toggle('disabled', !hasSchema);
		_translationBtn?.parentElement?.classList.toggle('disabled', !hasSchema);

		if (!hasSchema) return;

		const locale_map = schema_dh.schema.enums?.LanguagesMenu?.permissible_values || {};
		const locale_field = schema_dh.slot_name_to_column['in_language'];
		const language_code = schema_dh.hot.getDataAtCell(schema_row, locale_field);
		const locales = this.getSchemaLocalesAtRow(schema_row);

		const noLanguage = !language_code;
		const noLocales  = !locales;

		const statusMsg = document.getElementById('translation-status-msg');
		const container = document.getElementById('translation-tab-hot-container');
		const filterBar = document.getElementById('translation-filter-bar');

		if (noLanguage || noLocales) {
			this.translationAllRows = [];
			this.translationCurrentSchema = null;
			if (this.translationTabHot) this.translationTabHot.loadData([]);
			if (statusMsg) {
				let msg = '';
				if (noLanguage && noLocales) {
					msg = 'To see translations, define a default language and add translation locales for this schema.';
				} else if (noLanguage) {
					msg = 'To see translations, define a default language for this schema (Schema → "in_language" field).';
				} else {
					msg = 'To see translations, add translation locales for this schema (Schema → "translations" field).';
				}
				statusMsg.textContent = msg;
				statusMsg.style.display = '';
			}
			if (filterBar) filterBar.style.display = 'none';
			if (container) container.style.display = 'none';
			return;
		}

		// Both language and locales present -- clear any status message and show controls.
		if (statusMsg) { statusMsg.textContent = ''; statusMsg.style.display = 'none'; }
		if (filterBar) filterBar.style.display = 'flex';
		if (container) container.style.display = '';

		const schema_name = schema_name_opt
			?? schema_dh.hot.getDataAtCell(schema_row, schema_dh.slot_name_to_column['name']);

		const default_language = locale_map[language_code]?.title ?? language_code ?? 'Base';
		const sortedLocales = Object.entries(locales).sort(([a], [b]) =>
			(locale_map[a]?.title || a).localeCompare(locale_map[b]?.title || b));

		// Store for use in locale column renderers and pivot builder.
		this.translationLocales = locales;
		this._translationSortedLocales = sortedLocales;
		this._translationLocaleMap = locale_map;
		this._translationDefaultLanguage = default_language;

		// Only initialise the HOT when the tab pane is visible -- HOT requires a
		// container with real dimensions.  If the tab is not active, skip HOT init
		// here; the shown.bs.tab handler will call _refreshTranslationTab() again
		// once the pane is visible.
		const pane = document.getElementById('translation-tab-pane');
		if (!pane?.classList.contains('active')) return;

		// Skip full rebuild if the same schema is already loaded.
		if (schema_name === this.translationCurrentSchema && this.translationTabHot) return;

		const { rows, colDefs, colHeaders, pathTplColIdx } =
			this._buildTranslationData(schema_name, locales, sortedLocales, locale_map, default_language);

		// Cache all rows; select changes will re-filter via _applyTranslationFilter.
		this.translationAllRows = rows;
		// Cache non-pivot colDefs/colHeaders for restoration when pivot is toggled off.
		this._translationColDefs    = colDefs;
		this._translationColHeaders = colHeaders;
		this._translationSchemaName = schema_name;

		// Compute which rows the current select value includes, then pass that
		// directly to _initTranslationHot so it is never initialised with empty data.
		const filterVal = document.getElementById('translation-filter-select')?.value || 'all';
		const initialData = this._filterTranslationRows(filterVal, rows);

		// Always init HOT with non-pivot layout; pivot will be re-applied below if needed.
		this.translationPivotMode = false;
		this._initTranslationHot(colDefs, colHeaders, pathTplColIdx, initialData);

		// Reset locale column visibility and rebuild the filter-bar checkboxes.
		this.translationHiddenLocaleCols = new Set();
		const localeCtrl = document.getElementById('translation-tab-locale-controls');
		if (localeCtrl) {
			if (sortedLocales.length >= 2) {
				// Locale columns start at physical index 8 (after the 8 fixed columns).
				const localeColStart = 8;
				localeCtrl.innerHTML = sortedLocales.map(([locale], i) => {
					const name = locale_map[locale]?.title || locale;
					return `<label class="form-check form-check-inline mb-0 small" style="cursor:pointer;user-select:none">` +
						`<input type="checkbox" class="form-check-input translation-locale-cb" ` +
						`data-col-idx="${localeColStart + i}" checked> ${name}</label>`;
				}).join('');
			} else {
				localeCtrl.innerHTML = '';
			}
		}

		this.translationCurrentSchema = schema_name;

		// If the pivot checkbox is on, switch to pivot layout now.
		const pivotCb = document.getElementById('translation-pivot-cb');
		if (pivotCb?.checked) {
			this.translationPivotMode = true;
			this._applyTranslationFilter();
		} else {
			this.translationTabHot?.updateSettings({
				hiddenColumns: { columns: this._translationHiddenCols(filterVal), indicators: false },
			});
		}
	}

	/**
	 * Apply the active filter-bar selections to the Translation HOT by hiding
	 * rows whose category is not currently checked.
	 */
	/**
	 * Filter translationAllRows according to the given select value, re-sort
	 * schema_slots by slot_group→rank, and assign fresh _groupIdx values via
	 * object spread (avoids mutating the shared translationAllRows objects).
	 */
	_filterTranslationRows(val, allRows) {
		let rows;
		if (val === 'all')               rows = allRows;
		else if (val === 'schema_slots') rows = allRows.filter(r => r.type === 'schema slot');
		else if (val === 'slots')        rows = allRows.filter(r => r._category === 'slots' && r.type !== 'schema slot');
		else                             rows = allRows.filter(r => r._category === val);

		// schema_slots: sort by slot_group → rank (schema definition order).
		if (val === 'schema_slots') {
			rows = rows.slice().sort((a, b) => {
				const sgCmp = (a.slot_group || '').localeCompare(b.slot_group || '');
				if (sgCmp !== 0) return sgCmp;
				const rCmp = (a._rank || 0) - (b._rank || 0);
				if (rCmp !== 0) return rCmp;
				return a.key.localeCompare(b.key);
			});
		}

		// slots (class slots and attributes): restore raw HOT source table order.
		if (val === 'slots') {
			rows = rows.slice().sort((a, b) => a._insertionOrder - b._insertionOrder);
		}

		// Recompute _groupIdx for the alternating tint (each filtered view gets
		// its own sequence so switching filters always looks correct).
		let gIdx = 0, prevGrp;
		return rows.map(r => {
			const grp = `${r.schema_part}|${r.key}|${r.sub_part}|${r.sub_key}`;
			if (prevGrp !== undefined && grp !== prevGrp) gIdx++;
			prevGrp = grp;
			return { ...r, _groupIdx: gIdx };
		});
	}

	/**
	 * Hidden-columns array for the current filter.
	 *
	 * Non-pivot: Col 1=Slot Group, Col 3=Sub-Key, Col 4=schema_part (always),
	 *            Col 5=sub_part (always), Col N=_pathTpl (always).
	 * Pivot:     Col 1=Slot Group, Col 3=Sub-Key (same show/hide rules; no internal cols).
	 */
	_translationHiddenCols(filterVal) {
		const hideSubKey    = filterVal === 'schema' || filterVal === 'classes' || filterVal === 'schema_slots';
		const showSlotGroup = filterVal === 'schema_slots' || filterVal === 'slots';
		if (this.translationPivotMode) {
			const hidden = [];
			if (!showSlotGroup) hidden.push(1);
			if (hideSubKey)     hidden.push(3);
			return hidden;
		}
		const hidden = [4, 5]; // schema_part, sub_part always hidden
		if (!showSlotGroup) hidden.push(1);
		if (hideSubKey)     hidden.push(3);
		hidden.push(this.translationPathTplColIdx);
		if (this.translationHiddenLocaleCols?.size) hidden.push(...this.translationHiddenLocaleCols);
		return hidden;
	}

	_applyTranslationFilter() {
		const hot = this.translationTabHot;
		if (!hot) return;

		const val     = document.getElementById('translation-filter-select')?.value || 'all';
		const pivotCb = document.getElementById('translation-pivot-cb');
		const pivot   = pivotCb?.checked ?? false;
		const prevPivot = this.translationPivotMode;
		this.translationPivotMode = pivot;

		const allRows  = this.translationAllRows || [];
		const filtered = this._filterTranslationRows(val, allRows);

		// Show/hide locale-column checkboxes (irrelevant in pivot mode).
		const localeCtrl = document.getElementById('translation-tab-locale-controls');
		if (localeCtrl) localeCtrl.style.display = pivot ? 'none' : '';

		if (pivot) {
			// The columns fit the kinds of text shown: a form's text (Forms) has
			// Wording, Placeholder and Button where a schema's has Comments and Examples.
			const fields = pivotColumnsFor(filtered, val);
			this._translationPivotFields = fields;
			const pivotData = this._buildTranslationDataPivot(
				filtered,
				this._translationSortedLocales || [],
				this._translationLocaleMap     || {},
				this._translationDefaultLanguage || 'Base',
				fields
			);
			const { colDefs, colHeaders } = this._buildPivotColDefs(this._translationSchemaName || '', this, fields);
			hot.updateSettings({
				columns:          colDefs,
				colHeaders,
				fixedColumnsStart: 5,
				hiddenColumns:    { columns: this._translationHiddenCols(val), indicators: false },
				data:             pivotData,
			});
		} else {
			if (prevPivot && this._translationColDefs) {
				// Switching back from pivot: restore non-pivot column layout together
				// with the refreshed data in one updateSettings call.
				hot.updateSettings({
					columns:          this._translationColDefs,
					colHeaders:       this._translationColHeaders,
					fixedColumnsStart: 8,
					hiddenColumns:    { columns: this._translationHiddenCols(val), indicators: false },
					data:             filtered,
				});
			} else {
				hot.loadData(filtered);
				hot.updateSettings({ hiddenColumns: { columns: this._translationHiddenCols(val), indicators: false } });
			}
		}
		hot.render();
		setTimeout(() => hot.render(), 0);

		// Re-run any active search so highlights and nav buttons respect the filter.
		const searchField = document.getElementById('search-field');
		if (searchField?.value) $(searchField).trigger('keyup');
	}

	/**
	 * Enacts change to a classes' locales with appropriate creation or
	 * deletion.
	 */
	setLocales(changes, grid_changes, hot) {
		const dh_schema = this.context.dhs.Schema;

		let old_langs = changes.locales.old_value
			? new Set(changes.locales.old_value.split(MULTIVALUED_DELIMITER))
			: new Set();
		let new_langs_user = changes.locales.value
			? new Set(changes.locales.value.split(MULTIVALUED_DELIMITER))
			: new Set();

		// -- Strip any locale that duplicates the default language -----------------
		const in_lang_col  = dh_schema.slot_name_to_column['in_language'];
		const row          = grid_changes[0]?.[0] ?? 0;
		const default_lang = (in_lang_col !== undefined)
			? (hot.getDataAtCell(row, in_lang_col) || '').trim()
			: '';
		const locale_map = this.schema.enums?.LanguagesMenu?.permissible_values || {};
		// newly_added_dup: user just tried to add the default language as a translation locale.
		const newly_added_dup = default_lang
			? (new_langs_user.has(default_lang) && !old_langs.has(default_lang))
			: false;
		// Always remove the default language from the translation locale set.
		const new_langs = new Set(new_langs_user);
		if (default_lang) new_langs.delete(default_lang);

		let deleted = Array.from(old_langs.difference(new_langs).keys());
		let created = Array.from(new_langs.difference(old_langs).keys());

		if (deleted.length || created.length || newly_added_dup) {
			let deleted_titles = deleted.map((item) => locale_map[item]?.title || item);
			let created_titles = created.map((item) => locale_map[item]?.title || item);
			const filtered_value = Array.from(new_langs).join(MULTIVALUED_DELIMITER);

			// Only-duplicate case: alert and revert silently (no confirm needed).
			if (!deleted.length && !created.length && newly_added_dup) {
				const dup_title = locale_map[default_lang]?.title || default_lang;
				dhAlert(
					`"${dup_title}" cannot be added as a translation locale ` +
					`because it is already set as the default language.`,
					{ title: 'Duplicate locale not allowed' }
				);
				hot.setDataAtCell(
					grid_changes.map(([r, col]) => [r, col, filtered_value]),
					'locale_confirm'
				);
				return false;
			}

			let message = `Please confirm that you would like to: \n\n`;
			if (deleted.length) {
				message += `DELETE A LOCALE AND ALL ITS TRANSLATIONS for: ${deleted_titles.join('; ')}\n\n`;
			}
			if (created.length) {
				message += `ADD LOCALE(s): ${created_titles.join('; ')}`;
			}
			if (newly_added_dup) {
				const dup_title = locale_map[default_lang]?.title || default_lang;
				if (created.length || deleted.length) message += '\n\n';
				message += `NOTE: "${dup_title}" cannot be added as a translation locale ` +
					`because it is already set as the default language.`;
			}

			// Block the HOT change; re-apply after confirmation via 'locale_confirm'
			// action so beforeChange skips this check on the second pass.
			dhConfirm(message, { title: 'Confirm locales' }).then((confirmed) => {
				if (confirmed) {
					const locales = dh_schema.getLocales();
					for (const locale of deleted) {
						delete locales[locale];
					}
					for (const locale of created) {
						locales[locale] = {};
					}
					hot.setDataAtCell(
						grid_changes.map(([r, col]) => [r, col, filtered_value]),
						'locale_confirm'
					);
				}
			});
			return false; // block initially; re-applied if user confirms
		}
		return true;
	};

	/**
	 * Watch a Class, Field, Enum or Permissible Value tab for renames (its key
	 * cell edited) and deleted rows, and queue them for the schema's forms.
	 */
	_addFormSyncHooks(dh, class_name) {
		const what = FORM_SYNC_TABS[class_name];
		const keyField = what === 'pv' ? 'text' : 'name';
		const col = (f) => dh.slot_name_to_column[f];
		const fieldOf = (p) => (typeof p === 'number' ? dh.slots?.[p]?.name : p);
		const cell = (phys, f) => (col(f) === undefined ? null : dh.hot.getSourceDataAtCell(phys, col(f)));
		dh.hot.addHook('afterChange', (changes, source) => {
			if (!changes || ['loadData', 'updateData', 'upload', 'add_row', 'validation_revert'].includes(source)) return;
			for (const [row, p, oldVal, newVal] of changes) {
				// A field's slot group decides its section in the forms.
				if (what === 'slot' && fieldOf(p) === 'slot_group') {
					if ((oldVal ?? '') === (newVal ?? '')) continue;
					const phys = dh.hot.toPhysicalRow(row);
					const slot = cell(phys, 'name');
					if (slot) this._queueFormSync({ type: 'regroup', what, schema: cell(phys, 'schema_id'), from: String(slot) });
					continue;
				}
				if (fieldOf(p) !== keyField) continue;
				if (!oldVal || !newVal || oldVal === newVal) continue;
				const phys = dh.hot.toPhysicalRow(row);
				this._queueFormSync({
					type: 'rename', what, schema: cell(phys, 'schema_id'),
					from: String(oldVal), to: String(newVal), enum: what === 'pv' ? cell(phys, 'enum_id') : null,
				});
			}
		});
		dh.hot.addHook('beforeRemoveRow', (a0, a1, a2) => {
			// Physical rows: the first argument, or the third when the grid reports visual rows.
			const rows = Array.isArray(a0) ? a0 : Array.isArray(a2) ? a2 : [];
			for (const phys of rows) {
				const from = cell(phys, keyField);
				if (!from) continue;
				this._queueFormSync({
					type: 'delete', what, schema: cell(phys, 'schema_id'),
					from: String(from), enum: what === 'pv' ? cell(phys, 'enum_id') : null,
				});
			}
		});
	}

	_queueFormSync(event) {
		if (!event.schema || !this.getSchemaForms(event.schema)) return;
		(this._formSyncQueue ??= []).push(event);
		// After the edit and any cascade it sets off have finished.
		this._formSyncTimer ??= setTimeout(() => this._flushFormSync(), 0);
	}

	/** Carry queued renames and deletes into the forms, checked against the schema as it now stands. */
	_flushFormSync() {
		const queue = this._formSyncQueue ?? [];
		this._formSyncQueue = [];
		this._formSyncTimer = null;
		const bySchema = new Map();
		for (const ev of queue) {
			if (!bySchema.has(ev.schema)) bySchema.set(ev.schema, []);
			bySchema.get(ev.schema).push(ev);
		}
		let changed = false;
		for (const [name, events] of bySchema) {
			const forms = this.getSchemaForms(name);
			if (!forms) continue;
			let schema;
			try {
				const built = this._buildSchemaYaml(name);
				if (!built) continue;
				schema = schemaFromText(built.yaml_string, 'schema.yaml');
			} catch (e) {
				console.warn('Forms not updated after a Schema Builder edit:', e);
				continue;
			}
			if (applySchemaEdits(forms, schema, events).length) changed = true;
		}
		if (changed) this.formTab?.refresh?.();
	}

	/* Currently functionality exclusive to Schema Builder tabs:
	 *Empty table render will still trigger .cells () for all row 0 columns 
	*/
	initTab (dh, class_name, hot_settings) {

		// 
		// At moment we have to rely on the grid's .cells() call in 
		// createHot() hot_settings to apply styling to slot report, so
		// add quick lookup parameters to help that.
		dh.schema_name_column = dh.slot_name_to_column['schema_id'];
		dh.slot_class_id_column = dh.slot_name_to_column['class_id'];
		dh.slot_name_column = dh.slot_name_to_column['name'];
		dh.slot_title_column = dh.slot_name_to_column['title'];
		dh.slot_rank_column = dh.slot_name_to_column['rank'];
		dh.slot_type_column = dh.slot_name_to_column['slot_type'];
		dh.slot_group_column = dh.slot_name_to_column['slot_group'];

		// Guard: prevent clearing a required field.  Registered once per DH.
		// Uses change[i][3] = change[i][2] (restore old value) rather than
		// return false so only the offending cell in a paste batch is blocked.
		if (!dh._requiredFieldGuardAdded) {
			dh._requiredFieldGuardAdded = true;
			dh.hot.addHook('beforeChange', (changes, source) => {
				if (!changes) return;
				// Let bulk-load and programmatic sources through unchanged.
				if (['loadData', 'add_row', 'upload', 'batch_updates',
						 'UndoRedo.undo', 'UndoRedo.redo'].includes(source)) return;
				for (let i = 0; i < changes.length; i++) {
					const [row, prop, oldVal, newVal] = changes[i];
					// Block only when the new value is empty and the old value was not.
					const newEmpty = newVal === null || newVal === undefined
						|| String(newVal).trim() === '';
					const oldEmpty = oldVal === null || oldVal === undefined
						|| String(oldVal).trim() === '';
					if (!newEmpty || oldEmpty) continue;
					const colIdx = dh.slot_name_to_column[prop];
					if (colIdx === undefined) continue;
					const slotDef = dh.slots?.[colIdx];
					if (!slotDef?.required) continue;
					// ClassSlot-tab exception: class_id is not required for schema-level
					// slots (slot_type null / '' / 'slot') if they appear in ClassSlot.
					if (class_name === 'ClassSlot' && prop === 'class_id') {
						const stCol = dh.slot_name_to_column['slot_type'];
						if (stCol !== undefined) {
							const st = dh.hot.getDataAtCell(row, stCol);
							if (!st || st === '' || st === 'slot') continue;
						}
					}
					// Restore old value -- silently blocks the clear.
					changes[i][3] = changes[i][2];
				}
			});
		}

		// Renames and deletes of classes, fields, enumerations and menu values
		// carry into the schema's forms (extensions.forms).
		if (FORM_SYNC_TABS[class_name] && !dh._formSyncAdded) {
			dh._formSyncAdded = true;
			this._addFormSyncHooks(dh, class_name);
		}

		switch (class_name) {
			case 'Schema': {
				this.hotSettingsMenuHooks(dh, hot_settings, 'Schema', ['name']);
				// Refresh dependent-tab menus when the user selects a different schema row.
				// SchemaClassMenu, SchemaSlotMenu, SchemaSlotGroupMenu, and SchemaEnumMenu
				// are schema-scoped (they filter by the selected schema) and are used by
				// Class, Slot, SlotGroup and other tabs -- not the Schema tab itself.
				// Without this hook those menus would stay stale until a data-change event
				// in one of the dependent tabs happened to trigger their own refresh.
				let _lastSchemaRow = null;
				dh.hot.addHook('afterSelection', (row, _col) => {
					if (row !== _lastSchemaRow) {
						_lastSchemaRow = row;
						// Defer the menu refresh to the next event-loop tick so it does not
						// interfere with HOT's keyboard-listener state on the newly selected
						// row.  Calling refreshMenusForTab synchronously here (combined with
						// the afterSelectionEnd double-fire from crudCalculateDependentKeys)
						// causes multiple hot.updateSettings({columns}) calls that disrupt
						// HOT's key-event handling, silently swallowing the first character
						// the user types into any cell on a freshly selected schema row.
						setTimeout(() => {
							// Only refresh when a schema row is actually selected.
							// restartInterface() calls selectCell(0,0) then immediately
							// deselectCell() -- the setTimeout fires while HOT is deselected,
							// causing getSchemaEditorSelectedSchema() to return null and
							// refreshMenus() to fall back to DH_LinkML enums (wrong schema).
							// Skipping here is safe: afterDeselect (below) resets _lastSchemaRow
							// to null, so the next user click on any row triggers a fresh refresh.
							if (!dh.hot.getSelected()?.length) return;
							// refreshMenusForTab updates the dropdown sources in dependent tabs
							// (Class, Slot, SlotGroup, Enum …) when the user switches Schema rows.
							// It calls updateColumnSettings only on those dependent DHs, never on
							// the Schema DH itself, so the Schema tab's scroll position is unaffected.
							this.refreshMenusForTab('Schema');
							this._refreshTranslationTab();
							this.formTab?.refresh();
						}, 0);
					}
				});
				// A schema's locales follow it when its name changes (or the
				// change is undone), and go when its row is cleared.
				dh.hot.addHook('afterChange', (changes, source) =>
					this._schemaLocalesFollowName(dh, changes, source));
				// Reset _lastSchemaRow when HOT is programmatically deselected
				// (restartInterface calls selectCell(0,0) then deselectCell()).
				// Without this, _lastSchemaRow stays at 0 and a subsequent user click
				// on Schema row 0 is seen as 'same row -- skip', so menus never refresh
				// and SchemaEnumMenu shows the previous schema's enums.
				dh.hot.addHook('afterDeselect', () => {
					_lastSchemaRow = null;
					// Disable the Translation tab whenever the Schema selection is cleared.
					const _tBtn = document.getElementById('translation-tab-btn');
					_tBtn?.classList.add('disabled');
					_tBtn?.parentElement?.classList.add('disabled');
					this.formTab?.setEnabled(false);
				});

				// Validate root_class: the named class must not have its own slot/field
				// definitions. A container (root) class should only reference other tables
				// via auto-generated attributes, not define its own fields.
				const rootClassCol = dh.slot_name_to_column['root_class'];
				if (rootClassCol !== undefined) {
					dh.hot.addHook('afterChange', (changes, source) => {
						if (!changes) return;
						// Skip programmatic fills (ifabsent defaults, file loads, reversions).
						if (['loadData','updateData','upload','add_row','validation_revert'].includes(source)) return;
						for (const [row, col, oldVal, newVal] of changes) {
							if (col !== rootClassCol) continue;
							if (!newVal || newVal === oldVal) continue;
							const slotDh = this.context.dhs['ClassSlot'];
							if (!slotDh) continue;
							const classIdCol = slotDh.slot_class_id_column;
							if (classIdCol === undefined) continue;
							// Scope check to the same schema to avoid false positives from
							// other schemas loaded in the same session.
							const schemaName = dh.hot.getDataAtCell(row, dh.slot_name_column);
							const schemaIdCol = slotDh.schema_name_column;
							const hasSlots = slotDh.hot.getSourceData().some(slotRow => {
								if (slotRow[classIdCol] !== newVal) return false;
								if (schemaName && schemaIdCol !== undefined) {
									return slotRow[schemaIdCol] === schemaName;
								}
								return true;
							});
							if (hasSlots) {
								dhAlert(
									`"${newVal}" already has field definitions and cannot be used ` +
									`as the root table. The root table should only reference other ` +
									`tables via its attributes, not define its own fields.`
								);
								dh.hot.setDataAtCell(row, col, oldVal || '', 'validation_revert');
							}
						}
					});
				}

				// Validate: translation locales must not duplicate the default language.
				const inLangCol  = dh.slot_name_to_column['in_language'];
				const localesCol = dh.slot_name_to_column['locales'];
				if (inLangCol !== undefined && localesCol !== undefined) {
					const origGetInvalidCells = dh.getInvalidCells.bind(dh);
					dh.getInvalidCells = (data) => {
						const errors = origGetInvalidCells(data);
						const result = { ...errors };
						const lm = this.schema.enums?.LanguagesMenu?.permissible_values || {};
						for (let vRow = 0; vRow < data.length; vRow++) {
							const row = data[vRow];
							if (!row) continue;
							const defaultLang = (row[inLangCol] || '').trim();
							const localesRaw  = (row[localesCol] || '').trim();
							if (!defaultLang || !localesRaw) continue;
							const locales = localesRaw.split(MULTIVALUED_DELIMITER).map(s => s.trim()).filter(Boolean);
							if (!locales.includes(defaultLang)) continue;
							const langTitle = lm[defaultLang]?.title || defaultLang;
							const vRowStr = String(vRow);
							const colStr  = String(localesCol);
							if (!result[vRowStr]) result[vRowStr] = {};
							if (!result[vRowStr][colStr]) {
								result[vRowStr][colStr] =
									`"${langTitle}" is also set as the default language -- ` +
									`remove it from the translation languages`;
							}
						}
						return result;
					};
				}
				break;
			}
			case 'Class': {
				this.hotSettingsMenuHooks(dh, hot_settings, 'Class', ['name', 'schema_id', 'description']);
				const treeRootCol = dh.slot_name_to_column['tree_root'];
				const nameCol     = dh.slot_name_to_column['name'];

				if (treeRootCol !== undefined) {
					// Hide the tree_root column via HOT's hiddenColumns plugin.  The column
					// remains in the HOT config (not removed) and is managed via the Schema
					// tab's "Root Table" (root_class) field, not edited directly.
					hot_settings.hiddenColumns = { columns: [treeRootCol], indicators: false };
					dh._permanentlyHiddenCols = new Set([treeRootCol]);
				}

				// Keep tree_root column read-only in case the user reveals it.
				// Root-class rows (tree_root=true) are shown (not hidden) but rendered
				// read-only and dimmed for non-expert users, communicating that the root
				// table is managed via the Schema tab's "Root Table" field rather than
				// edited directly.
				// cells() checks both the row's own tree_root column value AND the Schema
				// tab's root_class field, covering schemas that use either mechanism.
				// With a typical Class tab size (~20 rows × ~15 columns) the per-render
				// overhead is negligible and no secondary render / caching is needed.
				hot_settings.cells = (row, col) => {
					if (col === treeRootCol) return { readOnly: true };
					if (!this.context.expert_user) {
						const physRow = dh.hot.toPhysicalRow(row);
						if (physRow !== null) {
							// Check tree_root column directly in the row data.
							if (treeRootCol !== undefined) {
								const treeRootVal = dh.hot.getSourceDataAtCell(physRow, treeRootCol);
								if (treeRootVal === true || treeRootVal === 'true') {
									return { readOnly: true, className: 'htDimmed' };
								}
							}
							// Also check Schema tab's root_class field (for schemas that
							// set root_class without setting tree_root directly on the class).
							if (nameCol !== undefined) {
								const schemaDh = this.context.dhs['Schema'];
								if (schemaDh) {
									const selRow = this.context.selectedTableRow('Schema');
									if (selRow >= 0) {
										const rcCol = schemaDh.slot_name_to_column['root_class'];
										if (rcCol !== undefined) {
											const rootName = schemaDh.hot.getDataAtCell(selRow, rcCol);
											if (rootName && dh.hot.getSourceDataAtCell(physRow, nameCol) === rootName) {
												return { readOnly: true, className: 'htDimmed' };
											}
										}
									}
								}
							}
						}
					}
					return {};
				};

				// Cascade class-name renames into class_id FK columns on
				// dependent tabs. slot.class_id has no FK enforcement for
				// schema-level slots, so stale references must be fixed up
				// explicitly when a class is renamed.
				const classSchemaIdCol = dh.slot_name_to_column['schema_id'];
				if (nameCol !== undefined && classSchemaIdCol !== undefined) {
					dh.hot.addHook('afterChange', (changes, source) => {
						if (!changes) return;
						if (['loadData', 'updateData', 'upload', 'add_row',
							'validation_revert', 'cascade_rename'].includes(source)) return;
						const nameChanges = changes.filter(([, col, oldVal, newVal]) =>
							col === nameCol && oldVal && newVal && oldVal !== newVal
						);
						if (nameChanges.length === 0) return;

						for (const [row, , oldName, newName] of nameChanges) {
							const physRow = dh.hot.toPhysicalRow(row);
							const schemaId = dh.hot.getSourceDataAtCell(physRow, classSchemaIdCol);
							if (!schemaId) continue;

							for (const depTabName of ['Slot', 'UniqueKey']) {
								const depDh = this.context.dhs[depTabName];
								if (!depDh) continue;
								const depClassIdCol  = depDh.slot_name_to_column['class_id'];
								const depSchemaIdCol = depDh.slot_name_to_column['schema_id'];
								if (depClassIdCol === undefined) continue;

								const physRows = [];
								for (let pr = 0; pr < depDh.hot.countSourceRows(); pr++) {
									if (depSchemaIdCol !== undefined &&
										depDh.hot.getSourceDataAtCell(pr, depSchemaIdCol) !== schemaId) continue;
									if (depDh.hot.getSourceDataAtCell(pr, depClassIdCol) !== oldName) continue;
									physRows.push(pr);
								}
								if (physRows.length > 0) {
									// Write directly to source data instead of setDataAtCell.
									// HOT's post-setDataAtCell `done` callback calls getCell(),
									// which crashes when the tab is hidden (viewport not yet
									// initialised → startRow undefined).
									const sourceData = depDh.hot.getSourceData();
									for (const pr of physRows) {
										if (sourceData[pr]) sourceData[pr][depClassIdCol] = newName;
									}
									depDh.hot.render();
								}
							}
						}
					});
				}

				// -- Cross-schema paste guard ----------------------------------------
				// Pasting rows copied from a different schema's Class (Table) tab
				// crashes HOT when the grid is empty (viewport calculator not
				// initialised → startRow undefined) and would inject foreign class
				// definitions.  Block it and direct the user to right-click
				// "Copy to schema…" instead.
				if (classSchemaIdCol !== undefined) {
					dh.hot.addHook('beforePaste', (data) => {
						if (!dh.hot.rootElement?.closest('.tab-pane.show')) return; // inactive tab
						if (dh.hot.getActiveEditor()?.isOpened()) return;
						const pastedSchema = data[0]?.[classSchemaIdCol];
						if (!pastedSchema) return; // not DH table data -- allow
						const userSchema = this.getSchemaEditorSelectedSchema();
						if (!userSchema || pastedSchema === userSchema) return; // same schema -- allow
						dhAlert(
							`The copied table belongs to schema "<b>${pastedSchema}</b>", ` +
							`not the current schema "<b>${userSchema}</b>".<br><br>` +
							`To copy tables between schemas, right-click a row and choose ` +
							`<b>Copy to schema\u2026</b>`,
							{ title: 'Cross-schema paste not allowed', html: true }
						);
						return false;
					});
				}
				break;
			}
			case 'Slot': {
				// Hide slot_type -- Slot (schema-level) only shows schema.slots entries
				// where slot_type is always 'slot'. class_id is absent from the
				// specification entirely (removed in injectDynamicClasses).
				const slotTypeCol = dh.slot_name_to_column['slot_type'];
				if (slotTypeCol !== undefined) {
					hot_settings.hiddenColumns = { columns: [slotTypeCol], indicators: false };
					dh._permanentlyHiddenCols = new Set([slotTypeCol]);
				}
				this.initSlotTab(dh, hot_settings);
				this.hotSettingsMenuHooks(dh, hot_settings, 'Slot', ['name', 'description', 'slot_group']);
				break;
			}
			case 'ClassSlot':
				this.initSlotTab(dh, hot_settings);
				this.hotSettingsMenuHooks(dh, hot_settings, 'ClassSlot', ['name', 'description', 'slot_group']);
				break;
			case 'Enum':
				this.hotSettingsMenuHooks(dh, hot_settings, 'Enum', ['name', 'description']);
				break;
			case 'UniqueKey':
				this.initUniqueKeyTab(dh, hot_settings);
				// Note: hotSettingsMenuHooks is intentionally NOT registered for UniqueKey.
				// UniqueKeySlotMenu is rebuilt by the Schema tab's afterSelection hook whenever
				// the user switches schema rows -- registering it here too caused spurious
				// rebuilds during loadData (changeRowVisibility) with a stale schema context,
				// which emptied the slot list.  The afterBeginEditing hook in initUniqueKeyTab
				// queries the Slot tab directly so it is immune to menu-rebuild timing.
				break;
		}
	};

	/**
	 * In "Records by selected key(s)" mode, hide rows whose matchCol value equals
	 * the selected schema's root_class.  Used by afterRender hooks on the Class
	 * tab (matches "name") and the Slot tab (matches "class_id").
	 *
	 * @param {Object} dh       DataHarmonizer instance to operate on.
	 * @param {number} matchCol Column index whose value is compared to root_class.
	 */
	_hideRootClassRows(dh, matchCol) {
		const schemaDh = this.context.dhs['Schema'];
		if (!schemaDh) return;
		const selRow = this.context.selectedTableRow('Schema');
		if (selRow < 0) return;
		const rootClassCol = schemaDh.slot_name_to_column['root_class'];
		if (rootClassCol === undefined) return;
		const rootClassName = schemaDh.hot.getDataAtCell(selRow, rootClassCol);
		if (!rootClassName) return;

		const hrPlugin = dh.hot.getPlugin('hiddenRows');
		if (!hrPlugin || !hrPlugin.enabled) return;
		const alreadyHidden = new Set(hrPlugin.getHiddenRows());
		const toHide = [];
		for (let p = 0; p < dh.hot.countSourceRows(); p++) {
			const val = dh.hot.getSourceDataAtCell(p, matchCol);
			if (val === rootClassName) {
				const v = dh.hot.toVisualRow(p);
				if (v !== null && !alreadyHidden.has(v)) toHide.push(v);
			}
		}
		if (toHide.length > 0) hrPlugin.hideRows(toHide);
	}

	/**
	 * Register grid hooks that trigger a menu refresh whenever rows in
	 * this tab are changed or removed.  Accepts a tab_name (key in TAB_MENU_MAP)
	 * so that the correct set of menus -- this tab's own menu plus all dependent
	 * tab menus -- is refreshed automatically.
	 */
	hotSettingsMenuHooks(dh, hot_settings, tab_name, keyColumns = null) {
		// Resolve slot names to column indices once at registration time.
		// afterChange `prop` equals the column index for array-based HOT data.
		const keyColSet = keyColumns
			? new Set(keyColumns.map(n => dh.slot_name_to_column[n]).filter(i => i !== undefined))
			: null;
		dh.hot.addHook('afterChange',
			(changes, source) => {
				if (!changes) return;
				// Skip when every change is a no-op (e.g. autocomplete commits the current value).
				if (changes.every(([, , oldVal, newVal]) => oldVal === newVal)) return;
				if (keyColSet && !changes.some(([, prop]) => keyColSet.has(prop))) return;
				this.refreshMenusForTab(tab_name, source);
			}
		);
		// afterCreateRow is omitted: a freshly-added empty row carries no name
		// value yet so no menu entry would be added anyway.
		// When the user has selected one or more whole rows (via the row-number
		// header) and presses Delete/Backspace, remove those rows with a cascade-
		// confirm dialog instead of HOT's default cell-clearing behaviour.
		// Individual cell selections let the key through so cell contents can still
		// be cleared normally.
		// Note: on macOS the physical Delete key sends e.key='Backspace'; HOT itself
		// registers both for emptySelectedCells, so both must be handled here.
		dh.hot.addHook('beforeKeyDown', (e) => {
			if (e.key !== 'Delete' && e.key !== 'Backspace') return;
			// If a cell editor is open the user is typing -- let the key through.
			if (dh.hot.getActiveEditor()?.isOpened()) return;
			// Only intercept when the selection covers all columns (whole-row selection).
			// A partial cell selection should still clear cell contents as normal.
			const selected = dh.hot.getSelected() || [];
			if (!selected.length) return;
			const nCols = dh.hot.countCols();
			const isWholeRowSelection = selected.every(([_r1, c1, _r2, c2]) =>
				Math.min(c1, c2) <= 0 && Math.max(c1, c2) === nCols - 1
			);
			if (!isWholeRowSelection) return;
			// Block HOT's emptySelectedCells shortcut before it runs.
			e.isImmediatePropagationEnabled = false;
			e.cancelBubble = true;
			if (e.repeat) return false;
			// For the Slot tab, use the custom field-removal dialog (which names the
			// fields and handles schema-slot cascade warnings).  Other tabs fall back
			// to the standard row-removal path (which shows a cascade confirm when
			// dependent records exist).
			if (dh._slotFieldRemover) {
				dh._slotFieldRemover();
			} else {
				dh.removeSelectedRows();
			}
			return false;
		});
	}

	//initSchemaTab (dh, hot_settings) {}

	/**
	 * Configure the UniqueKey tab so that the `unique_key_slots` multi-select
	 * picklist shows only the slots that belong to the row's class, grouped
	 * under an optgroup header labelled with the class title.
	 *
	 * DH's enableMultiSelection hook (registered earlier in afterBeginEditing)
	 * initialises Selectize with the flat global UniqueKeySlotMenu source.
	 * Our hook fires immediately after and replaces the option set with the
	 * per-row class-specific subset and a proper Selectize optgroup.
	 *
	 * Note: 'beforeStartEditingCell' is not a valid HOT hook; 'beforeStartEditing'
	 * is, but calling updateColumnSettings() from within it risks aborting the
	 * editing sequence via hot.updateSettings().  Hooking afterBeginEditing and
	 * directly repopulating the already-live Selectize instance is the only
	 * reliable approach.
	 */
	initUniqueKeyTab(dh, _hot_settings) {
		const ukSlotCol   = dh.slot_name_to_column['unique_key_slots'];
		const classIdCol  = dh.slot_name_to_column['class_id'];
		const schemaIdCol = dh.slot_name_to_column['schema_id'];
		if (ukSlotCol === undefined) return;
		// This column narrows its list per row inside selectize, so it keeps the
		// selectize pop-up list whichever multi-select editor is chosen.
		(dh.selectizeColumns ??= new Set()).add(ukSlotCol);

		// NOTE: this hook is registered here (inside initTab), which is called BEFORE
		// enableMultiSelection() registers DH's own afterBeginEditing hook.  Our hook
		// therefore fires FIRST -- before Selectize exists -- so all Selectize work is
		// deferred via setTimeout(0) to run after DH's hook has initialised it.
		dh.hot.addHook('afterBeginEditing', (row, col) => {
			if (col !== ukSlotCol) return;

			// Capture all necessary data synchronously (DH's hook will call finishEditing
			// shortly after, which cancels the HOT editor and may affect data access).
			const classId  = dh.hot.getDataAtCell(row, classIdCol);
			const schemaId = dh.hot.getDataAtCell(row, schemaIdCol);
			if (!classId || !schemaId) return;

			// Build the slot list directly from Slot tab source data so the result is
			// always fresh regardless of when (or whether) refreshMenus last ran for
			// UniqueKeySlotMenu.  This avoids timing races where the menu was rebuilt
			// with the wrong schema context (e.g. after switching away from a schema
			// row and back) and makes the filtering transparent: slots are included
			// exactly when their schema_id and class_id match the current row.
			const slotDh    = this.context.dhs['ClassSlot'];
			const slotItems = [];
			if (slotDh) {
				const slotHot = slotDh.hot;
				for (let sRow = 0; sRow < slotHot.countSourceRows(); sRow++) {
					if (slotHot.getSourceDataAtCell(sRow, slotDh.schema_name_column) !== schemaId) continue;
					const rowType = slotHot.getSourceDataAtCell(sRow, slotDh.slot_type_column);
					if (rowType !== 'slot_usage' && rowType !== 'attribute') continue;
					if (slotHot.getSourceDataAtCell(sRow, slotDh.slot_class_id_column) !== classId) continue;
					const rowName  = slotHot.getSourceDataAtCell(sRow, slotDh.slot_name_column);
					if (!rowName) continue;
					const rowTitle = slotHot.getSourceDataAtCell(sRow, slotDh.slot_title_column);
					const rowRank  = slotHot.getSourceDataAtCell(sRow, slotDh.slot_rank_column);
					const rowGroup = slotHot.getSourceDataAtCell(sRow, slotDh.slot_group_column);
					slotItems.push({
						depth: 0,
						label:    rowTitle || rowName,
						value:    rowName,
						_id:      rowName,
						optgroup: rowGroup || '',
						rank:     (rowRank !== null && rowRank !== '') ? (parseInt(rowRank) || Infinity) : Infinity,
					});
				}
			}
			slotItems.sort((a, b) => (a.rank - b.rank) || a.label.localeCompare(b.label));
			if (slotItems.length === 0) return;

			// Defer Selectize manipulation until after DH's afterBeginEditing hook has
			// run and initialised the Selectize instance on #multiselect-text .multiselect.
			setTimeout(() => {
				// Update the popup label to the DH_TERMS-translated column title so it
				// matches the column header (e.g. "Unique key fields" in default mode).
				const labelSpan = document.querySelector('#multiselect-text > span');
				if (labelSpan) labelSpan.textContent = this.context.applyDhTerms('{{Unique key slots}}');

				const selectize = $('#multiselect-text .multiselect')[0]?.selectize;
				if (!selectize) return;

				// Save currently-selected items (DH pre-populates from the cell value).
				const currentItems = [...(selectize.items || [])];

				// Ensure the optgroup_header renderer is set; DH only sets it when it
				// initialises Selectize with optgroups, so we add it post-hoc here.
				if (!selectize.settings.render) selectize.settings.render = {};
				selectize.settings.render.optgroup_header = (data, escape) =>
					`<div class="dh-selectize-group-header">${escape(data.label)}</div>`;
				selectize.renderCache = {};  // flush so the new renderer takes effect

				selectize.clear(true);    // remove selected chips, silently
				selectize.clearOptions(); // wipe option dict + dropdown DOM

				// Register one optgroup per named slot_group, in the order of first
				// appearance after rank-sorting.  Slots with no slot_group (optgroup='')
				// are rendered without a header and need no registered optgroup.
				const groupsSeen = new Set();
				for (const item of slotItems) {
					if (item.optgroup && !groupsSeen.has(item.optgroup)) {
						groupsSeen.add(item.optgroup);
						selectize.addOptionGroup(item.optgroup, { label: item.optgroup });
					}
				}
				for (const item of slotItems) {
					selectize.addOption(item);
				}

				// Restore previously-selected values that still exist in the filtered set.
				const valid = currentItems.filter(v => v in selectize.options);
				if (valid.length > 0) selectize.setValue(valid, true);
				selectize.refreshOptions(false);
			}, 0);
		});

		// Override addRows: show a class picker instead of the generic
		// empty-parent-key-modal when no class has been pre-selected as the FK.
		const originalAddRows = dh.addRows.bind(dh);
		dh.addRows = (row_where, numRows, startRowIndex = false) => {
			const parents    = this.context.crudGetParents?.(dh.template_name) ?? {};
			const hasParents = Object.keys(parents).length > 0;
			if (!hasParents) { originalAddRows(row_where, numRows, startRowIndex); return; }
			const [, errors] = this.context.crudGetForeignKeyValues(parents);
			if (!errors)    { originalAddRows(row_where, numRows, startRowIndex); return; }
			// Parents not satisfied -- show class picker dialog instead of generic modal.
			this._addUniqueKeyRowDialog(dh, row_where, numRows);
		};
	}

	/**
	 * Shows a class-picker dialog when the user presses "Add rows" on the UniqueKey
	 * tab but no class has been selected as the parent FK yet.  On confirmation,
	 * adds the requested number of rows pre-filled with the selected schema_id and
	 * class_id.
	 */
	async _addUniqueKeyRowDialog(dh, row_where, numRows) {
		numRows = parseInt(numRows); // Footer passes a string from the input field.
		// Determine the active schema_id from the Schema tab selection.
		const schemaId = this.getSchemaEditorSelectedSchema();
		if (!schemaId) {
			await dhAlert(
				'Select a schema on the Schema tab first before adding a unique key.',
				{ title: 'No Schema Selected' }
			);
			return;
		}

		// Build class list from the Class tab, filtered to the active schema.
		const classDh = this.context.dhs['Class'];
		const classes = [];
		if (classDh) {
			const nameCol   = classDh.slot_name_to_column['name'];
			const schemaCol = classDh.slot_name_to_column['schema_id'];
			const titleCol  = classDh.slot_name_to_column['title'];
			for (let row = 0; row < classDh.hot.countSourceRows(); row++) {
				if (classDh.hot.getSourceDataAtCell(row, schemaCol) !== schemaId) continue;
				const name = classDh.hot.getSourceDataAtCell(row, nameCol);
				if (!name) continue;
				const title = (titleCol !== undefined)
					? classDh.hot.getSourceDataAtCell(row, titleCol)
					: null;
				classes.push({ name, label: title || name });
			}
		}

		if (classes.length === 0) {
			await dhAlert(
				`No classes found for schema "${schemaId}". Add classes on the Class tab first.`,
				{ title: 'No Classes' }
			);
			return;
		}

		// Build a <select> dropdown of available classes.
		const selectId = 'uk-add-row-class-picker';
		const options  = classes
			.map(c => `<option value="${c.name}">${c.label}</option>`)
			.join('');
		const html = [
			`<label for="${selectId}"><strong>Select a table (class) for the new unique key:</strong></label>`,
			`<select id="${selectId}" class="form-control mt-2">${options}</select>`,
		].join('\n');

		const ok = await dhConfirm(html, {
			title:   'Add Unique Key Row',
			html:    true,
			okLabel: 'Add Row',
		});
		if (!ok) return;

		const selectedClass = document.getElementById(selectId)?.value;
		if (!selectedClass) return;

		const hot         = dh.hot;
		const schemaIdCol = dh.slot_name_to_column['schema_id'];
		const classIdCol  = dh.slot_name_to_column['class_id'];
		const startRow    = hot.countRows();

		// Register the same ifabsent-defaults hook that addRows() normally registers.
		const applyIfAbsentDefaults = (index, amount) => {
			hot.removeHook('afterCreateRow', applyIfAbsentDefaults);
			if (!dh.slots?.length) return;
			const changes = [];
			for (let row = index; row < index + amount; row++) {
				for (let col = 0; col < dh.slots.length; col++) {
					const val = dh._evaluateIfAbsent(dh.slots[col]?.ifabsent);
					if (val !== null) changes.push([row, col, val]);
				}
			}
			if (changes.length) hot.setDataAtCell(changes, 'add_row');
		};
		hot.addHook('afterCreateRow', applyIfAbsentDefaults);

		hot.alter(row_where, startRow, numRows);
		hot.selectCell(startRow, 0);
		hot.scrollViewportTo({ row: startRow });

		// Pre-fill schema_id and class_id on all newly created rows.
		hot.batchRender(() => {
			for (let row = startRow; row < startRow + numRows; row++) {
				if (schemaIdCol !== undefined)
					hot.setDataAtCell(row, schemaIdCol, schemaId, 'add_row');
				if (classIdCol  !== undefined)
					hot.setDataAtCell(row, classIdCol,  selectedClass, 'add_row');
			}
		});

		if (dh._conciseViewActive) this.context.toolbar?._applyConciseView(dh);
	}

	/**
	 * Build (or rebuild) an index of schema-defined slot rows for the Slot tab.
	 * The index maps `${schema_id}\0${slot_name}` → physical row number for every
	 * row whose slot_type is 'slot'.  Used by the cells() callback so it can look
	 * up inherited values in O(1) instead of walking adjacent visual rows (which
	 * broke under sorting, drag-and-drop, or row deletion).
	 */
	buildSlotDefinitionIndex(dh) {
		const index = new Map();
		const sourceData = dh.hot.getSourceData();
		if (!sourceData) return;
		for (let physRow = 0; physRow < sourceData.length; physRow++) {
			const slot_type = dh.hot.getSourceDataAtCell(physRow, dh.slot_type_column);
			if (slot_type === 'slot') {
				const schema = dh.hot.getSourceDataAtCell(physRow, dh.schema_name_column);
				const name   = dh.hot.getSourceDataAtCell(physRow, dh.slot_name_column);
				if (schema != null && schema !== '' && name != null && name !== '') {
					index.set(`${schema}\0${name}`, physRow);
				}
			}
		}
		dh.slotDefinitionIndex = index;
	}

	/**
	 * Post-filter validation errors for the Slot tab.
	 * Removes errors on empty cells of slot_usage rows where the corresponding
	 * schema-defined slot row (same schema_id + slot_name) has a non-empty value
	 * for that column.  Those cells are intentionally blank -- their value is
	 * supplied by LinkML inheritance -- so flagging them as required-but-empty
	 * would be a false positive.  Cells in slot/attribute rows, and non-empty
	 * cells in slot_usage rows, are left untouched.
	 *
	 * @param {Object} dh  DataHarmonizer instance for the Slot tab.
	 * @param {Array}  data  Visual-row data array from hot.getData().
	 * @param {Object} errors  Raw error map {visualRow: {col: message}}.
	 * @returns {Object}  Filtered error map.
	 */
	filterInheritedSlotUsageErrors(dh, data, errors) {
		if (!dh.slotDefinitionIndex || dh.slotDefinitionIndex.size === 0) return errors;

		// Key/identity columns whose values in a slot_usage row are set by the system
		// (not editable data).  SchemaClassMenu and SchemaMenu are schema-scoped, so
		// their range validation produces false positives for slot_usage rows whose
		// schema/class belongs to a non-selected schema.  Suppress all errors on these
		// columns for every slot_usage row.
		const IDENTITY_COLS = new Set([
			dh.schema_name_column,
			dh.slot_class_id_column,
			dh.slot_type_column,
			dh.slot_name_column,
		]);

		const filtered = {};
		for (const [vRowStr, colErrors] of Object.entries(errors)) {
			const vRow = Number(vRowStr);
			const slotType = data[vRow]?.[dh.slot_type_column];

			if (slotType !== 'slot_usage') {
				filtered[vRowStr] = colErrors;
				continue;
			}

			// For slot_usage rows keep only errors on cells that are not inherited.
			const slotName  = data[vRow][dh.slot_name_column];
			const schemaName = data[vRow][dh.schema_name_column];
			const defPhysRow = dh.slotDefinitionIndex.get(`${schemaName}\0${slotName}`);

			const keptErrors = {};
			for (const [colStr, message] of Object.entries(colErrors)) {
				const col = Number(colStr);

				// Always suppress errors on identity/key columns: their values are
				// correct by construction and menu-scoping causes false positives.
				if (IDENTITY_COLS.has(col)) continue;

				const cellValue = data[vRow][col];
				const isEmpty = cellValue === null || cellValue === undefined || cellValue === '';

				if (isEmpty && defPhysRow !== undefined) {
					const defValue = dh.hot.getSourceDataAtCell(defPhysRow, col);
					const defHasValue = defValue !== null && defValue !== undefined && defValue !== '';
					if (defHasValue) continue; // inherited -- suppress error
				}
				keptErrors[colStr] = message;
			}

			if (Object.keys(keptErrors).length > 0) {
				filtered[vRowStr] = keptErrors;
			}
		}
		return filtered;
	}

	/**
	 * Add validation errors for `ifabsent` cells that reference an enum name
	 * (CamelCase function call like `SomeEnum(choice)`) that is not defined in
	 * the Enum tab for the same schema.
	 *
	 * @param {Object} dh     DataHarmonizer instance for the Slot tab.
	 * @param {Array}  data   Visual-row data array (hot.getData()).
	 * @param {Object} errors Existing error map {vRowStr: {colStr: message}}.
	 * @returns {Object} Augmented error map.
	 */
	validateIfAbsentEnumRefs(dh, data, errors) {
		const ifabsent_col = dh.slot_name_to_column['ifabsent'];
		if (ifabsent_col === undefined) return errors;
		const enum_dh = this.context.dhs['Enum'];
		if (!enum_dh) return errors;

		const ENUM_CALL_RE = /^([A-Z][A-Za-z0-9]*)\(.+\)$/;

		// Collect rows that have an enum-function ifabsent value.
		const enumCells = [];
		for (let vRow = 0; vRow < data.length; vRow++) {
			const row = data[vRow];
			if (!row) continue;
			const ifabsent = row[ifabsent_col];
			if (!ifabsent) continue;
			const m = String(ifabsent).trim().match(ENUM_CALL_RE);
			if (!m) continue;
			enumCells.push({ vRow, enumName: m[1], schemaId: row[dh.schema_name_column] || '' });
		}
		if (!enumCells.length) return errors;

		// Build a per-schema lookup of known enum names from the Enum tab.
		const name_col   = enum_dh.slot_name_to_column['name'];
		const schema_col = enum_dh.slot_name_to_column['schema_id'];
		const knownEnums = new Map(); // schemaId → Set<enumName>
		for (let row = 0; row < enum_dh.hot.countSourceRows(); row++) {
			const schemaId = enum_dh.hot.getSourceDataAtCell(row, schema_col) || '';
			const enumName = enum_dh.hot.getSourceDataAtCell(row, name_col);
			if (!enumName) continue;
			if (!knownEnums.has(schemaId)) knownEnums.set(schemaId, new Set());
			knownEnums.get(schemaId).add(enumName);
		}

		const result = Object.assign({}, errors);
		for (const { vRow, enumName, schemaId } of enumCells) {
			const known = knownEnums.get(schemaId) ?? new Set();
			if (!known.has(enumName)) {
				const vRowStr = String(vRow);
				if (!result[vRowStr]) result[vRowStr] = {};
				result[vRowStr][String(ifabsent_col)] =
					`Unknown enum: "${enumName}" is not defined in schema "${schemaId || '(unset)'}"`;
			}
		}
		return result;
	}

	/**
	 * Flag slot_usage cells whose non-empty value differs from the corresponding
	 * base-slot value.  An empty slot_usage cell is inheriting (correct); a
	 * non-empty slot_usage value that does not equal the base-slot value signals
	 * data inconsistency -- e.g. the base slot was edited but propagation was
	 * declined, or the cell was hand-edited directly.
	 *
	 * boolean `false` is treated as empty (same as null) because HOT may store
	 * unchecked checkboxes as either false or null depending on the code path.
	 *
	 * Skipped columns: primary key (name), foreign keys (schema_id, class_id),
	 * slot_type, rank, and slot_group (class-specific ordering).
	 *
	 * @param {Object} dh     DataHarmonizer instance for the Slot tab.
	 * @param {Array}  data   Visual-row data from hot.getData().
	 * @param {Object} errors Existing error map {vRowStr: {colStr: msg}}.
	 * @returns {Object} Augmented error map.
	 */
	validateSlotUsageMismatch(dh, data, errors) {
		if (!dh.slotDefinitionIndex || dh.slotDefinitionIndex.size === 0) return errors;

		const hot = dh.hot;
		// Treat false identically to null/empty: both mean "unchecked / not set"
		// for boolean columns, so false vs null must not trigger a mismatch.
		const _empty = (v) => v === null || v === undefined || v === '' || v === false;

		const SKIP_COLS = new Set([
			dh.schema_name_column,
			dh.slot_class_id_column,
			dh.slot_type_column,
			dh.slot_name_column,
			dh.slot_name_to_column?.['rank'],
			dh.slot_group_column,
		]);

		const result = { ...errors };

		for (let vRow = 0; vRow < data.length; vRow++) {
			const row = data[vRow];
			if (!row) continue;
			if (row[dh.slot_type_column] !== 'slot_usage') continue;

			const slotName   = row[dh.slot_name_column];
			const schemaId   = row[dh.schema_name_column];
			const defPhysRow = dh.slotDefinitionIndex.get(`${schemaId}\0${slotName}`);
			if (defPhysRow === undefined) continue; // no base slot -- skip

			const numCols = hot.countCols();
			for (let col = 0; col < numCols; col++) {
				if (SKIP_COLS.has(col)) continue;

				const usageVal = row[col];
				if (_empty(usageVal)) continue; // empty -- inheriting, not an error

				const baseVal = hot.getSourceDataAtCell(defPhysRow, col);

				// Normalise to string to handle mixed boolean/string storage across code paths.
				// Also collapse internal whitespace: doPreValidationRepairs() folds consecutive
				// whitespace to a single space in WhitespaceMinimizedString columns before
				// getInvalidCells is called, so the usage cell may have a single space where
				// the base-slot source data still has the original double space.  Normalising
				// both sides avoids false-positive mismatches on insignificant whitespace.
				const _normalizeWS = (s) => s.replace(/\s+/g, ' ').trim();
				const usageStr = _normalizeWS(String(usageVal));
				const baseStr  = _empty(baseVal) ? '' : _normalizeWS(String(baseVal));
				if (usageStr === baseStr) continue; // same value -- OK

				const vRowStr = String(vRow);
				const colStr  = String(col);
				if (!result[vRowStr]) result[vRowStr] = {};
				if (!result[vRowStr][colStr]) { // don't overwrite a more-specific existing error
					result[vRowStr][colStr] = "Value doesn't match schema field value";
				}
			}
		}

		return result;
	}

	/**
	 * Flag slot_usage rows whose slot name has no corresponding base slot in
	 * schema.slots (i.e. not found in slotDefinitionIndex for that schema).
	 * This catches orphaned or mistyped slot_usage names that would be silently
	 * skipped by validateSlotUsageMismatch.
	 *
	 * The error is placed on the slot name cell (slot_name_column).
	 *
	 * @param {Object} dh     DataHarmonizer instance for the Slot tab.
	 * @param {Array}  data   Visual-row data from hot.getData().
	 * @param {Object} errors Existing error map {vRowStr: {colStr: msg}}.
	 * @returns {Object} Augmented error map.
	 */
	validateOrphanSlotUsage(dh, data, errors) {
		if (!dh.slotDefinitionIndex) return errors;

		const result = { ...errors };

		for (let vRow = 0; vRow < data.length; vRow++) {
			const row = data[vRow];
			if (!row) continue;
			if (row[dh.slot_type_column] !== 'slot_usage') continue;

			const slotName = row[dh.slot_name_column];
			const schemaId = row[dh.schema_name_column];
			if (!slotName || !schemaId) continue;

			if (!dh.slotDefinitionIndex.has(`${schemaId}\0${slotName}`)) {
				const vRowStr = String(vRow);
				const colStr  = String(dh.slot_name_column);
				if (!result[vRowStr]) result[vRowStr] = {};
				if (!result[vRowStr][colStr]) {
					result[vRowStr][colStr] =
						`"${slotName}" is not defined in schema "${schemaId}" slots -- slot_usage requires a base schema slot with this name`;
				}
			}
		}

		return result;
	}

	initSlotTab (dh, hot_settings) {

		const slot_table_attribute_column = ['inlined','inlined_as_list'].map((x) => dh.slot_name_to_column[x]);

		// See lib/grid/README.md (Plugins: hiddenColumns)
		hot_settings.contextMenu.items['hidden_columns_hide'] = {};
		hot_settings.contextMenu.items['hidden_columns_show'] = {};

		// Field-tab row removal: always show a typed confirmation dialog.
		// Schema fields (slot_type='slot') require Expert User mode and cascade-
		// delete all slot_usage rows that reference them in the same schema.
		// Shared by the context menu right-click and the Cmd-X / Ctrl-X shortcut.
		const removeSelectedFieldsWithConfirmation = async () => {
			const hot      = dh.hot;
			const isExpert = !!dh.context.expert_user;

			// -- 1. Collect selected visual rows ----------------------------------
			const selectedRanges = hot.getSelected() || [];
			const visualRowSet   = new Set();
			for (const [r1, , r2] of selectedRanges) {
				for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) visualRowSet.add(r);
			}
			const visualRows = [...visualRowSet].sort((a, b) => a - b);
			if (!visualRows.length) return;

			// -- 2. Build per-row field info ---------------------------------------
			const TYPE_LABEL = {
				slot:       dh.context.applyDhTerms('{{schema slot}}'),
				slot_usage: dh.context.applyDhTerms('{{class slot}}'),
				attribute:  dh.context.applyDhTerms('{{class attribute}}'),
			};
			const fields = visualRows.map(vRow => {
				const physRow  = hot.toPhysicalRow(vRow);
				const slotType = hot.getSourceDataAtCell(physRow, dh.slot_type_column)      || 'slot';
				const name     = hot.getSourceDataAtCell(physRow, dh.slot_name_column)      || '';
				const title    = hot.getSourceDataAtCell(physRow, dh.slot_title_column)     || '';
				const schemaId = hot.getSourceDataAtCell(physRow, dh.schema_name_column)    || '';
				const classId  = hot.getSourceDataAtCell(physRow, dh.slot_class_id_column)  || '';
				return { vRow, physRow, slotType, name, title, schemaId, classId };
			});

			// -- 3. For each schema field, find slot_usage rows that reference it --
			// These rows will be cascade-deleted when the base slot is removed.
			const schemaFieldReuses    = new Map(); // name → [classId, ...]
			const schemaFieldCascadePs = new Map(); // name → [physRow, ...]
			for (const f of fields) {
				if (f.slotType !== 'slot') continue;
				const reusedIn    = [];
				const cascadePhys = [];
				for (let p = 0; p < hot.countSourceRows(); p++) {
					if (hot.getSourceDataAtCell(p, dh.slot_type_column)   !== 'slot_usage') continue;
					if (hot.getSourceDataAtCell(p, dh.slot_name_column)   !== f.name)       continue;
					if (hot.getSourceDataAtCell(p, dh.schema_name_column) !== f.schemaId)   continue;
					reusedIn.push(hot.getSourceDataAtCell(p, dh.slot_class_id_column) || '(unnamed)');
					cascadePhys.push(p);
				}
				schemaFieldReuses.set(f.name,    reusedIn);
				schemaFieldCascadePs.set(f.name, cascadePhys);
			}

			const hasSchemaFields = fields.some(f => f.slotType === 'slot');
			const okDisabled      = hasSchemaFields && !isExpert;

			// -- 4. Build dialog HTML ----------------------------------------------
			let tableRows = '';
			for (const f of fields) {
				const label     = f.title || f.name || '(unnamed)';
				const typeLabel = TYPE_LABEL[f.slotType] || f.slotType;
				const isSchema  = f.slotType === 'slot';
				const reusedIn  = isSchema ? (schemaFieldReuses.get(f.name) || []) : [];
				const reusedCell = isSchema
					? (reusedIn.length ? `<em>${reusedIn.join(', ')}</em>` : '<em>none</em>')
					: (f.classId ? `<em>${f.classId}</em>` : '');
				tableRows += `<tr>
					<td>${label}</td>
					<td>${isSchema ? `<strong>${typeLabel}</strong>` : typeLabel}</td>
					<td>${reusedCell}</td>
				</tr>`;
			}

			const tableHtml = `
				<table class="table table-sm table-bordered mb-2" style="font-size:0.9em">
					<thead class="thead-light">
						<tr><th>${dh.context.applyDhTerms('{{Slot}}')}</th><th>Type</th><th>Used in table</th></tr>
					</thead>
					<tbody>${tableRows}</tbody>
				</table>`;

			let warningHtml = '';
			for (const f of fields) {
				if (f.slotType !== 'slot') continue;
				const reusedIn = schemaFieldReuses.get(f.name) || [];
				const label    = f.title || f.name;
				if (reusedIn.length) {
					warningHtml +=
						`<p class="text-danger mb-1"><strong>Warning:</strong> Deleting ${dh.context.applyDhTerms('{{schema slot}}')} ` +
						`<strong>${label}</strong> will also delete its reuse ${reusedIn.length === 1 ? 'entry' : 'entries'} in: ` +
						`<strong>${reusedIn.join(', ')}</strong>.</p>`;
				} else {
					warningHtml +=
						`<p class="mb-1">${dh.context.applyDhTerms('{{Schema slot}}')} <strong>${label}</strong> ` +
						`is not reused by any table &mdash; only the library entry will be deleted.</p>`;
				}
			}

			const expertNote = (hasSchemaFields && !isExpert)
				? `<p class="text-warning mt-2"><strong>Expert User mode is required</strong> ` +
					`to delete ${dh.context.applyDhTerms('{{Schema slot}}s')}. Enable it via the Settings menu &rarr; ` +
					`&ldquo;Toggle expert user mode&rdquo;.</p>`
				: '';

			const bodyHtml =
				`<p class="mb-2">The following ${dh.context.applyDhTerms('{{slot}}')}${fields.length > 1 ? 's' : ''} will be removed:</p>` +
				tableHtml + warningHtml + expertNote;

			// -- 5. Show confirmation dialog ---------------------------------------
			const choice = await dhChoose(
				bodyHtml,
				['Delete'],
				{
					title:           dh.context.applyDhTerms('Remove {{slot}}(s)'),
					html:            true,
					cancelLabel:     'Cancel',
					disabledIndices: okDisabled ? [0] : [],
				}
			);
			if (choice !== 0) return;

			// -- 6. Delete selected rows + cascade slot_usage rows for schema fields -
			// Capture the visual row just above the selection before deletion so we can
			// re-select it afterwards as a perceptual cue of where the deletion occurred.
			const anchorVisualRow = Math.max(0, visualRows[0] - 1);

			const physRowsToDelete = new Set(fields.map(f => f.physRow));
			for (const f of fields) {
				if (f.slotType !== 'slot') continue;
				for (const p of (schemaFieldCascadePs.get(f.name) || [])) {
					physRowsToDelete.add(p);
				}
			}
			const newData = hot.getSourceData().filter((_, idx) => !physRowsToDelete.has(idx));
			hot.loadData(newData);
			hot.deselectCell();
			dh.context.schemaEditor.refreshMenusForTab(dh.template_name);
			dh.context.crudCalculateDependentKeys(dh.template_name);
			setTimeout(() => {
				dh.context.refreshTabDisplay();
				const rowCount = hot.countRows();
				if (rowCount > 0) {
					const targetRow = Math.min(anchorVisualRow, rowCount - 1);
					hot.selectCell(targetRow, 0, targetRow, hot.countCols() - 1, false);
				}
			}, 0);
		};

		// Store the Slot-tab remover so hotSettingsMenuHooks can use it for Delete/Backspace.
		dh._slotFieldRemover = removeSelectedFieldsWithConfirmation;

		// Cmd-X / Ctrl-X: show the same delete-with-confirmation dialog instead of
		// the native clipboard cut.
		//
		// Two-layer approach:
		//   1. beforeKeyDown -- calls event.preventDefault() on the DOM keydown event,
		//      which tells the browser not to initiate a clipboard cut and therefore
		//      suppresses the subsequent 'cut' clipboard event that HOT's CopyPaste
		//      plugin listens to.  The confirmation dialog is launched here.
		//   2. beforeCut -- safety-net for any cut that still reaches the CopyPaste
		//      plugin (e.g. browser Edit → Cut menu), so we can cancel it.  The
		//      _cmdXInProgress flag prevents a double-dialog if the 'cut' event fires
		//      despite step 1 (which can happen on some browser versions).
		let _cmdXInProgress = false;
		dh.hot.addHook('beforeKeyDown', (e) => {
			if ((e.key !== 'x' && e.key !== 'X') || (!e.metaKey && !e.ctrlKey)) return;
			if (dh.hot.getActiveEditor()?.isOpened()) return; // typing -- let through
			e.preventDefault();                       // suppress the native cut / 'cut' event
			e.isImmediatePropagationEnabled = false;  // stop HOT's internal propagation
			e.cancelBubble = true;
			_cmdXInProgress = true;
			removeSelectedFieldsWithConfirmation().finally(() => { _cmdXInProgress = false; });
			return false;
		});
		dh.hot.addHook('beforeCut', () => {
			if (dh.hot.getActiveEditor()?.isOpened()) return; // typing -- let through
			if (!_cmdXInProgress) removeSelectedFieldsWithConfirmation();
			return false; // cancel the cut regardless (no clipboard write, no cell clearing)
		});

		// -- Cross-schema paste guard --------------------------------------------
		// HOT's copyPasteEnabled:true (set on the hiddenColumns plugin) includes
		// schema_id (physical col 0) in the clipboard even when it is visually
		// hidden by concise view.  If the user copies rows from one schema's Field
		// tab and pastes them into a different schema's Field tab, cancel the paste
		// and direct them to use the right-click "Copy to schema…" dialog instead.
		dh.hot.addHook('beforePaste', (data) => {
			// HOT registers paste listeners at the document level, so every HOT instance
			// on the page receives every paste event.  Only act when this tab is visible.
			if (!dh.hot.rootElement?.closest('.tab-pane.show')) return;
			if (dh.hot.getActiveEditor()?.isOpened()) return; // cell editor open -- allow
			// data[row][col] follows physical column order; schema_id is always col 0.
			const pastedSchema = data[0]?.[dh.schema_name_column];
			if (!pastedSchema) return; // clipboard did not come from DH -- allow paste
			const userSchema = this.getSchemaEditorSelectedSchema();
			if (!userSchema || pastedSchema === userSchema) return; // same schema -- allow
			dhAlert(
				`The copied fields belong to schema "<b>${pastedSchema}</b>", ` +
				`not the current schema "<b>${userSchema}</b>".<br><br>` +
				`To copy fields between schemas, right-click a row and choose ` +
				`<b>Copy to schema\u2026</b>`,
				{ title: 'Cross-schema paste not allowed', html: true }
			);
			return false; // cancel the paste
		});

		hot_settings.contextMenu.items['remove_row'] = {
			name() { return i18next.t('context-menu-remove-rows'); },
			async callback() { await removeSelectedFieldsWithConfirmation(); },
		};
		// Could be turning off/on based on expert user
		hot_settings.hiddenColumns = {
			// set columns that are hidden by default
			columns: slot_table_attribute_column,
			indicators: false
		}

		// Column 0 (Slot ID / name) is frozen by the fixedColumnsLeft:1 default in DataHarmonizer.js.

		// Override getInvalidCells so that empty inherited cells in slot_usage rows
		// are not reported as validation errors.  The standard validator sees them
		// as required-but-empty, but they are intentionally blank (values are
		// supplied by downstream LinkML inheritance from the parent slot definition).
		const originalGetInvalidCells = dh.getInvalidCells.bind(dh);
		dh.getInvalidCells = (data) => {
			const errors = originalGetInvalidCells(data);
			const filtered = this.filterInheritedSlotUsageErrors(dh, data, errors);
			const withAbsent = this.validateIfAbsentEnumRefs(dh, data, filtered);
			const withMismatch = this.validateSlotUsageMismatch(dh, data, withAbsent);
			return this.validateOrphanSlotUsage(dh, data, withMismatch);
		};

		// Cross-DH accessors -- base slot definitions live in Slot DH; slot_usage/attribute
		// rows live in ClassSlot DH.  When initSlotTab is called on the partner DH these
		// helpers let the beforeChange expert guard and the afterChange cascade reach across.
		// Both fall back to `dh` itself when the partner is not yet registered.
		const _slotDefDH   = () => dh.context?.dhs?.['Slot']      ?? dh;
		const _slotUsageDH = () => dh.context?.dhs?.['ClassSlot'] ?? dh;

		// Cross-DH column mapper.  ClassSlot DH has an extra 'class_id' column that
		// Slot DH does not, so physical column indices differ between the two DHs.
		// Map a physical column index from fromDH to the equivalent index in toDH by
		// looking up the slot name, then resolving it in the target DH.
		const _mapCol = (fromDH, colIdx, toDH) => {
			if (fromDH === toDH) return colIdx;
			const name = Object.keys(fromDH.slot_name_to_column)
				.find(k => fromDH.slot_name_to_column[k] === colIdx);
			return name !== undefined ? (toDH.slot_name_to_column[name] ?? colIdx) : colIdx;
		};

		// Maintain the slot-definition index so cells() can do O(1) lookups.
		// indexDirty starts true so the very first render always attempts a build.
		// beforeRender fires just before HOT calls cells() for each visible cell.
		// We stay dirty until a render sees actual source rows, because in HOT 15
		// afterLoadData fires AFTER the render cycle that follows updateSettings({data}),
		// so we cannot rely on afterLoadData to mark dirty before the first real render.
		let indexDirty = true;
		const markDirty = () => { indexDirty = true; };
		dh.hot.addHook('afterChange', (changes) => { if (changes) markDirty(); });
		dh.hot.addHook('afterRemoveRow', markDirty);
		dh.hot.addHook('afterRowMove', markDirty);
		dh.hot.addHook('beforeRender', () => {
			if (indexDirty) {
				this.buildSlotDefinitionIndex(dh);
				// Only mark clean once real data is present.  If HOT hasn't loaded its
				// rows yet the rebuilt index will be empty and we retry next render.
				const sourceData = dh.hot.getSourceData();
				if (sourceData && sourceData.length > 0) {
					indexDirty = false;
				}
			}
		});

		// function(row, col, prop) has prop == column name if implemented; otherwise = col #
		// Don't call .getCellMeta() in here: it calls cells() again (stack overflow).
		// ISSUE: We have to disable sorting for 'Slot' table because
		// separate reporting controls are at work.

		// Table ID and Type are managed exclusively via the modal.
	// Section uses the inline autocomplete editor (not read-only here).
	// Only Field ID (slot_name_column) uses slot_editable_keys to stay editable
	// for slot_usage rows (see cells() logic below).
	const slot_editable_keys = [dh.slot_name_column];

		// ISSUE: user clicking on "toggle expert user mode" doesn't visually
		// take effect until after dh.render(), so cellProp.readOnly doesn't
		// work right away.
		// NOTE: In HOT 15+, cells() receives PHYSICAL row and column indices
		// (see dynamicCellMeta.js: cellMeta.cells(physicalRow, physicalColumn, prop)).
		// All lookups below use getSourceDataAtCell with the physical row directly.
		hot_settings.cells = function(row, col) {
			let cellProp = {};
			let read_only = false;

			// row is already a physical row index in HOT 15+.
			const slot_type = dh.hot.getSourceDataAtCell(row, dh.slot_type_column);
			cellProp.className = 'tabFieldTd ' + slot_type;

			if (col in [dh.schema_name_column]) { // 0th column usually.
				read_only = true;
			}

			if (col === dh.slot_rank_column) { // Ordering -- managed by drag-and-drop.
				read_only = true;
			}

			//if (slot_type === 'slot' && !dh.context.expert_user) {
			//	read_only = true;
			//}

			if (slot_type === 'slot_usage') {
				if (slot_editable_keys.includes(col)) {
					read_only = false;
				}
				// Apply 'inherited' CSS to cells whose value comes from the schema-level
				// slot definition.  Cells remain editable; the class is a visual cue only.
				// Cross-DH: ClassSlot DH holds slot_usage rows but its slotDefinitionIndex
				// is empty; look up via _slotDefDH() with column mapping via _mapCol.
				else {
					const slotDefDH = _slotDefDH();
					const slotIndex = slotDefDH.slotDefinitionIndex;
					if (slotIndex) {
						const this_slot_name = dh.hot.getSourceDataAtCell(row, dh.slot_name_column);
						const this_schema    = dh.hot.getSourceDataAtCell(row, dh.schema_name_column);
						const defPhysRow = slotIndex.get(`${this_schema}\0${this_slot_name}`);
						if (defPhysRow !== undefined) {
							const mappedCol  = _mapCol(dh, col, slotDefDH);
							const def_value  = slotDefDH.hot.getSourceDataAtCell(defPhysRow, mappedCol);
							if (def_value !== null && def_value !== undefined && def_value !== '') {
								const cell_value = dh.hot.getSourceDataAtCell(row, col);
								if (cell_value === def_value) {
									cellProp.className += ' inherited';
								}
							}
						}
					}
				}
			}

		// Table ID and Type are managed exclusively through the modal.
		if (col === dh.slot_class_id_column || col === dh.slot_type_column) {
			read_only = true;
		}
		// Section (slot_group) uses the inline autocomplete in both the primary
		// Slot DH and the ClassSlot DH -- never force read-only here.

			/* The grid assigns .htDimmed to any cell with .readOnly = true
			 * see lib/grid/README.md (Cell meta and read-only cells)
			 */
			cellProp.readOnly = read_only;

			if (col === dh.slot_name_column) cellProp.className += ' field-id-bold';

			// Second-click expand: read-only cell shows full multi-line content.
			if (_expandedCell?.row === row && _expandedCell?.col === col) {
				cellProp.className += ' tabFieldTd-expanded';
			}

			return cellProp;
		}
		
	// Keep HOT's empty minRows placeholder rows at the bottom of the sorted
	// display. The DataHarmonizer default is sortEmptyCells: true, which causes
	// empty rows to sort to the top when the primary sort key (schema_id) is
	// ascending -- they appear above real data rows. Setting false pushes them
	// to the end regardless of sort direction, which is the expected UX.
	hot_settings.multiColumnSorting.sortEmptyCells = false;

	// Custom per-column sort comparator: order class_id by the Class tab's
	// current visual row order instead of alphabetically, so the Field tab
	// groups match the order the user sees on the Table tab.  All other
	// columns fall back to a standard string/number comparator with empty
	// values pushed to the end (matching sortEmptyCells: false behaviour).
	hot_settings.multiColumnSorting.compareFunctionFactory = (sortOrder, columnMeta) => {
		if (columnMeta.col === dh.slot_class_id_column) {
			// Build class-name → Table-tab visual-position map at sort time so it
			// always reflects the current Class tab state (including FK filtering).
			const classDh = this.context.dhs['Class'];
			const classOrder = new Map();
			if (classDh) {
				const nameCol = classDh.slot_name_to_column['name'];
				for (let vr = 0; vr < classDh.hot.countRows(); vr++) {
					const pr = classDh.hot.toPhysicalRow(vr);
					if (pr == null) continue;
					const name = classDh.hot.getSourceDataAtCell(pr, nameCol) ?? '';
					if (name && !classOrder.has(name)) classOrder.set(name, classOrder.size);
				}
			}
			return (valueA, valueB) => {
				const posA = classOrder.has(valueA) ? classOrder.get(valueA) : Infinity;
				const posB = classOrder.has(valueB) ? classOrder.get(valueB) : Infinity;
				if (posA === Infinity && posB === Infinity) return 0;
				if (posA === Infinity) return 1;
				if (posB === Infinity) return -1;
				const diff = posA - posB;
				return sortOrder === 'asc' ? diff : -diff;
			};
		}
		// Fallback for all other columns: numeric when both values are numbers,
		// otherwise locale-aware string comparison; empties always sort to the end.
		const _empty = v => v === null || v === undefined || v === '';
		return (valueA, valueB) => {
			const emptyA = _empty(valueA);
			const emptyB = _empty(valueB);
			if (emptyA && emptyB) return 0;
			if (emptyA) return 1;
			if (emptyB) return -1;
			const numA = Number(valueA);
			const numB = Number(valueB);
			const cmp = (!isNaN(numA) && !isNaN(numB))
				? numA - numB
				: String(valueA).localeCompare(String(valueB));
			return sortOrder === 'asc' ? cmp : -cmp;
		};
	};

		// Sort option 1 (default): schema → table → rank → title (tiebreaker)
		// slot_group ordering is managed separately via SlotGroup tab drag-and-drop.
		dh.slotSortByTableRank = [
			{column: dh.schema_name_column,   sortOrder: 'asc'}, // schema_id
			{column: dh.slot_class_id_column, sortOrder: 'asc'}, // class_id (table)
			{column: dh.slot_rank_column,     sortOrder: 'asc'}, // rank
			{column: dh.slot_group_column,    sortOrder: 'asc'}, // slot_group (section)
			{column: dh.slot_title_column,    sortOrder: 'asc'}, // title (tiebreaker)
		];
		// Sort option 2: field label → schema → table
		dh.slotSortByLabel = [
			{column: dh.slot_title_column,    sortOrder: 'asc'}, // title (field label)
			{column: dh.schema_name_column,   sortOrder: 'asc'}, // schema_id
			{column: dh.slot_class_id_column, sortOrder: 'asc'}, // class_id (table)
		];
		dh.defaultMultiColumnSortConfig = dh.slotSortByTableRank;

		// Re-apply the slot sort after any undo operation.
		// HOT's loadData (used for bulk deletion) clears the sort plugin state, so
		// a subsequent Cmd-Z would render the data in physical-row order (schema
		// fields first) instead of the user's chosen sort order.
		dh.hot.addHook('afterUndo', () => {
			const sortPlugin = dh.hot.getPlugin('multiColumnSorting');
			if (!sortPlugin) return;
			const orderBy = $('input[name="slot-order-type"]:checked').val() ?? 'rank';
			const sortCfg  = orderBy === 'label' ? dh.slotSortByLabel : dh.slotSortByTableRank;
			sortPlugin.sort(sortCfg);
		});

		// Enable drag-and-drop row reordering for the Slot tab.
		hot_settings.manualRowMove = true;

		// -- Field Key Modal: intercept Add Row and key-field cell edits ---------
		// Replaces Guards 1/2/3.  The modal collects all key fields upfront and
		// derives slot_type from context.

		// A. Override addRows for the Slot tab so both the footer "Add" button and
		//    right-click insert open the modal instead of the FK-parent guard popup.
		//    For right-click inserts (startRowIndex is a number), the modal is
		//    pre-filled from the neighbouring context row: the row above the
		//    insertion point, or row 0 when inserting at the very top.
		dh.addRows = (row_where, numRows, startRowIndex) => {
			let preFillRow = null;
			if (typeof startRowIndex === 'number') {
				const totalRows = dh.hot.countRows();
				if (startRowIndex === 0) {
					// Inserting above the first row -- use current row 0 as context
					// (it will sit below the new row after insertion).
					preFillRow = totalRows > 0 ? 0 : null;
				} else {
					// Use the row immediately above the insertion point.
					preFillRow = Math.min(startRowIndex - 1, totalRows - 1);
				}
			}
			// Store insertion context so the save handler can honour the specific
			// rank position when the saved section matches the context row's section.
			dh._insertCtx = typeof startRowIndex === 'number'
				? { preFillRow, isAboveFirst: startRowIndex === 0 }
				: null;
			this.showFieldKeyModal(dh, null, preFillRow);
		};

		// Remove dropdown picklists for columns managed by the Field Key Modal.
		// Modify hot_settings.columns directly -- updateColumnSettings() cannot be
		// used here because this runs during createHot() before HOT plugins are
		// fully initialized (hiddenRows plugin index mapper is not yet ready).
		// Also clear slot.sources so refreshMenus does not repopulate the dropdown.
		const MODAL_COLS = [
			dh.schema_name_column,    // schema_id
			dh.slot_name_column,      // name  -- modal handles all edits; no inline picklist needed
			dh.slot_class_id_column,  // class_id
			dh.slot_type_column,      // slot_type
			dh.slot_group_column,     // slot_group
		];
		for (const colIdx of MODAL_COLS) {
			if (colIdx === undefined) continue;
			if (dh.slots[colIdx]) delete dh.slots[colIdx].sources;
			if (hot_settings.columns[colIdx]) {
				hot_settings.columns[colIdx].type = 'text';
				hot_settings.columns[colIdx].source = null;
			}
		}

		// Fix the Ordering (rank) column to a narrow width -- it's read-only and
	// managed by drag-and-drop, so it only needs to show a small integer.
	if (dh.slot_rank_column !== undefined && hot_settings.columns[dh.slot_rank_column]) {
		hot_settings.columns[dh.slot_rank_column].width = 60;
	}

	// Render the slot_type column via the DH terms dictionary so the labels
		// update when the user switches between default and LinkML terminology.
		// The mapping mirrors the #fkm-field-type dropdown in showFieldKeyModal.
		const slotTypeCol = dh.slot_type_column;
		if (slotTypeCol !== undefined && hot_settings.columns[slotTypeCol]) {
			const slotTypeTerms = {
				slot:       '{{schema slot}}',
				slot_usage: '{{class slot}}',
				attribute:  '{{class attribute}}',
			};
			const context = this.context;
			hot_settings.columns[slotTypeCol].renderer = function (hot, TD, row, col, prop, value, cellProperties) {
				const term  = slotTypeTerms[value];
				const label = term ? context.applyDhTerms(term) : (value ?? '');
				HotShim.renderers.TextRenderer(hot, TD, row, col, prop, label, cellProperties);
			};
		}

	// Section (slot_group) column: inline autocomplete editor.
	// strict:false lets the user type a new section name not in the list.
	// Source branches on which DH is being initialised:
	//   • Primary Slot DH -- collect slot_group values from schema.slots rows
	//     (slot_type === 'slot') in the same schema.
	//   • ClassSlot DH -- collect from the same class's slot_usage + attribute rows.
	const slotGroupCol = dh.slot_group_column;
	if (slotGroupCol !== undefined && hot_settings.columns[slotGroupCol]) {
		hot_settings.columns[slotGroupCol].type   = 'autocomplete';
		hot_settings.columns[slotGroupCol].strict  = false;
		hot_settings.columns[slotGroupCol].filter  = true;
		hot_settings.columns[slotGroupCol].source  = (_query, process) => {
			const sel = dh.hot.getSelectedLast();
			if (!sel) { process([]); return; }
			const physRow  = dh.hot.toPhysicalRow(sel[0]);
			if (physRow == null) { process([]); return; }
			const schemaId = dh.hot.getSourceDataAtCell(physRow, dh.schema_name_column) || '';
			const sections = new Set();
			if (dh.template_name === 'ClassSlot') {
				// ClassSlot DH: sections used by this class's fields.
				const classId = dh.hot.getSourceDataAtCell(physRow, dh.slot_class_id_column) || '';
				for (let r = 0; r < dh.hot.countSourceRows(); r++) {
					const type = dh.hot.getSourceDataAtCell(r, dh.slot_type_column);
					if (type !== 'slot_usage' && type !== 'attribute') continue;
					if (dh.hot.getSourceDataAtCell(r, dh.schema_name_column)   !== schemaId) continue;
					if (dh.hot.getSourceDataAtCell(r, dh.slot_class_id_column) !== classId) continue;
					const sg = dh.hot.getSourceDataAtCell(r, dh.slot_group_column);
					if (sg) sections.add(sg);
				}
			} else {
				// Primary Slot DH: sections used by schema.slots in the same schema.
				for (let r = 0; r < dh.hot.countSourceRows(); r++) {
					if (dh.hot.getSourceDataAtCell(r, dh.slot_type_column)   !== 'slot') continue;
					if (dh.hot.getSourceDataAtCell(r, dh.schema_name_column) !== schemaId) continue;
					const sg = dh.hot.getSourceDataAtCell(r, dh.slot_group_column);
					if (sg) sections.add(sg);
				}
			}
			process([...sections].sort());
		};
	}

	// KEY_COLUMNS: columns managed via the modal (two-click pattern -- first click
	// selects, second click on the same cell opens the appropriate dialog).
	// Section (slot_group) is excluded: it uses the inline autocomplete editor.
	const KEY_COLUMNS = new Set([
			dh.slot_class_id_column, // Table ID → full Edit Field modal
			dh.slot_type_column,     // Type     → lightweight Change Type dialog
			dh.slot_name_column,     // Field ID → full Edit Field modal
		]);

		// Captures the HOT selection immediately before a mousedown changes it,
		// so afterOnCellMouseDown can tell whether the clicked cell was already selected.
		let _preClickSelection = null;
		let _expandedCell = null; // tracks a read-only cell the user has second-clicked to expand

		dh.hot.addHook('beforeOnCellMouseDown', (_event, coords) => {
			if (coords.row < 0) return;
			_preClickSelection = dh.hot.getSelectedLast() ?? null;
		});

		// B. afterOnCellMouseDown -- two-click-to-edit pattern for key/managed columns.
		//    First click: select the cell normally (no modal).
		//    Click on an already-selected key cell: open the Edit Field modal.
		dh.hot.addHook('afterOnCellMouseDown', (event, coords) => {
			if (coords.row < 0) return; // header -- ignore
			if (event.button === 2) return; // right-click -- let context menu open, not modal
			if (event.shiftKey || event.ctrlKey || event.metaKey) return; // range-select

			if (!KEY_COLUMNS.has(coords.col)) return;

			// The cell was already selected if the pre-click selection was exactly
			// this single cell (no multi-cell range).
			const sel = _preClickSelection;
			const wasAlreadySelected =
				sel &&
				sel[0] === coords.row && sel[1] === coords.col &&
				sel[2] === coords.row && sel[3] === coords.col;

			// Abort any editor HOT may have opened for this click.
			if (dh.hot.getActiveEditor()?.isOpened()) {
				dh.hot.getActiveEditor().finishEditing(true); // cancel, no beforeChange
			}

			if (!wasAlreadySelected) {
				return; // first click: select the cell only, do not open the modal
			}

			// Cell was already selected -- open the appropriate modal.
			// Type column uses the lightweight Change Type dialog; all other
			// key columns (Table, Section, Field ID) use the full Edit Field modal.
			if (coords.col === dh.slot_type_column) {
				setTimeout(() => this.showChangeTypeModal(dh, coords.row), 0);
			} else {
				setTimeout(() => this.showFieldKeyModal(dh, coords.row), 0);
			}
		});

		// D. Two-click expand for read-only non-modal cells.
		//    First click selects without expanding; second click on the same
		//    already-selected cell removes clipping so full multi-line text shows.
		dh.hot.addHook('afterOnCellMouseDown', (event, coords) => {
			if (coords.row < 0) return;  // column header click
			if (coords.col < 0) return;  // row header (row number) click
			if (event.button === 2) return;
			if (event.shiftKey || event.ctrlKey || event.metaKey) return;
			// Modal columns are handled by hook C above; don't also expand them.
			if (KEY_COLUMNS.has(coords.col)) {
				if (_expandedCell) { _expandedCell = null; dh.hot.render(); }
				return;
			}
			const physRow = dh.hot.toPhysicalRow(coords.row);
			if (physRow == null || physRow < 0) return;
			if (!dh.hot.getCellMeta(physRow, coords.col).readOnly) {
				// Editable cell: clear any prior expansion.
				if (_expandedCell) { _expandedCell = null; dh.hot.render(); }
				return;
			}
			const sel = _preClickSelection;
			const wasAlreadySelected = sel &&
				sel[0] === coords.row && sel[1] === coords.col &&
				sel[2] === coords.row && sel[3] === coords.col;
			if (!wasAlreadySelected) {
				// First click on a new cell: clear any prior expansion.
				if (_expandedCell) { _expandedCell = null; dh.hot.render(); }
				return;
			}
			// Second click on the same read-only cell: toggle expansion.
			if (_expandedCell?.row === physRow && _expandedCell?.col === coords.col) {
				_expandedCell = null;
			} else {
				_expandedCell = { row: physRow, col: coords.col };
			}
			dh.hot.render();
		});

		// Collapse expansion when keyboard navigation moves selection away.
		dh.hot.addHook('afterSelectionEnd', (r1, c1, r2, c2) => {
			if (!_expandedCell) return;
			const physRow = dh.hot.toPhysicalRow(r1);
			if (physRow !== _expandedCell.row || c1 !== _expandedCell.col ||
					r1 !== r2 || c1 !== c2) {
				_expandedCell = null;
				dh.hot.render();
			}
		});

		// Collapse expansion when the cell is fully deselected.
		dh.hot.addHook('afterDeselect', () => {
			if (_expandedCell) { _expandedCell = null; dh.hot.render(); }
		});

		// C. beforeChange safety net -- catches keyboard-driven edits to key cells
		//    (arrow-key navigation then Enter/F2 to open editor and commit), and
		//    prevents non-expert users from editing base schema slot rows.
		dh.hot.addHook('beforeChange', (changes, source) => {
			if (!changes) return;
			if (['loadData', 'updateData', 'batch_updates', 'cascade_confirm',
					 'upload', 'field_key_modal', 'drag_section_update'].includes(source)) return;

			// Redirect key-column edits to the Field Key Modal.
			// Ignore no-op commits (oldVal === newVal) that HOT generates when an inline
			// editor closes without any actual change (e.g. clicking outside while FKM is
			// open) -- those must not re-open FKM and clear any error it is showing.
			const keyEdit = changes.find(([, col, oldVal, newVal]) => KEY_COLUMNS.has(col) && !_sameCellValue(oldVal, newVal));
			if (keyEdit) {
				const visualRow = keyEdit[0];
				if (keyEdit[1] === dh.slot_type_column) {
					setTimeout(() => this.showChangeTypeModal(dh, visualRow), 0);
				} else {
					setTimeout(() => this.showFieldKeyModal(dh, visualRow), 0);
				}
				return false; // cancel inline edit
			}

			// Block non-expert users from editing:
			//   (a) base schema slot (slot_type='slot') rows -- they define the field library
			//       and any change propagates to all tables that inherit the field.
			//   (b) slot_usage rows whose edited cell currently inherits a value from the
			//       base schema slot -- Expert User mode is required to modify the
			//       inheritance chain (update schema field, override for table, or convert).
			if (!dh.context.expert_user) {
				const _emptyVal = (v) => v === null || v === undefined || v === '' || v === false;
				for (const [visualRow, col, oldVal, newVal] of changes) {
					if (_sameCellValue(oldVal, newVal)) continue; // no actual change -- nothing to block
					const physRow = dh.hot.toPhysicalRow(visualRow);
					if (physRow == null) continue;
					const slotType = dh.hot.getSourceDataAtCell(physRow, dh.slot_type_column);
					const slotName = dh.hot.getSourceDataAtCell(physRow, dh.slot_name_column) || '(unknown)';

					if (slotType === 'slot') {
						const msg = dh.context.applyDhTerms(
							`<strong>${slotName}</strong> is a {{schema slot}}. ` +
							`To edit it, you must enable <strong>Expert User</strong> mode.`
						);
						setTimeout(() => dhAlert(msg, { title: 'Expert User mode required', html: true }), 0);
						return false;
					}

					if (slotType === 'slot_usage') {
						// Cross-DH: base slot definitions live in Slot DH; ClassSlot DH holds
						// slot_usage rows but its own slotDefinitionIndex is empty.
						const indexDH    = _slotDefDH();
						const slotIndex  = indexDH.slotDefinitionIndex;
						if (slotIndex) {
							const schemaId   = dh.hot.getSourceDataAtCell(physRow, dh.schema_name_column);
							const defPhysRow = slotIndex.get(`${schemaId}\0${slotName}`);
							if (defPhysRow !== undefined) {
								const baseVal = indexDH.hot.getSourceDataAtCell(defPhysRow, _mapCol(dh, col, indexDH));
								if (!_emptyVal(baseVal) && oldVal === baseVal) {
									// The cell is currently inheriting from a base schema slot.
									const colName = Object.keys(dh.slot_name_to_column).find(k => dh.slot_name_to_column[k] === col) ?? String(col);
									const msg = dh.context.applyDhTerms(
										`The <strong>${slotName}</strong> {{slot}} property <strong>${colName}</strong> is linked to a {{schema slot}} by the same name which supplies a value to this {{slot}}. ` +
										`To edit linked {{slots}}, you must enable <strong>Expert User</strong> mode.`
									);
									setTimeout(() => dhAlert(msg, { title: 'Expert User mode required', html: true }), 0);
									return false;
								}
							}
						}
					}
				}
			}
		});

		// D. afterChange -- inherited-cell edit dialog.
		//    When the user edits a non-key cell in a slot_usage row whose current
		//    value was inherited from the base schema slot, ask how to apply the
		//    change:
		//      0 "Update schema field"    -- write newVal to the base slot so all
		//        tables that reuse this slot inherit the change automatically.
		//      1 "Override for this table" -- keep newVal in the slot_usage
		//        row only (current default behaviour, no extra action needed).
		//      2 "Convert to attribute" (expert) -- convert this row from slot_usage
		//        to type=attribute; all attributes of this field are editable
		//        independently of the schema field specification.
		//     -1 Cancel -- revert the slot_usage cell to the original value.
		//
		//    The hook is synchronous (no async/await) to avoid returning a Promise
		//    to HOT's hook runner, which would corrupt the 'changes' argument for
		//    subsequent hooks.  The dialog is opened via setTimeout so HOT finishes
		//    processing the current change before the modal appears.
		//    'cascade_confirm' source tags all programmatic follow-up setDataAtCell
		//    calls so this hook is not re-entered.
		let _inheritedEditDialogOpen = false;
		dh.hot.addHook('afterChange', (changes, source) => {
			if (!changes) return;
			if (_inheritedEditDialogOpen) return; // one dialog at a time
			// Skip all programmatic / internal sources; only intercept real user edits.
			const _SKIP = new Set([
				'loadData', 'updateData', 'batch_updates', 'cascade_confirm',
				'upload', 'field_key_modal', 'drag_section_update',
			]);
			if (_SKIP.has(source)) return;

			for (const [visualRow, col, oldVal, newVal] of changes) {
				if (_sameCellValue(oldVal, newVal)) continue; // no real change
				if (KEY_COLUMNS.has(col)) continue;       // key columns -- FKM handles them

				const physRow = dh.hot.toPhysicalRow(visualRow);
				if (physRow == null) continue;

				const slotType = dh.hot.getSourceDataAtCell(physRow, dh.slot_type_column);

				// -- Base slot (type=slot) edit: inform user which tables inherit this field --
				if (slotType === 'slot') {
					// Defensive guard: beforeChange should have blocked non-expert edits to
					// slot rows, but a paste or other non-keyboard path could bypass it.
					// Revert the cell and alert rather than letting the change silently land.
					if (!dh.context.expert_user) {
						const slotName = dh.hot.getSourceDataAtCell(physRow, dh.slot_name_column) || '(unknown)';
						const msg = dh.context.applyDhTerms(
							`<strong>${slotName}</strong> is a {{schema slot}}. ` +
							`To edit it, you must enable <strong>Expert User</strong> mode.`
						);
						setTimeout(() => {
							dh.hot.setDataAtCell(visualRow, col, oldVal, 'cascade_confirm');
							dhAlert(msg, { title: 'Expert User mode required', html: true });
						}, 0);
						break;
					}

					if (!dh.slotDefinitionIndex) continue;
					const slotName = dh.hot.getSourceDataAtCell(physRow, dh.slot_name_column);
					const schemaId = dh.hot.getSourceDataAtCell(physRow, dh.schema_name_column);

					// Collect every slot_usage row for this slot+schema together with
					// their current value for the edited column.
					// Cross-DH: slot_usage rows live in ClassSlot DH, not Slot DH.
					// Column indices may differ between DHs (ClassSlot has 'class_id'; Slot does not).
					const suDH   = _slotUsageDH();
					const suCol  = _mapCol(dh, col, suDH);  // translate col from dh → suDH
					const _emptyVal = (v) => v === null || v === undefined || v === '';
					const inheriting = [];
					for (let pr = 0; pr < suDH.hot.countSourceRows(); pr++) {
						if (suDH.hot.getSourceDataAtCell(pr, suDH.slot_type_column) !== 'slot_usage') continue;
						if (suDH.hot.getSourceDataAtCell(pr, suDH.slot_name_column) !== slotName)     continue;
						if (suDH.hot.getSourceDataAtCell(pr, suDH.schema_name_column) !== schemaId)   continue;
						const currentVal = suDH.hot.getSourceDataAtCell(pr, suCol);
						inheriting.push({
							pr,
							classId:    suDH.hot.getSourceDataAtCell(pr, suDH.slot_class_id_column) || '(unnamed)',
							currentVal,
						});
					}
					if (!inheriting.length) continue; // no slot_usage rows -- nothing to report

					// Cascade the new value to inheriting slot_usage rows.
					// A slot_usage cell follows the base slot when its current value matches
					// the OLD base value (whether both are empty or both hold the same
					// non-empty string).  A slot_usage cell that already diverges from the
					// old base value is an explicit per-class override and is left unchanged.
					const isSlotGroup = (col === dh.slot_group_column);
					const _norm = (v) => _emptyVal(v) ? '' : v;
					const cascadeCells = [];
					for (const su of inheriting) {
						if (_norm(su.currentVal) !== _norm(oldVal)) continue; // explicit override
						const vRow = suDH.hot.toVisualRow(su.pr);
						if (vRow !== null) cascadeCells.push([vRow, suCol, newVal]);
					}
					if (cascadeCells.length) {
						const _newSection = newVal;
						setTimeout(() => {
							suDH.hot.setDataAtCell(cascadeCells, 'cascade_confirm');
							// After a slot_group cascade, re-rank each affected class's rows
							// to the end of the new section in the ClassSlot DH.
							if (isSlotGroup && !_emptyVal(_newSection)) {
								const suSgCol   = suDH.slot_group_column;
								const suRankCol = suDH.slot_rank_column;
								const totalSrc  = suDH.hot.countSourceRows();
								for (const su of inheriting) {
									const suSch = suDH.hot.getSourceDataAtCell(su.pr, suDH.schema_name_column) ?? '';
									const suCls = suDH.hot.getSourceDataAtCell(su.pr, suDH.slot_class_id_column) ?? '';
									let maxRank = -Infinity, hasSec = false;
									for (let r = 0; r < totalSrc; r++) {
										if (r === su.pr) continue;
										if ((suDH.hot.getSourceDataAtCell(r, suDH.schema_name_column) ?? '') !== suSch) continue;
										if ((suDH.hot.getSourceDataAtCell(r, suDH.slot_class_id_column) ?? '') !== suCls) continue;
										if ((suDH.hot.getSourceDataAtCell(r, suSgCol) ?? '') !== _newSection) continue;
										const rank = Number(suDH.hot.getSourceDataAtCell(r, suRankCol)) || 0;
										if (rank > maxRank) maxRank = rank;
										hasSec = true;
									}
									if (!hasSec) continue;
									suDH.hot.setSourceDataAtCell(su.pr, suRankCol, maxRank + 0.5);
									const grp = [];
									for (let r = 0; r < totalSrc; r++) {
										if ((suDH.hot.getSourceDataAtCell(r, suDH.schema_name_column) ?? '') !== suSch) continue;
										if ((suDH.hot.getSourceDataAtCell(r, suDH.slot_class_id_column) ?? '') !== suCls) continue;
										grp.push([r, Number(suDH.hot.getSourceDataAtCell(r, suRankCol)) || 0]);
									}
									grp.sort((a, b) => a[1] - b[1]);
									suDH.hot.batch(() => {
										grp.forEach(([r], i) => suDH.hot.setSourceDataAtCell(r, suRankCol, i + 1));
										const sp = suDH.hot.getPlugin('multiColumnSorting');
										if (sp) {
											const cfg = sp.getSortConfig();
											sp.sort(cfg.length ? cfg : suDH.defaultMultiColumnSortConfig);
										}
									});
								}
							}
						}, 0);
					}

					const fieldTitle = dh.slots[col]?.title ?? dh.slots[col]?.name ?? `column ${col}`;

					const listItems = inheriting
						.map(su => {
							const oldVal = (su.currentVal != null && su.currentVal !== '')
								? su.currentVal
								: '(empty)';
							return `<li><strong>${su.classId}</strong> - old value: ${oldVal}</li>`;
						})
						.join('');

					const body = dh.context.applyDhTerms(
						`<p>You changed the <em>${slotName}</em> {{slot}} attribute ` +
						`<strong>"${fieldTitle}"</strong> to "${newVal ?? '(cleared)'}". ` +
						`The following {{classes}} reuse this {{slot}} {{attribute}}:</p>` +
						`<ul>${listItems}</ul>`
					);

					_inheritedEditDialogOpen = true;
					setTimeout(() => {
						dhAlert(body, { title: `${slotName}: ${fieldTitle} updated`, html: true })
							.then(() => { _inheritedEditDialogOpen = false; });
					}, 0);

					break; // one dialog at a time
				}

				if (slotType !== 'slot_usage') continue;  // only slot_usage rows from here

				// Cross-DH: base slot definitions live in Slot DH; ClassSlot DH's own
				// slotDefinitionIndex is empty.  Use _slotDefDH() for the index lookup.
				const _indexDH   = _slotDefDH();
				if (!_indexDH.slotDefinitionIndex) continue;
				const slotName   = dh.hot.getSourceDataAtCell(physRow, dh.slot_name_column);
				const schemaId   = dh.hot.getSourceDataAtCell(physRow, dh.schema_name_column);
				const defPhysRow = _indexDH.slotDefinitionIndex.get(`${schemaId}\0${slotName}`);
				if (defPhysRow === undefined) continue;   // no base slot -- standalone field

				const baseVal = _indexDH.hot.getSourceDataAtCell(defPhysRow, _mapCol(dh, col, _indexDH));
				const _empty  = (v) => v === null || v === undefined || v === '';
				if (_empty(baseVal)) continue;            // base slot has no value for this col
				if (oldVal !== baseVal) continue;         // was already an explicit override

				// Defensive guard: beforeChange should have blocked non-expert edits to
				// slot_usage rows with inherited values, but paste can bypass it.
				if (!dh.context.expert_user) {
					const colName = Object.keys(dh.slot_name_to_column).find(k => dh.slot_name_to_column[k] === col) ?? String(col);
					const msg = dh.context.applyDhTerms(
						`The <strong>${slotName}</strong> {{slot}} property <strong>${colName}</strong> is linked to a {{schema slot}} by the same name which supplies a value to this {{slot}}. ` +
						`To edit linked {{slots}}, you must enable <strong>Expert User</strong> mode.`
					);
					setTimeout(() => {
						dh.hot.setDataAtCell(visualRow, col, oldVal, 'cascade_confirm');
						dhAlert(msg, { title: 'Expert User mode required', html: true });
					}, 0);
					break;
				}

				// Find all OTHER slot_usage rows for the same slot+schema so we can
				// inform the user and hardcode their values when needed.
				const otherSlotUsages = [];
				for (let pr = 0; pr < dh.hot.countSourceRows(); pr++) {
					if (pr === physRow) continue;
					if (dh.hot.getSourceDataAtCell(pr, dh.slot_type_column) !== 'slot_usage') continue;
					if (dh.hot.getSourceDataAtCell(pr, dh.slot_name_column) !== slotName)     continue;
					if (dh.hot.getSourceDataAtCell(pr, dh.schema_name_column) !== schemaId)   continue;
					otherSlotUsages.push({
						physRow: pr,
						classId: dh.hot.getSourceDataAtCell(pr, dh.slot_class_id_column),
						val:     dh.hot.getSourceDataAtCell(pr, col),
					});
				}

				// Capture everything before the setTimeout fires.
				const fieldTitle = dh.slots[col]?.title ?? dh.slots[col]?.name ?? `column ${col}`;
				const captured   = { visualRow, col, oldVal, newVal, defPhysRow, baseVal, otherSlotUsages };

				// Build reusing-class list (current class + others with same slot+schema).
				const currentClassId = dh.hot.getSourceDataAtCell(physRow, dh.slot_class_id_column);
				const reusingNote = [currentClassId, ...otherSlotUsages.map(su => su.classId)]
					.filter(Boolean)
					.map(c => `<em>${c}</em>`)
					.join(', ');

				// Build append note for "Drop schema slot control" option.
				let overrideAppend;
				if (otherSlotUsages.length === 0) {
					overrideAppend = `(No other {{class}} uses this {{slot}}.)` ;
				} else {
					const otherClassNames = otherSlotUsages
						.map(su => `<em>${su.classId}</em>`)
						.join(', ');
					overrideAppend = `(Also used in ${otherClassNames}.)`;
				}

				const body = dh.context.applyDhTerms(
					`<p>You changed the <strong>${fieldTitle}</strong> property of ` +
					`<strong>${slotName}</strong>, which reuses a {{schema slot}} of the same name. ` +
					`Choose from the following edit options:</p>` +
					`<table style="border-collapse:collapse;width:100%"><tbody>` +
					`<tr>` +
					`<td style="padding:4px 10px 4px 0;vertical-align:top;white-space:nowrap">` +
					`<button class="btn btn-primary btn-sm" data-choice="0">Update {{schema slot}}</button></td>` +
					`<td style="padding:4px 0">Apply the change to the {{schema slot}} library. All {{classes}} ` +
					`that reuse this {{slot}} (${reusingNote}) will inherit the new value.</td>` +
					`</tr>` +
					`<tr>` +
					`<td style="padding:4px 10px 4px 0;vertical-align:top;white-space:nowrap">` +
					`<button class="btn btn-primary btn-sm" data-choice="1">Drop {{schema slot}} control of this property</button></td>` +
					`<td style="padding:4px 0">Clear the {{schema slot}} <strong>${fieldTitle}</strong> value ` +
					`so it is not reused in any {{class}} {{slots}}. Store the new ` +
					`<strong>${fieldTitle}</strong> value in this {{slot}} only. ${overrideAppend}</td>` +
					`</tr>` +
					`<tr>` +
					`<td style="padding:4px 10px 4px 0;vertical-align:top;white-space:nowrap">` +
					`<button class="btn btn-primary btn-sm" data-choice="2">Convert to {{attribute slot}}</button></td>` +
					`<td style="padding:4px 0">Convert the <strong>${slotName}</strong> {{slot}} from a reused ` +
					`{{schema}} {{slot}} to a standalone {{class}} {{attribute}}. All properties of this {{slot}} ` +
					`are editable independently of the {{schema slot}} specification.</td>` +
					`</tr>` +
					`</tbody></table>`
				);

				_inheritedEditDialogOpen = true;
				// Open the dialog after HOT has finished processing the current change.
				setTimeout(() => {
					const modal     = document.getElementById('dh-dialog-modal');
					const headerEl  = modal.querySelector('#dh-dialog-header');
					const titleEl   = modal.querySelector('#dh-dialog-title');
					const bodyEl    = modal.querySelector('#dh-dialog-body');
					const okBtn     = modal.querySelector('#dh-dialog-ok');
					const cancelBtn = modal.querySelector('#dh-dialog-cancel');
					const ns        = '.dhChoose';

					titleEl.textContent = dh.context.applyDhTerms('Linked {{slot}} changed property');
					headerEl.style.display = '';
					bodyEl.innerHTML = body;
					bodyEl.style.whiteSpace = '';
					okBtn.style.display = 'none';
					cancelBtn.textContent = 'Cancel (revert change)';
					cancelBtn.style.display = '';

					$(modal).off(ns);
					const cleanup = (choice) => {
						$(modal).off(ns);
						okBtn.style.display = '';
						$(modal).modal('hide');
						_inheritedEditDialogOpen = false;
						if (choice === 0) {
							// Apply to base slot -- all tables inherit the change.
							// Slot_usage keeps newVal; _buildSchemaYaml dedup strips it when
							// it matches the updated base slot value.
							const baseVisualRow = dh.hot.toVisualRow(captured.defPhysRow);
							dh.hot.setDataAtCell(baseVisualRow, captured.col, captured.newVal, 'cascade_confirm');
						} else if (choice === 1) {
							// Override for this table only:
							//   1. Clear the base slot value (null → removed from YAML by deleteEmptyKeyVals)
							//      so no LinkML inheritance constraint applies to any table.
							//   2. Hardcode the old inherited value in every other slot_usage row that
							//      was still inheriting it, so those tables don't silently lose the value.
							//   The current slot_usage already holds newVal -- no extra write needed.
							const baseVisualRow = dh.hot.toVisualRow(captured.defPhysRow);
							dh.hot.setDataAtCell(baseVisualRow, captured.col, null, 'cascade_confirm');
							for (const other of captured.otherSlotUsages) {
								// Only hardcode rows that were still showing the inherited value.
								if (other.val === captured.baseVal) {
									const otherVisualRow = dh.hot.toVisualRow(other.physRow);
									dh.hot.setDataAtCell(otherVisualRow, captured.col, captured.baseVal, 'cascade_confirm');
								}
							}
						} else if (choice === 2) {
							// Convert to attribute -- change slot_type from 'slot_usage' to 'attribute'.
							// Inherited values are already present in the HOT row (copied at load time);
							// with slot_type='attribute', _buildSchemaYaml writes them all explicitly
							// into class.attributes instead of class.slot_usage.
							// newVal is already applied in the edited column -- no extra write needed.
							dh.hot.setDataAtCell(
								captured.visualRow, dh.slot_type_column, 'attribute', 'cascade_confirm'
							);
						} else {
							// Cancel -- revert the slot_usage cell to the inherited value.
							dh.hot.setDataAtCell(captured.visualRow, captured.col, captured.oldVal, 'cascade_confirm');
						}
					};

					bodyEl.querySelectorAll('[data-choice]').forEach(btn => {
						btn.addEventListener('click', () => cleanup(parseInt(btn.dataset.choice)));
					});
					$(modal).on(`click${ns}`, '#dh-dialog-cancel', () => cleanup(-1));
					$(modal).on(`hidden.bs.modal${ns}`, () => cleanup(-1));

					$(modal).modal('show');
				}, 0);

				break; // handle one inherited change per afterChange call
			}
		});

		// D.4b: slot_group (Section) change → move row to end of target section.
		// When the user assigns a row to an existing section via the inline autocomplete,
		// re-rank it so it appears after all rows already in that section.  New sections
		// (not yet used by any row in the same schema+class) are left in place.
		dh.hot.addHook('afterChange', (changes, source) => {
			if (!changes) return;
			const _SKIP_SG = new Set([
				'loadData', 'updateData', 'batch_updates', 'cascade_confirm',
				'upload', 'drag_section_update', 'section_rerank',
				'field_key_modal', // FKM handler does its own re-rank + sort; skip to avoid double processing
			]);
			if (_SKIP_SG.has(source)) return;

			// Find the first slot_group change to a non-empty value.
			const sgChange = changes.find(([, col, oldVal, newVal]) =>
				col === dh.slot_group_column && oldVal !== newVal &&
				newVal !== null && newVal !== undefined && newVal !== ''
			);
			if (!sgChange) return;

			const [visualRow, , , newSection] = sgChange;
			const physRow = dh.hot.toPhysicalRow(visualRow);
			if (physRow == null) return;

			const schemaId = dh.hot.getSourceDataAtCell(physRow, dh.schema_name_column) ?? '';
			const classId  = dh.hot.getSourceDataAtCell(physRow, dh.slot_class_id_column) ?? '';

			// Find the max rank among rows already in the target section (same schema+class).
			const totalSourceRows = dh.hot.countSourceRows();
			let maxSectionRank = -Infinity;
			let hasSectionRows = false;

			for (let r = 0; r < totalSourceRows; r++) {
				if (r === physRow) continue;
				if ((dh.hot.getSourceDataAtCell(r, dh.schema_name_column) ?? '') !== schemaId) continue;
				if ((dh.hot.getSourceDataAtCell(r, dh.slot_class_id_column) ?? '') !== classId) continue;
				const sg = dh.hot.getSourceDataAtCell(r, dh.slot_group_column) ?? '';
				if (sg !== newSection) continue;
				const rank = Number(dh.hot.getSourceDataAtCell(r, dh.slot_rank_column)) || 0;
				if (rank > maxSectionRank) maxSectionRank = rank;
				hasSectionRows = true;
			}

			// New section -- no other rows share it yet; leave the row in place.
			if (!hasSectionRows) return;

			// Assign a fractional rank to place the row just after the last row of the
			// target section, then re-sequence all rows in the schema+class back to
			// consecutive integers.  Uses setSourceDataAtCell to bypass beforeChange /
			// afterChange, mirroring the afterRowMove re-rank approach.
			dh.hot.setSourceDataAtCell(physRow, dh.slot_rank_column, maxSectionRank + 0.5);

			const groupRows = [];
			for (let r = 0; r < totalSourceRows; r++) {
				if ((dh.hot.getSourceDataAtCell(r, dh.schema_name_column) ?? '') !== schemaId) continue;
				if ((dh.hot.getSourceDataAtCell(r, dh.slot_class_id_column) ?? '') !== classId) continue;
				groupRows.push([r, Number(dh.hot.getSourceDataAtCell(r, dh.slot_rank_column)) || 0]);
			}
			groupRows.sort((a, b) => a[1] - b[1]);

			dh.hot.batch(() => {
				groupRows.forEach(([r], i) => {
					dh.hot.setSourceDataAtCell(r, dh.slot_rank_column, i + 1);
				});
				const sortPlugin = dh.hot.getPlugin('multiColumnSorting');
				if (sortPlugin) {
					const curConfig = sortPlugin.getSortConfig();
					sortPlugin.sort(curConfig.length ? curConfig : dh.defaultMultiColumnSortConfig);
				}
			});
		});

		// D.5 beforeRowMove -- validate drag-and-drop before HOT applies the move.
	//   A. Cross-schema drag → always blocked.
	//   B. slot_group constraint (non-expert) → blocked with explanation.
	//   C. Cross-class drag (valid) → sets dh._dragState.isCrossClass flag.
	dh.hot.addHook('beforeRowMove', (movedRows, finalIndex, dropIndex, movePossible) => {
		if (!movePossible || !movedRows.length) return;
		// Ignore no-op 'moves' where rows are dropped back onto their own position.
		// HOT fires beforeRowMove on a bare click of the row-move handle inside a
		// selection, reporting the clicked position as finalIndex.  If finalIndex
		// equals the start of the moved range or one past its end, the rows do not
		// actually change position -- skip silently to avoid spurious dialogs.
		const minMoved = Math.min(...movedRows);
		const maxMoved = Math.max(...movedRows);
		if (finalIndex === minMoved || finalIndex === maxMoved + 1) return;
		const hot = dh.hot;

		// Capture pre-move source-data snapshot and move metadata for afterRowMove.
		dh._dragState = {
			originalData:  hot.getSourceData().map(r => Array.isArray(r) ? [...r] : r),
			movedRows:     [...movedRows],
			finalIndex,
			isCrossClass:  false,
			targetClass:   null,
			targetSection: '',
		};
		dh._pendingMoveCount = movedRows.length;

		// Helper: walk from dropIndex outward, skipping moved rows, to find the
		// first non-moved row and return its schema/class/section context.
		const movedSet = new Set(movedRows);
		const targetCtx = (() => {
			const count = hot.countRows();
			const candidates = [dropIndex, dropIndex - 1, dropIndex + 1,
													...Array.from({length: count}, (_, i) => i)];
			for (const vr of candidates) {
				if (vr < 0 || vr >= count || movedSet.has(vr)) continue;
				const phys = hot.toPhysicalRow(vr);
				if (phys == null) continue;
				return {
					schema:  hot.getSourceDataAtCell(phys, dh.schema_name_column)   || null,
					classId: hot.getSourceDataAtCell(phys, dh.slot_class_id_column) || null,
					section: hot.getSourceDataAtCell(phys, dh.slot_group_column)    || '',
				};
			}
			return null;
		})();

		// -- A. Cross-schema block ----------------------------------------------
		if (targetCtx?.schema) {
			for (const vr of movedRows) {
				const phys = hot.toPhysicalRow(vr);
				if (phys == null) continue;
				const rowSchema = hot.getSourceDataAtCell(phys, dh.schema_name_column);
				if (rowSchema && rowSchema !== targetCtx.schema) {
					dhAlert(
						'Fields cannot be moved to a different schema.\n' +
						'Use the right-click "Copy to schema…" menu to copy fields between schemas.',
						{ title: 'Move blocked -- different schema' }
					);
					dh._dragState = null;
					return false;
				}
			}
		}

		// -- B. slot_group constraint check ------------------------------------
		const isExpert = document.getElementById('schema_expert')?.checked;
		if (!isExpert && targetCtx) {
			const violations = [];
			for (const vr of movedRows) {
				const phys = hot.toPhysicalRow(vr);
				if (phys == null) continue;
				const slotType = hot.getSourceDataAtCell(phys, dh.slot_type_column);
				if (slotType !== 'slot_usage') continue; // attributes are decoupled from schema constraints
				const slotName   = hot.getSourceDataAtCell(phys, dh.slot_name_column);
				const slotSchema = hot.getSourceDataAtCell(phys, dh.schema_name_column);
				const basePhys   = dh.slotDefinitionIndex?.get(`${slotSchema}\0${slotName}`);
				if (basePhys == null) continue;
				const baseGroup  = hot.getSourceDataAtCell(basePhys, dh.slot_group_column) || '';
				if (baseGroup && baseGroup !== targetCtx.section) {
					violations.push(slotName);
				}
			}
			if (violations.length) {
				const slotGroupTerm = dh.context.applyDhTerms('{{slot group}}');
				const slotsTerm    = dh.context.applyDhTerms('{{class slot(s)}}');
				dhAlert(
					`The following ${slotsTerm} are constrained by their schema definition and cannot be ` +
					`moved to section "${targetCtx.section || '(none)'}":` +
					`\n\n• ${violations.join('\n• ')}` +
					`\n\nEnable Expert User mode to override schema ${slotGroupTerm} constraints.`,
					{ title: `Move blocked -- ${slotGroupTerm} constraint` }
				);
				dh._dragState = null;
				return false;
			}
		}

		// -- C. Cross-class flag -----------------------------------------------
		if (targetCtx?.classId) {
			const firstPhys  = hot.toPhysicalRow(movedRows[0]);
			const movedClass = firstPhys != null
				? hot.getSourceDataAtCell(firstPhys, dh.slot_class_id_column) : null;
			if (movedClass && movedClass !== targetCtx.classId) {
				dh._dragState.isCrossClass  = true;
				dh._dragState.targetClass   = targetCtx.classId;
				dh._dragState.targetSection = targetCtx.section;
			}
		}
	});

	// E. afterRowMove -- after a drag-and-drop:
		//   1. Auto-update Section if a neighbouring row (same schema+class) has a
		//      non-empty section that differs from the moved row's current section.
		//   2. Re-sequence rank values for every affected schema+class group so
		//      the new visual order is preserved through saves and re-sorts.
		//
		// All reads/writes use PHYSICAL rows (toPhysicalRow + getSourceDataAtCell /
		// setSourceDataAtCell) so that the active sort + manualRowMove index stacks
		// don't produce stale mappings.  setSourceDataAtCell bypasses beforeChange /
		// afterChange hooks, so we call hot.render() explicitly at the end to commit
		// the raw-data changes to the display before any sort re-applies.
		dh.hot.addHook('afterRowMove', (movedRows, finalIndex, dropIndex, movePossible, orderChanged) => {
			if (!orderChanged || !movePossible) return;

			const hot       = dh.hot;
			const dragState = dh._dragState;
			dh._dragState   = null; // consume

			// -- Cross-class confirmation --------------------------------------------
			if (dragState?.isCrossClass) {
				// movedRows may be [] in afterRowMove; use _pendingMoveCount as fallback.
				const numMoved = movedRows.length || dh._pendingMoveCount || 1;
				(async () => {
					const confirmed = await dhConfirm(
						`Move ${numMoved} field(s) to class "${dragState.targetClass}"?\n` +
						`Their class will change from the current class to "${dragState.targetClass}".`,
						{ title: 'Confirm cross-class move' }
					);
					if (!confirmed) {
						// Revert to pre-move order.
						hot.loadData(dragState.originalData);
						hot.getPlugin('multiColumnSorting').sort(dh.defaultMultiColumnSortConfig);
						hot.render();
						return;
					}
					// Update class_id for the moved rows (now at finalIndex..finalIndex+numMoved-1).
					const changes = [];
					for (let i = 0; i < numMoved; i++) {
						const vr   = finalIndex + i;
						const phys = hot.toPhysicalRow(vr);
						if (phys != null) changes.push([phys, dh.slot_class_id_column, dragState.targetClass]);
					}
					if (changes.length) {
						hot.batch(() => {
							for (const [p, c, v] of changes) hot.setSourceDataAtCell(p, c, v);
						});
					}
					// Fall through to section auto-update and re-rank.
					runMovePostProcessing();
				})();
				return; // async IIFE handles post-processing
			}

			// -- Same-class: synchronous post-processing ---------------------------
			runMovePostProcessing();

			function runMovePostProcessing() {
				const totalRows = hot.countRows(); // visible rows only (hidden excluded)

				// Return slot_group for the row at visual index adjacentVR that shares
				// the same schema+class as the moved row, or null if not applicable.
				const sectionOf = (adjacentVR, refSchema, refClass) => {
					if (adjacentVR < 0 || adjacentVR >= totalRows) return null;
					const pr = hot.toPhysicalRow(adjacentVR);
					if (pr == null) return null;
					if ((hot.getSourceDataAtCell(pr, dh.schema_name_column) ?? '') !== refSchema) return null;
					if ((hot.getSourceDataAtCell(pr, dh.slot_class_id_column) ?? '') !== refClass) return null;
					return hot.getSourceDataAtCell(pr, dh.slot_group_column) ?? '';
				};

				// Collect [physicalRow, col, value] triples.
				const physChanges = [];

				// 1. Section auto-update for each moved row.
				movedRows.forEach((_, i) => {
					const vr = finalIndex + i;
					const pr = hot.toPhysicalRow(vr);
					if (pr == null) return;

					const currentSection = hot.getSourceDataAtCell(pr, dh.slot_group_column) ?? '';
					const refSchema      = hot.getSourceDataAtCell(pr, dh.schema_name_column) ?? '';
					const refClass       = hot.getSourceDataAtCell(pr, dh.slot_class_id_column) ?? '';

					const prevSection = sectionOf(vr - 1, refSchema, refClass);
					const nextSection = sectionOf(vr + 1, refSchema, refClass);

					// Use the prev row's section when it has one; fall back to next only when
					// prev has no section (or there is no prev row).  This ensures boundary
					// drops (prev=SectionA, next=SectionB, current=SectionA) correctly keep
					// the row in SectionA rather than incorrectly moving it to SectionB.
					const prevHasSection = prevSection !== null && prevSection !== '';
					const nextHasSection = nextSection !== null && nextSection !== '';

					if (prevHasSection || nextHasSection) {
						const targetSection = prevHasSection ? prevSection : nextSection;
						if (targetSection !== currentSection) {
							physChanges.push([pr, dh.slot_group_column, targetSection]);
						}
					}
				});

				// 2. Re-sequence ranks for all schema+class groups that contain a moved row.
				const groupsSeen = new Set();
				movedRows.forEach((_, i) => {
					const vr = finalIndex + i;
					const pr = hot.toPhysicalRow(vr);
					if (pr == null) return;

					const schema = hot.getSourceDataAtCell(pr, dh.schema_name_column) ?? '';
					const cls    = hot.getSourceDataAtCell(pr, dh.slot_class_id_column) ?? '';
					const key    = `${schema} ${cls}`;
					if (groupsSeen.has(key)) return;
					groupsSeen.add(key);

					let rank = 1;
					for (let r = 0; r < totalRows; r++) {
						const rp = hot.toPhysicalRow(r);
						if (rp == null) continue;
						if ((hot.getSourceDataAtCell(rp, dh.schema_name_column) ?? '') !== schema) continue;
						if ((hot.getSourceDataAtCell(rp, dh.slot_class_id_column) ?? '') !== cls) continue;
						physChanges.push([rp, dh.slot_rank_column, rank++]);
					}
				});

				// Commit rank/section changes and re-sort inside a single hot.batch() call
				// so that intermediate renders are suppressed.
				//
				// Chrome Performance trace confirmed that each setSourceDataAtCell() in HOT
				// 15 triggers Core.render() internally.  With ~50 fields in a class each
				// getting a new rank, that was ~50 renders × ~140 ms = 7 s of delay.
				// hot.batch() suspends execution for the duration of the callback: all
				// source-data mutations and the sortPlugin.sort() IndexMapper rebuild happen
				// synchronously with no intermediate redraws.  A single render fires when
				// the batch ends (via resumeExecution()), then HOT fires its own natural
				// post-afterRowMove render -- two renders total vs. N+1 previously.
				if (physChanges.length > 0) {
					hot.batch(() => {
						for (const [pr, col, val] of physChanges) {
							hot.setSourceDataAtCell(pr, col, val);
						}
						const sortPlugin = hot.getPlugin('multiColumnSorting');
						if (sortPlugin) {
							const curConfig = sortPlugin.getSortConfig();
							sortPlugin.sort(curConfig.length ? curConfig : dh.defaultMultiColumnSortConfig);
						}
					});
				}
			}
		});

		// In "Records by selected key(s)" mode, hide Slot rows whose class_id matches
		// the selected schema's root_class (Container rows not intended for direct editing).
		const classIdCol = dh.slot_name_to_column['class_id'];
		if (classIdCol !== undefined) {
			let _hiding = false;
			dh.hot.addHook('afterRender', () => {
				if (_hiding) return;
				_hiding = true;
				this._hideRootClassRows(dh, classIdCol);
				_hiding = false;
			});
		}

		// Slot-type visibility filter: controls whether 'slot' type rows (schema-level
		// field definitions) are shown or hidden independently of the class-based key
		// filter.  Toggle visibility by modifying this Set and calling dh.hot.render():
		//   dh._slotTypeFilter.add('slot')    → make schema slot rows visible
		//   dh._slotTypeFilter.delete('slot') → hide schema slot rows
		// Default: {'slot'} -- schema slots visible. Remove 'slot' to hide them.
		dh._slotTypeFilter = new Set(['slot']);
		let _filteringSlotType = false;
		dh.hot.addHook('afterRender', () => {
			if (_filteringSlotType) return;
			const filter = dh._slotTypeFilter;
			if (!filter) return;
			const hrPlugin = dh.hot.getPlugin('hiddenRows');
			if (!hrPlugin?.enabled) return;
			const slotVisible = filter.has('slot');
			// Build current hidden-row set to avoid calling showRows/hideRows when the
			// state is already correct.  showRows/hideRows internally call render(), and
			// if that render is deferred (HOT batches renders triggered from afterRender),
			// _filteringSlotType is false by the time it fires, causing re-entry.
			// Only changing rows that actually need to change prevents the loop.
			const hiddenSet = new Set(hrPlugin.getHiddenRows());
			const toShow = [];
			const toHide = [];
			// When un-hiding slot rows, respect the current schema filter so that
			// cross-schema slot rows hidden by tabFilter are not inadvertently revealed.
			// In "All records" mode, or when no schema row is selected, there is no
			// schema restriction and all slot rows may be un-hidden by this filter.
			const _showAll = ($('input[name="display-main-type"]:checked').val() ?? '') === 'all';
			const _schemaDh = this.context.dhs['Schema'];
			const _selSchemaVr = _schemaDh ? (_schemaDh.hot.getSelectedLast()?.[0] ?? -1) : -1;
			const _selSchemaName = (!_showAll && _selSchemaVr >= 0 && _schemaDh)
				? _schemaDh.hot.getDataAtCell(_selSchemaVr, _schemaDh.slot_name_to_column['name'])
				: null;
			for (let p = 0; p < dh.hot.countSourceRows(); p++) {
				if (dh.hot.getSourceDataAtCell(p, dh.slot_type_column) !== 'slot') continue;
				const v = dh.hot.toVisualRow(p);
				if (v === null) continue;
				const isHidden = hiddenSet.has(v);
				if (slotVisible && isHidden) {
					// Only un-hide if this slot row belongs to the currently selected schema
					// (or if no schema filter is active), to avoid overriding tabFilter.
					const rowSchema = dh.hot.getSourceDataAtCell(p, dh.schema_name_column);
					if (!_selSchemaName || rowSchema === _selSchemaName) toShow.push(v);
				} else if (!slotVisible && !isHidden) {
					toHide.push(v);
				}
			}
			if (!toShow.length && !toHide.length) return;
			_filteringSlotType = true;
			if (toShow.length) hrPlugin.showRows(toShow);
			if (toHide.length) hrPlugin.hideRows(toHide);
			_filteringSlotType = false;
		});
	}

	/**
	 * Show a lightweight "Change field type" dialog for ClassSlot rows.
	 * Handles slot_usage ↔ attribute conversions only; falls back to
	 * showFieldKeyModal for schema slots (slot_type = 'slot').
	 *
	 * @param {Object} dh         The ClassSlot DataHarmonizer instance.
	 * @param {number} visualRow  Visual row index of the row to change.
	 */
	async showChangeTypeModal(dh, visualRow) {
		const hot      = dh.hot;
		const physRow  = hot.toPhysicalRow(visualRow);
		if (physRow == null) return;

		const schemaId     = hot.getSourceDataAtCell(physRow, dh.schema_name_column)   || '';
		const classId      = hot.getSourceDataAtCell(physRow, dh.slot_class_id_column) || '';
		const fieldId      = hot.getSourceDataAtCell(physRow, dh.slot_name_column)     || '';
		const initSlotType = hot.getSourceDataAtCell(physRow, dh.slot_type_column)     || '';

		// Only handles slot_usage ↔ attribute. Fall back for schema-level slots.
		if (initSlotType !== 'slot_usage' && initSlotType !== 'attribute') {
			this.showFieldKeyModal(dh, visualRow);
			return;
		}

		const slotDH = this.context.dhs?.['Slot'] ?? dh;
		if (!slotDH.slotDefinitionIndex || slotDH.slotDefinitionIndex.size === 0) {
			this.buildSlotDefinitionIndex(slotDH);
		}

		const slotTypeTerms = {
			slot_usage: '{{class slot}}',
			attribute:  '{{class attribute}}',
		};
		const toType    = initSlotType === 'slot_usage' ? 'attribute' : 'slot_usage';
		const fromLabel = this.context.applyDhTerms(slotTypeTerms[initSlotType] ?? initSlotType);
		const toLabel   = this.context.applyDhTerms(slotTypeTerms[toType]       ?? toType);

		// attribute → slot_usage requires a matching schema slot in the library.
		if (toType === 'slot_usage') {
			const inLibrary = slotDH.slotDefinitionIndex?.has(`${schemaId}\0${fieldId}`);
			if (!inLibrary) {
				await dhAlert(this.context.applyDhTerms(
					`<strong>${fieldId}</strong> cannot be converted to a {{class slot}} because no matching {{schema slot}} with that name exists in schema "<strong>${schemaId}</strong>".<br><br>` +
					`A {{class slot}} (derived field) must inherit from a {{schema slot}} by the same name. ` +
					`Double-click the Field ID cell to open the Edit Field dialog and create the {{schema slot}} first.`
				), { title: 'Cannot change type', html: true });
				return;
			}
		}

		const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		const copySection = (initSlotType === 'slot_usage')
			? `<tr><td></td><td class="pt-2">
					<div class="form-check">
						<input class="form-check-input" type="checkbox" id="ctm-copy-inherited" checked>
						<label class="form-check-label" for="ctm-copy-inherited">Copy schema-inherited field attributes</label>
					</div>
					<div class="text-muted small mt-1">These will be empty if not copied when converting from a derived field.</div>
				</td></tr>`
			: '';

		const bodyHtml = `
			<table class="table table-sm table-borderless mb-0">
				<tr><td class="text-muted" style="width:35%">Schema</td><td><strong>${esc(schemaId) || '--'}</strong></td></tr>
				<tr><td class="text-muted">Table</td><td><strong>${esc(classId) || '--'}</strong></td></tr>
				<tr><td class="text-muted">Field</td><td><strong>${esc(fieldId) || '--'}</strong></td></tr>
				<tr><td class="text-muted">Current type</td><td>${fromLabel}</td></tr>
				<tr><td class="text-muted">New type</td><td><strong>${toLabel}</strong></td></tr>
				${copySection}
			</table>`;

		const modal     = document.getElementById('dh-dialog-modal');
		const headerEl  = modal.querySelector('#dh-dialog-header');
		const titleEl   = modal.querySelector('#dh-dialog-title');
		const bodyEl    = modal.querySelector('#dh-dialog-body');
		const okBtn     = modal.querySelector('#dh-dialog-ok');
		const cancelBtn = modal.querySelector('#dh-dialog-cancel');

		titleEl.textContent     = 'Change field type';
		headerEl.style.display  = '';
		bodyEl.innerHTML        = bodyHtml;
		bodyEl.style.whiteSpace = '';
		okBtn.textContent       = 'Change type';
		okBtn.className         = 'btn btn-primary';
		cancelBtn.textContent   = 'Cancel';
		cancelBtn.style.display = '';

		const ns     = '.dhChangeType';
		const $modal = $(modal);
		$modal.off(ns);

		let copyInherited = false;
		const confirmed = await new Promise((resolve) => {
			const cleanup = (result) => {
				$modal.off(ns);
				$modal.modal('hide');
				resolve(result);
			};
			$modal.on(`click${ns}`, '#dh-dialog-ok', () => {
				copyInherited = document.getElementById('ctm-copy-inherited')?.checked ?? false;
				cleanup(true);
			});
			$modal.on(`click${ns}`, '#dh-dialog-cancel', () => cleanup(false));
			$modal.on(`hidden.bs.modal${ns}`,             () => cleanup(false));
			$modal.modal('show');
		});

		if (!confirmed) return;

		hot.setDataAtCell(visualRow, dh.slot_type_column, toType, 'field_key_modal');

		// If converting slot_usage → attribute with copy-inherited checked,
		// copy any values the row was inheriting from the base schema slot.
		if (copyInherited && slotDH.slotDefinitionIndex) {
			const defPhysRow = slotDH.slotDefinitionIndex.get(`${schemaId}\0${fieldId}`);
			if (defPhysRow !== undefined) {
				const _empty = (v) => v === null || v === undefined || v === '';
				// Cross-HOT column map: ClassSlot col idx → Slot col idx.
				const dhToSlotCol = {};
				for (const [sn, ci] of Object.entries(dh.slot_name_to_column || {})) {
					const slotCi = slotDH.slot_name_to_column?.[sn];
					if (slotCi !== undefined) dhToSlotCol[ci] = slotCi;
				}
				const inherited = [];
				for (let col = 0; col < hot.countCols(); col++) {
					if (_empty(hot.getSourceDataAtCell(physRow, col))) {
						const slotCol = dhToSlotCol[col];
						if (slotCol === undefined) continue;
						const baseVal = slotDH.hot.getSourceDataAtCell(defPhysRow, slotCol);
						if (!_empty(baseVal)) inherited.push([visualRow, col, baseVal]);
					}
				}
				if (inherited.length) hot.setDataAtCell(inherited, 'field_key_modal');
			}
		}
	}

	/**
	 * Show the Field Configuration modal for the Slot tab.
	 * Opens when the user clicks "Add" (visualRow = null) or clicks a key-field
	 * cell in an existing row (visualRow = visual index of that row).
	 *
	 * Three slot_type cases:
	 *   A) No class selected      → slot_type = 'slot'   (schema field library)
	 *   B) Class + field in lib   → radio: slot_usage (default) | attribute
	 *   C) Class + field NOT in lib → radio: slot_usage+auto-create (default) | attribute
	 *
	 * @param {Object}      dh         The Slot-tab DataHarmonizer instance.
	 * @param {number|null} visualRow  null = add new; visual row index = edit existing.
	 */
	showFieldKeyModal(dh, visualRow = null, preFillRow = null) {
		const hot = dh.hot;
		// When called from the ClassSlot lower panel, schema-level slots (slot_type='slot')
		// live in dhs.Slot, not in dh.  Use slotDH for any lookup that needs base slots.
		const slotDH = this.context.dhs?.['Slot'] ?? dh;
		// Ensure the schema-slot index is populated (may be missing if Slot tab hasn't rendered yet).
		if (!slotDH.slotDefinitionIndex || slotDH.slotDefinitionIndex.size === 0) {
			this.buildSlotDefinitionIndex(slotDH);
		}
		// When called from the primary Slot DH, slot_usage/attribute rows live in ClassSlot.
		const classDH = this.context.dhs?.['ClassSlot'] ?? dh;

		// -- 1. Read existing row data if editing; or pre-fill from context row --
		let initSchemaId  = '';
		let initClassId   = '';
		let initSlotType  = '';
		let initName      = '';
		let initSlotGroup = '';
		let initTitle     = '';

		if (visualRow !== null) {
			// Edit mode: all init values come from the row being edited.
			const physRow  = hot.toPhysicalRow(visualRow);
			initSchemaId   = hot.getSourceDataAtCell(physRow, dh.schema_name_column)   || '';
			initClassId    = hot.getSourceDataAtCell(physRow, dh.slot_class_id_column) || '';
			initSlotType   = hot.getSourceDataAtCell(physRow, dh.slot_type_column)     || '';
			initName       = hot.getSourceDataAtCell(physRow, dh.slot_name_column)     || '';
			initSlotGroup  = hot.getSourceDataAtCell(physRow, dh.slot_group_column)    || '';
			initTitle      = hot.getSourceDataAtCell(physRow, dh.slot_title_column)    || '';
		} else if (preFillRow !== null && preFillRow >= 0 && preFillRow < hot.countRows()) {
			// Add mode via right-click insert: attempt to pre-fill schema/type/class/
			// slot_group from the neighbouring context row.  Name and title stay blank.
			// If the context row itself is empty (no schema_id), fall through to the
			// plain add-mode default so the user is not presented a blank pre-fill.
			const physRow     = hot.toPhysicalRow(preFillRow);
			const ctxSchemaId = hot.getSourceDataAtCell(physRow, dh.schema_name_column) || '';
			if (ctxSchemaId) {
				initSchemaId  = ctxSchemaId;
				initClassId   = hot.getSourceDataAtCell(physRow, dh.slot_class_id_column) || '';
				initSlotType  = hot.getSourceDataAtCell(physRow, dh.slot_type_column)     || '';
				initSlotGroup = hot.getSourceDataAtCell(physRow, dh.slot_group_column)    || '';
			} else {
				// Context row is empty -- behave like a plain Add button press.
				initSchemaId = this.getSchemaEditorSelectedSchema() || '';
			}
		} else {
			// Add mode via footer Add button: default to Schema-tab selection.
			initSchemaId = this.getSchemaEditorSelectedSchema() || '';
		}

		// In add mode, a schema must already be selected.  Block the dialog
		// early so the user knows exactly what to do first.
		if (visualRow === null && !initSchemaId) {
			dhAlert(this.context.applyDhTerms('Please select a {{schema}} on the {{Schema}} tab first before adding a {{slot}}.'));
			return;
		}

		// -- 2. Build Schema ID dropdown --------------------------------------
		// In "All records" mode the user may choose any loaded schema.
		// In single-schema (Records by selected key) mode only the active schema
		// is shown and the dropdown is disabled to prevent accidentally placing a
		// field into a different schema.
		const isAllRecords = $('input[name="display-main-type"]:checked').val() === 'all';
		const schemaDh      = this.context.dhs['Schema'];
		const schemaNameCol = schemaDh.slot_name_to_column['name'];
		const $schemaSelect = $('#fkm-schema-id').empty();
		if (isAllRecords) {
			for (let r = 0; r < schemaDh.hot.countSourceRows(); r++) {
				const sn = schemaDh.hot.getSourceDataAtCell(r, schemaNameCol);
				if (sn) $schemaSelect.append($('<option>').val(sn).text(sn));
			}
			$schemaSelect.prop('disabled', false);
		} else {
			// Lock the dropdown to the field's own schema.  For new fields initSchemaId
			// is already set from getSchemaEditorSelectedSchema() (see line above); for
			// edits it comes from the row data directly -- so we never rely on the Schema
			// tab cursor, which may be pointing at a different schema than the field
			// being edited (e.g. the user navigated to the Field tab without clicking
			// the Test schema row after copying fields from another schema).
			if (initSchemaId) $schemaSelect.append($('<option>').val(initSchemaId).text(initSchemaId));
			$schemaSelect.prop('disabled', true);
		}
		if (initSchemaId) $schemaSelect.val(initSchemaId);

		// -- 3. Class dropdown builder (filtered by schema) -------------------
		const classDh       = this.context.dhs['Class'];
		const classNameCol  = classDh?.slot_name_to_column['name'];
		const classSchemaCol = classDh?.slot_name_to_column['schema_id'];

		const rebuildClassDropdown = (schemaId, preselect) => {
			const $cls = $('#fkm-class-id').empty();
			$cls.append($('<option value="">-- none --</option>'));
			let hasClasses = false;
			if (classDh && classNameCol !== undefined) {
				for (let r = 0; r < classDh.hot.countSourceRows(); r++) {
					const rSchema = classDh.hot.getSourceDataAtCell(r, classSchemaCol);
					if (rSchema !== schemaId) continue;
					const cn = classDh.hot.getSourceDataAtCell(r, classNameCol);
					if (cn && cn !== 'Container') {
						$cls.append($('<option>').val(cn).text(cn));
						hasClasses = true;
					}
				}
			}
			if (preselect) $cls.val(preselect);
			// When no classes exist for this schema, disable the Table picklist and
			// the table-field type options so the user can't select an impossible state.
			$cls.prop('disabled', !hasClasses);
			$('#fkm-field-type option[value="slot_usage"], #fkm-field-type option[value="attribute"]')
				.prop('disabled', !hasClasses);
			return hasClasses;
		};

		const rebuildAlsoDeriveClassDropdown = (schemaId) => {
			const $sel = $('#fkm-also-derive-class').empty()
				.append($('<option value="">').text(this.context.applyDhTerms('-- select {{class}} --')));
			let hasClasses = false;
			if (classDh && classNameCol !== undefined) {
				for (let r = 0; r < classDh.hot.countSourceRows(); r++) {
					const rSchema = classDh.hot.getSourceDataAtCell(r, classSchemaCol);
					if (rSchema !== schemaId) continue;
					const cn = classDh.hot.getSourceDataAtCell(r, classNameCol);
					if (cn && cn !== 'Container') { $sel.append($('<option>').val(cn).text(cn)); hasClasses = true; }
				}
			}
			return hasClasses;
		};

		// -- 4. Section (slot_group) dropdown builder -------------------------
		// Options are drawn only from the current class's slot_usage + attribute rows,
		// ordered by the minimum rank among slots in each group (matching table display
		// order -- not alphabetical).
		const rebuildSlotGroupDropdown = (schemaId, classId, preselect) => {
			const $sg = $('#fkm-slot-group').empty();
			$sg.append($('<option value="">-- none --</option>'));

			// Collect slot_groups from this class's slot_usage + attribute rows.
			// Track minimum rank per group so options can be ordered by table position.
			const groupMinRank = new Map(); // slot_group → minimum rank seen
			if (classId) {
				const rankColSG = dh.slot_rank_column;
				for (let r = 0; r < hot.countSourceRows(); r++) {
					if (hot.getSourceDataAtCell(r, dh.schema_name_column)    !== schemaId) continue;
					if ((hot.getSourceDataAtCell(r, dh.slot_class_id_column) ?? '') !== classId) continue;
					const t = hot.getSourceDataAtCell(r, dh.slot_type_column);
					if (t !== 'slot_usage' && t !== 'attribute') continue;
					const sg = hot.getSourceDataAtCell(r, dh.slot_group_column);
					if (!sg) continue;
					const rank    = hot.getSourceDataAtCell(r, rankColSG);
					const numRank = typeof rank === 'number' ? rank : Infinity;
					if (!groupMinRank.has(sg) || numRank < groupMinRank.get(sg)) {
						groupMinRank.set(sg, numRank);
					}
				}
			}

			// Sort groups by minimum rank ascending (matches the table display order).
			const orderedGroups = [...groupMinRank.entries()]
				.sort((a, b) => a[1] === Infinity ? 1 : b[1] === Infinity ? -1 : a[1] - b[1])
				.map(([sg]) => sg);

			for (const sg of orderedGroups) {
				$sg.append($('<option>').val(sg).text(sg));
			}

			// Ensure the preselected value is selectable even if it isn't in the class's
			// current group list (e.g. freshly added slot with a novel section name).
			if (preselect) {
				const alreadyPresent = $sg.find('option').toArray().some(el => el.value === preselect);
				if (!alreadyPresent) $sg.append($('<option>').val(preselect).text(preselect));
				$sg.val(preselect);
			}
		};

		// -- 4c. Schema slot_group datalist builder -------------------------
		// Populates the free-text datalist (#fkm-slot-group-list) used when the
		// type is "slot". Only slot_groups from schema.slots rows are listed --
		// class-defined slot_groups are excluded per spec.
		const rebuildSchemaSlotGroupList = (schemaId, preselect) => {
			const groups = new Set();
			const sh = slotDH.hot;
			for (let r = 0; r < sh.countSourceRows(); r++) {
				if (sh.getSourceDataAtCell(r, slotDH.slot_type_column)   !== 'slot')   continue;
				if (sh.getSourceDataAtCell(r, slotDH.schema_name_column) !== schemaId) continue;
				const sg = sh.getSourceDataAtCell(r, slotDH.slot_group_column);
				if (sg) groups.add(sg);
			}
			const $dl = $('#fkm-slot-group-list').empty();
			for (const sg of [...groups].sort()) $dl.append($('<option>').val(sg));
			if (preselect != null) $('#fkm-slot-group-new').val(preselect);
		};

		// Populates the free-text datalist (#fkm-slot-group-list) with slot_group
		// values that already appear among a class's slot_usage + attribute rows.
		// Used for class-level slot add mode so the user can pick an existing
		// section name or type a new one freely.
		const rebuildClassSlotGroupList = (schemaId, classId, preselect) => {
			const groups = new Set();
			if (classId) {
				for (let r = 0; r < hot.countSourceRows(); r++) {
					const type = hot.getSourceDataAtCell(r, dh.slot_type_column);
					if (type !== 'slot_usage' && type !== 'attribute') continue;
					if (hot.getSourceDataAtCell(r, dh.schema_name_column) !== schemaId) continue;
					if (hot.getSourceDataAtCell(r, dh.slot_class_id_column) !== classId) continue;
					const sg = hot.getSourceDataAtCell(r, dh.slot_group_column);
					if (sg) groups.add(sg);
				}
			}
			const $dl = $('#fkm-slot-group-list').empty();
			for (const sg of [...groups].sort()) $dl.append($('<option>').val(sg));
			if (preselect != null) $('#fkm-slot-group-new').val(preselect);
		};

		// -- 4b. Field ID datalist builder (slot names from selected schema) --
		const rebuildFieldIdDatalist = (schemaId) => {
			const $dl = $('#fkm-name-list').empty();
			const sh = slotDH.hot;
			for (let r = 0; r < sh.countSourceRows(); r++) {
				if (sh.getSourceDataAtCell(r, slotDH.slot_type_column) !== 'slot') continue;
				if (sh.getSourceDataAtCell(r, slotDH.schema_name_column) !== schemaId) continue;
				const name = sh.getSourceDataAtCell(r, slotDH.slot_name_column);
				if (name) $dl.append($('<option>').val(name));
			}
		};

		// Populates the strict picklist (#fkm-name-select) used when adding a
		// slot_usage row -- the Field ID must be an existing schema slot name.
		const rebuildFieldIdSelect = (schemaId) => {
			const $sel = $('#fkm-name-select').empty();
			$sel.append($('<option>').val('').text('-- select a schema field --'));
			const slots = [];
			const sh = slotDH.hot;
			for (let r = 0; r < sh.countSourceRows(); r++) {
				if (sh.getSourceDataAtCell(r, slotDH.slot_type_column) !== 'slot') continue;
				if (sh.getSourceDataAtCell(r, slotDH.schema_name_column) !== schemaId) continue;
				const name = sh.getSourceDataAtCell(r, slotDH.slot_name_column);
				if (!name) continue;
				const rank  = Number(sh.getSourceDataAtCell(r, slotDH.slot_rank_column)) || Infinity;
				const group = sh.getSourceDataAtCell(r, slotDH.slot_group_column) || '';
				slots.push({ name, rank, group });
			}
			slots.sort((a, b) => a.rank - b.rank);
			const groupOrder = [];
			const grouped = Object.create(null);
			for (const slot of slots) {
				if (!(slot.group in grouped)) {
					grouped[slot.group] = [];
					groupOrder.push(slot.group);
				}
				grouped[slot.group].push(slot.name);
			}
			if (grouped['']) {
				for (const name of grouped['']) {
					$sel.append($('<option>').val(name).text(name));
				}
			}
			for (const g of groupOrder) {
				if (!g) continue;
				const $grp = $('<optgroup>').attr('label', g);
				for (const name of grouped[g]) {
					$grp.append($('<option>').val(name).text(name));
				}
				$sel.append($grp);
			}
		};

		// -- 5. Show/hide "Change type" row and update labels ------------------
		// In Add mode the row is hidden; the #fkm-field-type dropdown drives the
		// slot type instead.  In Edit mode a single checkbox lets the user convert
		// the current field between slot_usage and attribute.  Schema slots (type=slot)
		// cannot be changed here, so the row is hidden for them too.
		// derivRowInit tracks whether #fkm-also-derive-row has been shown for the
		// current modal invocation; resets when type changes away from 'slot'.
		let derivRowInit = false;
		const updateSlotTypeRow = () => {
			$('#fkm-info').hide();  // Reset info/warn messages; re-shown below if needed.
		$('#fkm-warn').hide();
		$('#fkm-type-expert-note').hide();
			const classId  = $('#fkm-class-id').val();
			const fieldId  = $('#fkm-name').val().trim();
			const schemaId = $('#fkm-schema-id').val();

			// Section is always editable: schema.slots entries can have a slot_group,
			// and slot_usage may legitimately set a different slot_group than the base slot.
			$('#fkm-slot-group').prop('disabled', false);
			// Reset Save button; may be re-disabled below for non-expert schema slot edit.
			$('#fkm-confirm-btn').prop('disabled', false);
			// Reset field inputs; non-expert gates below may re-disable specific fields.
			$('#fkm-name').prop('disabled', false);
			$('#fkm-title').prop('disabled', false);

			// Mark the Table label required (yellow + bold) when the effective type
			// requires a class (slot_usage or attribute); plain when type is schema slot.
			const isAddMode = visualRow === null;
			const effectiveType = isAddMode
				? ($('#fkm-field-type').val() || 'slot_usage')
				: initSlotType;
			const tableRequired = effectiveType !== 'slot';
			$('#fkm-class-id-label').css({
				background:    tableRequired ? '#fff3cd' : '',
				'font-weight': tableRequired ? 'bold'    : '',
			});

			// In Add mode the "Change type" row is never needed -- hide and return early.
			// Also show/hide the Table row: schema slots don't belong to a class.
			if (isAddMode) {
				const $tableRow = $('#fkm-class-id').closest('tr');
				const sid = $('#fkm-schema-id').val();
				if (effectiveType === 'slot') {
					$tableRow.hide();
					$('#fkm-class-id').val(''); // clear so classId is not written on confirm
					// Field ID: free-text input -- new schema slot names are allowed.
					$('#fkm-name-select').hide();
					$('#fkm-name').show();
					// Section: free-text + schema slot_group datalist.
					// Pre-fill from context row (initSlotGroup) when available.
					rebuildSchemaSlotGroupList(sid, initSlotGroup || null);
					$('#fkm-slot-group').hide();
					$('#fkm-slot-group-new').show();
					// Warn non-expert users they cannot save a schema slot without expert mode.
					if (!this.context.expert_user) {
						$('#fkm-error').hide().text('');
						$('#fkm-type-expert-note').show();
						$('#fkm-name').prop('disabled', true);
						$('#fkm-title').prop('disabled', true);
						$('#fkm-slot-group-new').prop('disabled', true);
						$('#fkm-confirm-btn').prop('disabled', true);
					} else {
						$('#fkm-error').hide().text('');
					}
					// "Also create derived field" row -- add mode + schema slot only.
					if (isAddMode) {
						const hasDerivableClasses = rebuildAlsoDeriveClassDropdown(sid);
						$('#fkm-also-derive-row').show();
						if (!hasDerivableClasses) {
							// No tables in this schema yet -- disable checkbox, dropdown, and explain.
							$('#fkm-also-derive').prop('checked', false).prop('disabled', true);
							$('#fkm-also-derive-class').show().val('').prop('disabled', true);
							$('#fkm-also-derive-note').show();
							derivRowInit = true; // suppress reset-on-first-show
						} else {
							$('#fkm-also-derive-note').hide();
							const cbDisabled = !this.context.expert_user;
							$('#fkm-also-derive').prop('disabled', cbDisabled);
							// On first appearance reset the checkbox; keep state on subsequent calls.
							if (!derivRowInit) {
								$('#fkm-also-derive').prop('checked', false);
								$('#fkm-also-derive-class').show().val('').prop('disabled', true);
								derivRowInit = true;
							} else {
								const cbChecked = $('#fkm-also-derive').is(':checked');
								$('#fkm-also-derive-class').show().prop('disabled', cbDisabled || !cbChecked);
								if (!cbChecked) $('#fkm-also-derive-class').val('');
							}
						}
					} else {
						// Edit mode: "Also create derived field" is not applicable.
						$('#fkm-also-derive-row').hide();
						$('#fkm-also-derive').prop('checked', false);
						$('#fkm-also-derive-class').hide().val('');
						$('#fkm-also-derive-note').hide();
						derivRowInit = false;
					}
				} else {
					// Clear any expert-mode warning when switching to a class-level type.
					// Hide "Also create derived field" - only valid for schema slot type.
					$('#fkm-also-derive-row').hide();
					$('#fkm-also-derive').prop('checked', false);
					$('#fkm-also-derive-class').hide().val('');
					$('#fkm-also-derive-note').hide();
					derivRowInit = false;
					$('#fkm-error').hide().text('');
					$tableRow.show();
					const cid = $('#fkm-class-id').val();
					if (effectiveType === 'slot_usage') {
						// Field ID: strict picklist -- slot_usage must reference an existing schema slot.
						// Preserve the current selection across updateSlotTypeRow calls so that
						// side-effects (class change, etc.) do not reset what the user picked.
						const prevSelected = $('#fkm-name-select').val();
						rebuildFieldIdSelect(sid);
						if (prevSelected) $('#fkm-name-select').val(prevSelected);
						$('#fkm-name').hide();
						$('#fkm-name-select').show();
					} else {
						// attribute: free-text input -- attribute names are independent.
						$('#fkm-name-select').hide();
						$('#fkm-name').show();
					}
					// Section: free-text + class slot_group datalist.
					// Pre-fill from context row (initSlotGroup) when available.
					rebuildClassSlotGroupList(sid, cid, initSlotGroup || null);
					$('#fkm-slot-group').hide();
					$('#fkm-slot-group-new').show().prop('disabled', false).val(initSlotGroup || '');
					// For slot_usage: if the selected schema slot has a title or slot_group,
					// pre-fill those fields and lock them -- the class slot inherits these values.
					if (effectiveType === 'slot_usage' && slotDH.slotDefinitionIndex) {
						const selectedSlot = $('#fkm-name-select').val() || '';
						if (selectedSlot) {
							const defPhysRow = slotDH.slotDefinitionIndex.get(`${sid}\0${selectedSlot}`);
							if (defPhysRow !== undefined) {
								const baseTitle     = slotDH.hot.getSourceDataAtCell(defPhysRow, slotDH.slot_title_column);
								const baseSlotGroup = slotDH.hot.getSourceDataAtCell(defPhysRow, slotDH.slot_group_column);
								if (baseTitle) {
									$('#fkm-title').val(baseTitle).prop('disabled', true);
								}
								if (baseSlotGroup) {
									$('#fkm-slot-group-new').val(baseSlotGroup).prop('disabled', true);
								}
							}
						} else {
							// No slot selected -- clear any previously pre-filled title.
							$('#fkm-title').val('');
						}
					}
				}
				return;
			}

			// Default for edit mode: hide "Also create derived field".
			// The schema-slot branch below will conditionally re-show it.
			$('#fkm-also-derive-row').hide();
			$('#fkm-also-derive').prop('checked', false);
			$('#fkm-also-derive-class').hide().val('');
			$('#fkm-also-derive-note').hide();
			derivRowInit = false;

			// Edit mode always uses the text input for Field ID.
			$('#fkm-name-select').hide();
			$('#fkm-name').show();

			// --- Edit mode below ---
			// Schema slots (no class or initSlotType==='slot') cannot be re-typed here.
			if (!classId || initSlotType === 'slot') {
				// Hide the Table row -- schema slots are not scoped to a class.
				$('#fkm-class-id').closest('tr').hide();
				// Section: show free-text + datalist (same as add-mode schema slot).
				rebuildSchemaSlotGroupList(schemaId, initSlotGroup || null);
				$('#fkm-slot-group').hide();
				$('#fkm-slot-group-new').show().prop('disabled', false);
				// Info area: (a) rename-cascade count when Field ID is changing,
				// (b) list of classes this schema slot appears in as a derived slot.
				{
					const infoLines = [];
					if (visualRow !== null && initName && initSlotType === 'slot' && fieldId && fieldId !== initName) {
						const affected = hot.getSourceData().filter(r =>
							r[dh.slot_type_column]   === 'slot_usage' &&
							r[dh.schema_name_column] === initSchemaId &&
							r[dh.slot_name_column]   === initName
						).length;
						if (affected > 0) {
							infoLines.push(
								`Note: Renaming will also update ${affected} inherited field reference${affected !== 1 ? 's' : ''}.`
							);
						}
					}
					if (fieldId) {
						const derivedIn = [];
						for (const r of hot.getSourceData()) {
							if (r[dh.slot_type_column]   !== 'slot_usage') continue;
							if (r[dh.schema_name_column] !== schemaId)     continue;
							if (r[dh.slot_name_column]   !== fieldId)      continue;
							const cn = r[dh.slot_class_id_column];
							if (cn && !derivedIn.includes(cn)) derivedIn.push(cn);
						}
						if (derivedIn.length) {
							infoLines.push(
								this.context.applyDhTerms('Appears as a derived {{slot}} in: ') + derivedIn.join(', ')
							);
						}
					}
					if (infoLines.length) $('#fkm-info').show().text(infoLines.join('\n'));
				}
				// "Also create derived field" -- show in edit mode only when no derived
				// slot_usage already exists for this schema slot in the same schema.
				if (fieldId) {
					const hasDerived = hot.getSourceData().some(r =>
						r[dh.slot_type_column]   === 'slot_usage' &&
						r[dh.schema_name_column] === schemaId &&
						r[dh.slot_name_column]   === fieldId
					);
					if (!hasDerived) {
						const hasDerivableClasses = rebuildAlsoDeriveClassDropdown(schemaId);
						$('#fkm-also-derive-row').show();
						if (!hasDerivableClasses) {
							$('#fkm-also-derive').prop('checked', false).prop('disabled', true);
							$('#fkm-also-derive-note').show();
							derivRowInit = true;
						} else {
							$('#fkm-also-derive').prop('disabled', !this.context.expert_user);
							if (!derivRowInit) {
								$('#fkm-also-derive').prop('checked', false);
								derivRowInit = true;
							} else if (!$('#fkm-also-derive').is(':checked')) {
								$('#fkm-also-derive-class').hide();
							}
						}
					}
				}
				// Expert gate: disable Save and all inputs -- schema slot fields are
				// read-only for non-expert users.
				if (!this.context.expert_user) {
					$('#fkm-confirm-btn').prop('disabled', true);
					$('#fkm-name').prop('disabled', true);
					$('#fkm-title').prop('disabled', true);
					$('#fkm-slot-group-new').prop('disabled', true);
				}
				return;
			}
			if (!fieldId) {
				return;
			}

			const fieldInLibrary = slotDH.slotDefinitionIndex
				? slotDH.slotDefinitionIndex.has(`${schemaId}\0${fieldId}`)
				: false;

			// Pre-fill Title from the base slot when the field is already in the library
			// and the user hasn't typed a title yet.
			if (fieldInLibrary && !$('#fkm-title').val().trim() && slotDH.slotDefinitionIndex) {
				const defPhysRow = slotDH.slotDefinitionIndex.get(`${schemaId}\0${fieldId}`);
				if (defPhysRow !== undefined) {
					const baseTitle = slotDH.hot.getSourceDataAtCell(defPhysRow, slotDH.slot_title_column);
					if (baseTitle) $('#fkm-title').val(baseTitle);
				}
			}

			// Set up Section control based on field type (type changes use the dedicated Change Type dialog).
			if (initSlotType === 'slot_usage') {
				$('#fkm-slot-group-new').hide();
				$('#fkm-slot-group').show();
			} else {
				rebuildClassSlotGroupList(schemaId, classId, initSlotGroup || null);
				$('#fkm-slot-group').hide();
				$('#fkm-slot-group-new').show().prop('disabled', false);
			}

			// Non-expert gate: for slot_usage edit mode, disable fields that are
			// linked to the base schema slot so they cannot be changed accidentally.
			// Field ID is always locked (renaming propagates to the schema library).
			// Title and Section are locked only when the slot_usage holds the same
			// value as the base slot (i.e. it is an explicit copy of the inherited value).
			if (!this.context.expert_user && visualRow !== null && initSlotType === 'slot_usage') {
				$('#fkm-name').prop('disabled', true);
				const lockedFields = ['Field ID'];
				if (fieldInLibrary && slotDH.slotDefinitionIndex) {
					const _emptyFkm  = (v) => v === null || v === undefined || v === '';
					const defPhysRow = slotDH.slotDefinitionIndex.get(`${schemaId}\0${fieldId}`);
					if (defPhysRow !== undefined) {
						const baseTitle     = slotDH.hot.getSourceDataAtCell(defPhysRow, slotDH.slot_title_column);
						const baseSlotGroup = slotDH.hot.getSourceDataAtCell(defPhysRow, slotDH.slot_group_column);
						if (!_emptyFkm(baseTitle) && initTitle === baseTitle) {
							$('#fkm-title').prop('disabled', true);
							lockedFields.push('Title');
						}
						if (!_emptyFkm(baseSlotGroup) && initSlotGroup === baseSlotGroup) {
							$('#fkm-slot-group').prop('disabled', true);
							$('#fkm-slot-group-new').prop('disabled', true);
							lockedFields.push('Section');
						}
					}
				}
				const locked = lockedFields.join(', ');
				$('#fkm-info').show().html(
					this.context.applyDhTerms(
						`<strong>${locked}</strong> are read-only in normal user mode because they ` +
						'are linked to a {{schema slot}}. Enable <strong>Expert User</strong> mode ' +
						'via Settings menu to edit these fields.'
					)
				);
			}
		};

		// -- 6. Initial population and change wiring --------------------------
		rebuildClassDropdown(initSchemaId, initClassId);
		rebuildSlotGroupDropdown(initSchemaId, initClassId, initSlotGroup);
		rebuildFieldIdDatalist(initSchemaId);
		$('#fkm-name').val(initName);
		$('#fkm-title').val(initTitle);
		// Type dropdown: shows current type in Edit mode (read-only); in Add mode
		// the user picks the desired type before saving.
		$('#fkm-field-type').val(initSlotType || 'slot_usage');
		// If the selected type option is disabled (no tables in schema), fall back
		// to 'slot' so the dropdown is not stuck on an unselectable option.
		if ($('#fkm-field-type option:selected').prop('disabled')) {
			$('#fkm-field-type').val('slot');
		}
		$('#fkm-field-type').prop('disabled', visualRow !== null);
		updateSlotTypeRow();

		// Detach old handlers to avoid stacking across multiple modal opens.
		$('#fkm-schema-id').off('change.fkm').on('change.fkm', function() {
			const sid = $(this).val();
			const hasClasses = rebuildClassDropdown(sid, '');
			rebuildSlotGroupDropdown(sid, '', '');
			rebuildFieldIdDatalist(sid);
			rebuildFieldIdSelect(sid);
			// If the schema has no tables, the table-field type options are now
			// disabled; reset to 'slot' so the dropdown isn't on a disabled option.
			if (!hasClasses && ['slot_usage', 'attribute'].includes($('#fkm-field-type').val())) {
				$('#fkm-field-type').val('slot');
			}
			updateSlotTypeRow();
		});
		$('#fkm-class-id').off('change.fkm').on('change.fkm', function() {
			const cid = $(this).val();
			const sid = $('#fkm-schema-id').val();
			// Restore the original section when the user navigates back to the original table.
			const preselect = (cid === initClassId) ? initSlotGroup : '';
			rebuildSlotGroupDropdown(sid, cid, preselect);
			updateSlotTypeRow();
		});
		$('#fkm-name').off('input.fkm').on('input.fkm', () => updateSlotTypeRow());
		$('#fkm-name-select').off('change.fkm').on('change.fkm', () => updateSlotTypeRow());
		$('#fkm-field-type').off('change.fkm').on('change.fkm', () => updateSlotTypeRow());

		// Section text input: show all datalist options immediately on focus regardless
		// of current value.  Datalist normally filters to matches of the input text, so
		// clearing on focus lets the user see every available section at a glance.
		// The saved value is restored on blur when the user focused then clicked away
		// without making a selection.
		let _fkmSectionSaved = '';
		$('#fkm-slot-group-new')
			.off('focus.fkm input.fkm change.fkm blur.fkm')
			.on('focus.fkm', function () {
				_fkmSectionSaved = this.value;
				this._fkmInteracted = false;
				this.value = '';
			})
			.on('input.fkm change.fkm', function () {
				this._fkmInteracted = true;
			})
			.on('blur.fkm', function () {
				if (!this._fkmInteracted && this.value === '') {
					this.value = _fkmSectionSaved;
				}
			});

		$('#fkm-also-derive').off('change.fkm').on('change.fkm', () => {
			if ($('#fkm-also-derive').is(':checked')) {
				rebuildAlsoDeriveClassDropdown($('#fkm-schema-id').val());
				$('#fkm-also-derive-class').prop('disabled', false);
			} else {
				$('#fkm-also-derive-class').prop('disabled', true).val('');
			}
		});

		// -- 7. Open the modal -------------------------------------------------
		const $modal = $('#field-key-modal');
		$('#field-key-modal-title').text(
			visualRow !== null
				? this.context.applyDhTerms('Edit {{Slot}}') + (initName ? ': ' + initName : '')
				: this.context.applyDhTerms('Add {{Slot}}')
		);
		$('#fkm-field-id-label').text(this.context.applyDhTerms('{{Slot name}}'));
		// Header description -- the "Required" badge is kept as HTML; the SR text follows.
		$('#fkm-header-desc').html(
			'<span style="background:#fff3cd;color:#333;padding:1px 4px">Required</span> ' +
			'fields are highlighted.'
		);
		// Type dropdown option labels -- update to match active terminology.
		// All three options are always visible; expert mode is enforced at save time.
		$('#fkm-field-type option[value="slot"]').text(this.context.applyDhTerms('{{schema slot}}')).prop('disabled', false).css('display', '');
		$('#fkm-field-type option[value="slot_usage"]').text(this.context.applyDhTerms('{{class slot}}'));
		$('#fkm-field-type option[value="attribute"]').text(this.context.applyDhTerms('{{class attribute}}'));
		$('#fkm-schema-id-desc').text(this.context.applyDhTerms('The schema this {{slot}} belongs to.'));
		$('#fkm-class-id-label').text(this.context.applyDhTerms('{{Class}}'));
		$('#fkm-slot-group-label').text(this.context.applyDhTerms('{{Section}}'));
		$('#fkm-also-derive-label').text(this.context.applyDhTerms('Also create {{class slot}} in'));
	$('#fkm-also-derive-note').text(this.context.applyDhTerms('No {{classes}} are defined in this schema yet. Add a {{class}} first.'));
	$('#fkm-type-expert-note').html(
		'<strong>Expert user mode is required</strong> ' + this.context.applyDhTerms(
			'to add a {{schema slot}}. Enable it via Settings menu → "Toggle expert user mode".')
	);
		$('#fkm-slot-group-desc').text(this.context.applyDhTerms(
			'Optional display {{slot group}} for this {{slot}}.'
		));
		$('#fkm-class-id-desc').text(
			this.context.applyDhTerms('Select a {{class}} that {{slot}} will appear in.')
		);
		$('#fkm-field-type-desc').html([
			this.context.applyDhTerms('{{schema slot}}: located in the {{schema slots}} list.'),
			this.context.applyDhTerms('{{class slot}}: located in a {{class}} field list, derived from a {{schema slot}}.'),
			this.context.applyDhTerms('{{class attribute}}: a {{slot}} in a {{class\'s}} custom field list, not connected to a {{schema slot}}.'),
		].map(s => '- ' + s).join('<br>'));
		// Re-apply expert warning if the dialog opens for a schema slot as a non-expert.
		// updateSlotTypeRow() set it earlier but the label/desc init above clears it
		// for add mode when initSlotType is '' (e.g. type auto-falls-back to 'slot'
		// because the schema has no classes yet).
		const _openAsSlot = initSlotType === 'slot' ||
			(visualRow === null && $('#fkm-field-type').val() === 'slot');
		if (_openAsSlot && !this.context.expert_user) {
			$('#fkm-error').hide().text('');
			$('#fkm-warn').show().html(
				'<strong>Expert user mode is required</strong> ' + this.context.applyDhTerms(
					visualRow !== null
						? 'to edit a {{schema slot}}. Enable it via Settings menu → "Toggle expert user mode".'
						: 'to add a {{schema slot}}. Enable it via Settings menu → "Toggle expert user mode".'
				)
			);
		} else {
			$('#fkm-warn').hide();
			$('#fkm-error').hide().text('');
		}
		// Scrolls vRow to the vertical centre of the HOT viewport (best-effort).
		const scrollToCenter = (h, vRow) => {
			const wrapper = h.rootElement?.querySelector('.dhg-scroll');
			const rowH    = (wrapper && h.getRowHeight(vRow)) || 23;
			const halfVis = wrapper ? Math.floor(wrapper.clientHeight / rowH / 2) : 8;
			h.scrollViewportTo(Math.max(0, vRow - halfVis), 0);
		};
		// Physical row to select+scroll to after modal closes; set in confirm handler.
		// Using physical (not visual) row means it survives any re-sort done during
		// the confirm handler before the modal hides.
		let _pendingSelectPhys = null;
		let _pendingSelectHot = null;
		// After modal fully closes: clear stale insertion context, then select and
		// scroll to the new/edited field so the user can see where it landed.
		$modal.off('hidden.bs.modal.fkm').one('hidden.bs.modal.fkm', () => {
			dh._insertCtx = null;
			if (_pendingSelectPhys !== null) {
				const _selHot = _pendingSelectHot ?? hot;
				const vr = _selHot.toVisualRow(_pendingSelectPhys);
				if (vr !== null && vr !== -1) {
					_selHot.selectCell(vr, 0);
					scrollToCenter(_selHot, vr);
				}
				_pendingSelectPhys = null;
				_pendingSelectHot  = null;
			}
		});
		$modal.modal('show');

		// -- 8. Confirm handler -----------------------------------------------
		$('#fkm-confirm-btn').off('click.fkm').on('click.fkm', () => {
			// Consume the right-click insertion context immediately (prevents stale reuse).
			const _insertCtx = dh._insertCtx ?? null;
			dh._insertCtx    = null;
			const schemaId  = $('#fkm-schema-id').val();
			const classId   = $('#fkm-class-id').val();
			const fieldId   = $('#fkm-name-select').is(':visible')
				? ($('#fkm-name-select').val() || '')
				: $('#fkm-name').val().trim();
			const title     = $('#fkm-title').val().trim();

			// Validate required fields.
			if (!schemaId) {
				$('#fkm-error').show().text('Schema ID is required.');
				return;
			}
			if (!fieldId || !/^[a-z][a-z0-9_]*$/.test(fieldId)) {
				$('#fkm-error').show().text('Field ID is required and must use lowercase snake_case (e.g. my_field_name).');
				return;
			}

			// Derive slot_type.
			// Add mode: use the Type dropdown (#fkm-field-type).
			// Edit mode: type is unchanged (use the dedicated Change Type dialog instead).
			const slot_type = (visualRow === null)
				? ($('#fkm-field-type').val() || 'slot_usage')
				: (classId ? initSlotType : 'slot');

			const fieldInLibrary = slotDH.slotDefinitionIndex
				? slotDH.slotDefinitionIndex.has(`${schemaId}\0${fieldId}`)
				: false;

			// Read slot_group from whichever input is currently visible.
			// Add mode (schema or class slot) uses #fkm-slot-group-new (text+datalist).
			// Edit mode class slots use #fkm-slot-group (select).
			const slotGroup = $('#fkm-slot-group-new').is(':visible')
				? $('#fkm-slot-group-new').val().trim()
				: ($('#fkm-slot-group').val() || '');

			// Schema slot creation requires expert user mode.
			if (slot_type === 'slot' && visualRow === null && !this.context.expert_user) {
				$('#fkm-error').hide().text('');
				$('#fkm-warn').show().html(
					'<strong>Expert user mode is required</strong> ' + this.context.applyDhTerms(
						'to add a {{schema slot}}. Enable it via Settings menu → "Toggle expert user mode".')
				);
				return;
			}

			// Table (class) is required for slot_usage and attribute in add mode.
			if (visualRow === null && slot_type !== 'slot' && !classId) {
				$('#fkm-error').show().text(
					this.context.applyDhTerms('A {{class}} must be selected for this field type.')
				);
				return;
			}

			// When adding a new schema-level slot (type = slot), the Field ID must not
			// already exist in this schema's slot library.
			if (slot_type === 'slot' && visualRow === null && fieldInLibrary) {
				$('#fkm-error').show().text(`Field ID "${fieldId}" already exists as a schema field in this schema. Choose a different name.`);
				return;
			}

			// When "Also create derived field" is checked a table must be chosen,
			// and the derived slot_usage must not already exist in that table.
			if (slot_type === 'slot' && $('#fkm-also-derive').is(':checked')) {
				const deriveClassId = $('#fkm-also-derive-class').val();
				if (!deriveClassId) {
					$('#fkm-error').show().text('Select a table for the derived field.');
					return;
				}
				const srcDataPre = hot.getSourceData();
				const dupDerived = srcDataPre.some(r =>
					r[dh.slot_type_column]     === 'slot_usage' &&
					r[dh.schema_name_column]   === schemaId     &&
					r[dh.slot_class_id_column] === deriveClassId &&
					r[dh.slot_name_column]     === fieldId
				);
				if (dupDerived) {
					$('#fkm-error').show().text(`A derived field "${fieldId}" already exists in table "${deriveClassId}".`);
					return;
				}
			}

			// When adding a slot_usage row, the Field ID must already exist as a schema
			// slot -- slot_usage inherits from a base schema slot by definition.
			// If the base slot is missing, block and guide the user.
			if (slot_type === 'slot_usage' && visualRow === null && !fieldInLibrary) {
				const expertHint = this.context.expert_user
					? this.context.applyDhTerms('Switch the Type to "{{schema slot}}" to create it first, then add this {{class slot}} afterwards.')
					: this.context.applyDhTerms('Enable expert user mode (Settings menu) to create the {{schema slot}} first, or choose "{{class attribute}}" type instead -- it does not require a {{schema slot}}.');
				$('#fkm-error').show().text(
					this.context.applyDhTerms(`Field ID "${fieldId}" does not exist as a {{schema slot}} in this {{schema}}. `) + expertHint
				);
				return;
			}

			// When adding a slot_usage row (type = slot_usage), the Field ID + Class
			// combination must not already exist in this schema.
			if (slot_type === 'slot_usage' && visualRow === null && classId) {
				const srcData = classDH.hot.getSourceData();
				const duplicate = srcData.some(r =>
					r[classDH.slot_type_column]     === 'slot_usage' &&
					r[classDH.schema_name_column]   === schemaId    &&
					r[classDH.slot_class_id_column] === classId     &&
					r[classDH.slot_name_column]     === fieldId
				);
				if (duplicate) {
					$('#fkm-error').show().text(`Field "${fieldId}" already exists in table "${classId}". Choose a different Field ID or table.`);
					return;
				}
			}
			// When adding a class attribute (type = attribute), the Field ID + Class
			// combination must not already exist among this class's attributes.
			if (slot_type === 'attribute' && visualRow === null && classId) {
				const srcData = classDH.hot.getSourceData();
				const duplicate = srcData.some(r =>
					r[classDH.slot_type_column]     === 'attribute' &&
					r[classDH.schema_name_column]   === schemaId    &&
					r[classDH.slot_class_id_column] === classId     &&
					r[classDH.slot_name_column]     === fieldId
				);
				if (duplicate) {
					$('#fkm-error').show().text(`Field "${fieldId}" already exists as a custom field in table "${classId}". Choose a different Field ID.`);
					return;
				}
			}

			// Edit mode: when the Field ID is being renamed, check for collisions
			// in the same scope (schema slots, class slot_usage, or class attributes).
			if (visualRow !== null && fieldId !== initName) {
				const editPhysRow = hot.toPhysicalRow(visualRow);
				const srcData     = hot.getSourceData();
				let collisionMsg  = null;

				if (slot_type === 'slot') {
					// fieldId !== initName so any hit in the index is a different slot.
					if (slotDH.slotDefinitionIndex && slotDH.slotDefinitionIndex.has(`${schemaId}\0${fieldId}`))
						collisionMsg = `Field ID "${fieldId}" already exists as a schema field in this schema.`;
				} else {
					// slot_usage or attribute: must not duplicate within the same class.
					const duplicate = srcData.some((r, physIdx) =>
						physIdx !== editPhysRow                    &&
						r[dh.slot_type_column]     === slot_type  &&
						r[dh.schema_name_column]   === schemaId   &&
						r[dh.slot_class_id_column] === classId    &&
						r[dh.slot_name_column]     === fieldId
					);
					if (duplicate) {
						const scope = slot_type === 'slot_usage' ? 'table field' : 'custom field';
						collisionMsg = `Field "${fieldId}" already exists as a ${scope} in table "${classId}".`;
					}
				}

				if (collisionMsg) {
					$('#fkm-error').show().text(collisionMsg);
					return;
				}
			}

			// Build [[row, col, value], ...] for setDataAtCell.
			// omitTitle: skip title when it has already been written to the base slot
			// so the slot_usage row inherits it rather than overriding it explicitly.
			const buildCells = (row, omitTitle = false, dhRef = dh) => {
				const cells = [
					[row, dhRef.slot_type_column,   slot_type],
					[row, dhRef.schema_name_column, schemaId],
					[row, dhRef.slot_name_column,   fieldId],
				];
				if (classId)             cells.push([row, dhRef.slot_class_id_column, classId]);
				cells.push([row, dhRef.slot_group_column, slotGroup]); // always write -- empty clears existing value
				if (title && !omitTitle) cells.push([row, dhRef.slot_title_column,    title]);
				return cells;
			};

			// Append one row at the end; returns its visual index.
			const appendOne = (src) => {
				const n = hot.countRows();
				if (n === 0) {
					hot.alter('insert_row_above', 0, 1, src);
				} else {
					hot.alter('insert_row_below', n - 1, 1, src);
				}
				return hot.countRows() - 1;
			};

			// Append one row at the end of the ClassSlot DH; returns its visual index.
			const appendClassOne = (src) => {
				const cHot = classDH.hot;
				const n = cHot.countRows();
				if (n === 0) {
					cHot.alter('insert_row_above', 0, 1, src);
				} else {
					cHot.alter('insert_row_below', n - 1, 1, src);
				}
				return cHot.countRows() - 1;
			};

			if (visualRow === null) {
				if (slot_type === 'slot') {
					// Schema-level slots always live in the Slot DH regardless of which
					// DH opened the modal (Slot primary panel or ClassSlot lower panel).
					// sHot is an alias for slotDH.hot so the code is correct whether
					// dh === slotDH (Slot primary) or dh === classDH (ClassSlot lower).
					const sHot    = slotDH.hot;
					// Rank-aware insertion for schema-level slots.
					// Find all existing schema slots for this schema, sorted by rank.
					const srcData   = sHot.getSourceData();
					const rankCol   = slotDH.slot_rank_column;
					const schemaSlots = [];
					for (let physIdx = 0; physIdx < srcData.length; physIdx++) {
						const r = srcData[physIdx];
						if (r[slotDH.slot_type_column] !== 'slot')     continue;
						if (r[slotDH.schema_name_column] !== schemaId) continue;
						const rank = typeof r[rankCol] === 'number' ? r[rankCol] : Infinity;
						schemaSlots.push({
							physIdx,
							rank,
							slot_group: r[slotDH.slot_group_column] || '',
							title: (r[slotDH.slot_title_column] || r[slotDH.slot_name_column] || '').toLowerCase(),
						});
					}
					schemaSlots.sort((a, b) =>
						a.rank === Infinity ? 1 : b.rank === Infinity ? -1 : a.rank - b.rank
					);

					const maxRank = schemaSlots.reduce(
						(m, s) => (Number.isFinite(s.rank) ? Math.max(m, s.rank) : m), 0
					);
					let newRank;

					if (slotGroup) {
						const groupSlots = schemaSlots.filter(s => s.slot_group === slotGroup);
						// If triggered by right-click insert and the saved section matches the
						// context row's section, honour the specific rank position.
						// Note: _insertCtx.preFillRow is a visual row in dh.hot (which may be
						// ClassSlot when FKM opened from lower panel); if the row is not found
						// in sHot the context is silently ignored and the fallback rank is used.
						let _usedCtx = false;
						if (_insertCtx && _insertCtx.preFillRow !== null) {
							const _ctxPhys = sHot.toPhysicalRow(_insertCtx.preFillRow);
							if (_ctxPhys !== null) {
								const _ctxGroup  = sHot.getSourceDataAtCell(_ctxPhys, slotDH.slot_group_column)  || '';
								const _ctxSchema = sHot.getSourceDataAtCell(_ctxPhys, slotDH.schema_name_column) || '';
								if (_ctxGroup === slotGroup && _ctxSchema === schemaId) {
									if (_insertCtx.isAboveFirst) {
										const _fr = groupSlots.length > 0 ? groupSlots[0].rank : maxRank + 1;
										newRank = Number.isFinite(_fr) ? _fr : maxRank + 1;
									} else {
										const _ce = schemaSlots.find(s => s.physIdx === _ctxPhys);
										newRank = _ce && Number.isFinite(_ce.rank)
											? _ce.rank + 1
											: (groupSlots.length > 0 ? groupSlots[groupSlots.length - 1].rank + 1 : maxRank + 1);
									}
									_usedCtx = true;
								}
							}
						}
						if (!_usedCtx) {
							newRank = groupSlots.length > 0
								? groupSlots[groupSlots.length - 1].rank + 1
								: maxRank + 1; // new slot_group → append at end
						}
					} else {
						// No slot_group: insert alphabetically by title among ungrouped slots.
						const ungrouped  = schemaSlots.filter(s => !s.slot_group);
						const newTitle   = (title || fieldId).toLowerCase();
						const before     = ungrouped.find(s => s.title > newTitle);
						if (before) {
							newRank = before.rank; // will shift this and later slots up
						} else if (ungrouped.length > 0) {
							newRank = ungrouped[ungrouped.length - 1].rank + 1;
						} else {
							newRank = maxRank + 1; // no ungrouped slots -- append
						}
					}

					// Shift all schema slots whose rank >= newRank up by 1.
					const rankShifts = [];
					for (const s of schemaSlots) {
						if (Number.isFinite(s.rank) && s.rank >= newRank) {
							const vRow = sHot.toVisualRow(s.physIdx);
							if (vRow !== null && vRow !== -1)
								rankShifts.push([vRow, rankCol, s.rank + 1]);
						}
					}
					if (rankShifts.length) sHot.setDataAtCell(rankShifts, 'field_key_modal');

					// Append the new slot row to slotDH.hot and write its key cells + rank.
					const n = sHot.countRows();
					if (n === 0) sHot.alter('insert_row_above', 0, 1, 'field_key_modal');
					else sHot.alter('insert_row_below', n - 1, 1, 'field_key_modal');
					const targetRow = sHot.countRows() - 1;
					const cells     = buildCells(targetRow, false, slotDH);
					cells.push([targetRow, rankCol, newRank]);
					sHot.setDataAtCell(cells, 'field_key_modal');
					// Update slotDefinitionIndex so a subsequent FKM open in the same
					// session finds the new slot when validating slot_usage Field IDs.
					this.buildSlotDefinitionIndex(slotDH);

					// -- Also create derived field (slot_usage) ----------------------------------
					// Derived slot_usage rows always live in the ClassSlot DH.
					// Insert the derived slot_usage before sorting so a single sort
					// positions both the schema slot and the derived row correctly.
					let _physD = null;
					if ($('#fkm-also-derive').is(':checked')) {
						const deriveClassId = $('#fkm-also-derive-class').val();
						if (deriveClassId) {
							const rankColD    = classDH.slot_rank_column;
							const srcDataD    = classDH.hot.getSourceData();
							const classSlotsD = [];
							for (let pi = 0; pi < srcDataD.length; pi++) {
								const rd = srcDataD[pi];
								const td = rd[classDH.slot_type_column];
								if (td !== 'slot_usage' && td !== 'attribute') continue;
								if (rd[classDH.schema_name_column]   !== schemaId)      continue;
								if (rd[classDH.slot_class_id_column] !== deriveClassId) continue;
								const rankD = typeof rd[rankColD] === 'number' ? rd[rankColD] : Infinity;
								classSlotsD.push({ physIdx: pi, rank: rankD, slot_group: rd[classDH.slot_group_column] || '' });
							}
							classSlotsD.sort((a, b) => a.rank === Infinity ? 1 : b.rank === Infinity ? -1 : a.rank - b.rank);
							const maxRankD  = classSlotsD.reduce((m, s) => Number.isFinite(s.rank) ? Math.max(m, s.rank) : m, 0);
							let newRankD;
							if (slotGroup) {
								const grpD = classSlotsD.filter(s => s.slot_group === slotGroup);
								newRankD = grpD.length > 0 ? grpD[grpD.length - 1].rank + 1 : maxRankD + 1;
							} else {
								const ungroupedD = classSlotsD.filter(s => !s.slot_group);
								newRankD = ungroupedD.length > 0 ? ungroupedD[ungroupedD.length - 1].rank + 1 : maxRankD + 1;
							}
							// Shift existing class slots with rank >= newRankD.
							const shiftD = [];
							for (const s of classSlotsD) {
								if (Number.isFinite(s.rank) && s.rank >= newRankD) {
									const vrd = classDH.hot.toVisualRow(s.physIdx);
									if (vrd !== null && vrd !== -1) shiftD.push([vrd, rankColD, s.rank + 1]);
								}
							}
							if (shiftD.length) classDH.hot.setDataAtCell(shiftD, 'field_key_modal');
							// Append the derived slot_usage row (title omitted - inherits from base slot).
							const deriveRow = appendClassOne('field_key_modal');
							_physD = classDH.hot.toPhysicalRow(deriveRow);
							classDH.hot.setDataAtCell([
								[deriveRow, classDH.slot_type_column,     'slot_usage'],
								[deriveRow, classDH.schema_name_column,   schemaId],
								[deriveRow, classDH.slot_name_column,     fieldId],
								[deriveRow, classDH.slot_class_id_column, deriveClassId],
								[deriveRow, classDH.slot_group_column,    slotGroup],
								[deriveRow, rankColD,                     newRankD],
							], 'field_key_modal');
						}
					}

					// Re-sort the Slot DH so the new schema slot lands at its rank position.
					const _physA = sHot.toPhysicalRow(targetRow);
					const _sortA = sHot.getPlugin('multiColumnSorting');
					if (_sortA) {
						const _cfgA = _sortA.getSortConfig();
						_sortA.sort(_cfgA.length ? _cfgA : slotDH.defaultMultiColumnSortConfig);
					} else { sHot.render(); }
					// If a derived class slot was also created, re-sort the ClassSlot DH.
					if (_physD !== null) {
						const _sortD = classDH.hot.getPlugin('multiColumnSorting');
						if (_sortD) {
							const _cfgD = _sortD.getSortConfig();
							_sortD.sort(_cfgD.length ? _cfgD : classDH.defaultMultiColumnSortConfig);
						} else { classDH.hot.render(); }
					}
					// Select the derived field if one was created, otherwise the schema slot.
					// Selection fires after the modal closes (see hidden.bs.modal.fkm handler).
					_pendingSelectPhys = _physD ?? _physA;
					_pendingSelectHot  = _physD !== null ? classDH.hot : sHot;

				} else {
					// Rank-aware insertion for class-level slots (slot_usage / attribute).
					// Collect ALL existing class slots (both slot_usage and attribute) because
					// they share the same rank space within a class.  Collecting only the new
					// slot's type would miss the other type's ranks, causing rank conflicts and
					// placing the new row in the wrong section after re-sort.
					const rankCol    = classDH.slot_rank_column;
					const srcData2   = classDH.hot.getSourceData();
					const classSlots = [];
					for (let physIdx = 0; physIdx < srcData2.length; physIdx++) {
						const r  = srcData2[physIdx];
						const t2 = r[classDH.slot_type_column];
						if (t2 !== 'slot_usage' && t2 !== 'attribute') continue;
						if (r[classDH.schema_name_column]   !== schemaId)   continue;
						if (r[classDH.slot_class_id_column] !== classId)    continue;
						const rank = typeof r[rankCol] === 'number' ? r[rankCol] : Infinity;
						classSlots.push({
							physIdx,
							rank,
							slot_group: r[classDH.slot_group_column] || '',
							title: (r[classDH.slot_title_column] || r[classDH.slot_name_column] || '').toLowerCase(),
						});
					}
					classSlots.sort((a, b) =>
						a.rank === Infinity ? 1 : b.rank === Infinity ? -1 : a.rank - b.rank
					);

					const maxRankC = classSlots.reduce(
						(m, s) => (Number.isFinite(s.rank) ? Math.max(m, s.rank) : m), 0
					);
					let newRankC;

					if (slotGroup) {
						const groupSlots = classSlots.filter(s => s.slot_group === slotGroup);
						// If triggered by right-click insert and the saved section matches the
						// context row's section and class, honour the specific rank position.
						let _usedCtxC = false;
						if (_insertCtx && _insertCtx.preFillRow !== null) {
							const _ctxPhys = classDH.hot.toPhysicalRow(_insertCtx.preFillRow);
							if (_ctxPhys !== null) {
								const _ctxGroup   = classDH.hot.getSourceDataAtCell(_ctxPhys, classDH.slot_group_column)    || '';
								const _ctxSchema  = classDH.hot.getSourceDataAtCell(_ctxPhys, classDH.schema_name_column)   || '';
								const _ctxClassId = classDH.hot.getSourceDataAtCell(_ctxPhys, classDH.slot_class_id_column) || '';
								if (_ctxGroup === slotGroup && _ctxSchema === schemaId && _ctxClassId === classId) {
									if (_insertCtx.isAboveFirst) {
										const _fr = groupSlots.length > 0 ? groupSlots[0].rank : maxRankC + 1;
										newRankC = Number.isFinite(_fr) ? _fr : maxRankC + 1;
									} else {
										const _ce = classSlots.find(s => s.physIdx === _ctxPhys);
										newRankC = _ce && Number.isFinite(_ce.rank)
											? _ce.rank + 1
											: (groupSlots.length > 0 ? groupSlots[groupSlots.length - 1].rank + 1 : maxRankC + 1);
									}
									_usedCtxC = true;
								}
							}
						}
						if (!_usedCtxC) {
							newRankC = groupSlots.length > 0
								? groupSlots[groupSlots.length - 1].rank + 1
								: maxRankC + 1; // new slot_group → append at end
						}
					} else {
						// No slot_group: insert alphabetically by title among ungrouped slots.
						const ungroupedC = classSlots.filter(s => !s.slot_group);
						const newTitleC  = (title || fieldId).toLowerCase();
						const beforeC    = ungroupedC.find(s => s.title > newTitleC);
						if (beforeC) {
							newRankC = beforeC.rank;
						} else if (ungroupedC.length > 0) {
							newRankC = ungroupedC[ungroupedC.length - 1].rank + 1;
						} else {
							newRankC = maxRankC + 1;
						}
					}

					// Shift all class slots whose rank >= newRankC up by 1.
					const rankShiftsC = [];
					for (const s of classSlots) {
						if (Number.isFinite(s.rank) && s.rank >= newRankC) {
							const vRow = classDH.hot.toVisualRow(s.physIdx);
							if (vRow !== null && vRow !== -1)
								rankShiftsC.push([vRow, rankCol, s.rank + 1]);
						}
					}
					if (rankShiftsC.length) classDH.hot.setDataAtCell(rankShiftsC, 'field_key_modal');

					// Case C: slot_usage for a field not yet in the library →
					// auto-insert a base schema slot row first, then the slot_usage row.
					if (slot_type === 'slot_usage' && !fieldInLibrary) {
						const baseRow = appendOne('field_key_modal');
						const baseCells = [
							[baseRow, dh.slot_type_column,   'slot'],
							[baseRow, dh.schema_name_column, schemaId],
							[baseRow, dh.slot_name_column,   fieldId],
						];
						// Copy title to the base slot so the slot_usage row inherits it.
						if (title) baseCells.push([baseRow, dh.slot_title_column, title]);
						hot.setDataAtCell(baseCells, 'field_key_modal');
					}

					const targetRow = appendClassOne('field_key_modal');
					// Capture physical row now; visual index will change after re-sort.
					const _physB    = classDH.hot.toPhysicalRow(targetRow);
					// Omit title from the slot_usage row when it was written to the base
					// slot above -- the slot_usage will inherit it (shown as 'inherited').
					const omitTitle = slot_type === 'slot_usage' && !fieldInLibrary;
					const cells2    = buildCells(targetRow, omitTitle, classDH);
					cells2.push([targetRow, rankCol, newRankC]);
					classDH.hot.setDataAtCell(cells2, 'field_key_modal');

					// When adding a slot_usage for a field already in the library, copy all
					// inherited attribute values from the base slot into the new row.
					// Columns specific to a particular class (rank, slot_group) are skipped.
					if (slot_type === 'slot_usage' && fieldInLibrary && slotDH.slotDefinitionIndex) {
						const defPhysRow = slotDH.slotDefinitionIndex.get(`${schemaId}\0${fieldId}`);
						if (defPhysRow !== undefined) {
							const _empty = (v) => v === null || v === undefined || v === '';
							const SKIP_COLS = new Set([
								classDH.schema_name_column,
								classDH.slot_class_id_column,
								classDH.slot_type_column,
								classDH.slot_name_column,
								classDH.slot_group_column,
								classDH.slot_name_to_column['rank'],
							]);
							// Cross-HOT column map: ClassSlot col idx → Slot col idx.
							const dhToSlotCol = {};
							for (const [sn, ci] of Object.entries(classDH.slot_name_to_column || {})) {
								const slotCi = slotDH.slot_name_to_column?.[sn];
								if (slotCi !== undefined) dhToSlotCol[ci] = slotCi;
							}
							const newPhysRow = classDH.hot.toPhysicalRow(targetRow);
							const toCopy = [];
							for (let col = 0; col < classDH.hot.countCols(); col++) {
								if (SKIP_COLS.has(col)) continue;
								if (!_empty(classDH.hot.getSourceDataAtCell(newPhysRow, col))) continue;
								const slotCol = dhToSlotCol[col];
								if (slotCol === undefined) continue;
								const baseVal = slotDH.hot.getSourceDataAtCell(defPhysRow, slotCol);
								if (!_empty(baseVal)) toCopy.push([targetRow, col, baseVal]);
							}
							if (toCopy.length) classDH.hot.setDataAtCell(toCopy, 'field_key_modal');
						}
					}

					// Re-sort so the new field moves to its rank-ordered position within the section.
					const _sortB = classDH.hot.getPlugin('multiColumnSorting');
					if (_sortB) {
						const _cfgB = _sortB.getSortConfig();
						_sortB.sort(_cfgB.length ? _cfgB : classDH.defaultMultiColumnSortConfig);
					} else { classDH.hot.render(); }
					// Select the new row after the modal closes.
					_pendingSelectPhys = _physB;
					_pendingSelectHot  = classDH.hot;
				} // end else (slot_usage / attribute add mode)
			} else {
				// Editing an existing row.
				const physRow = hot.toPhysicalRow(visualRow);
				// Schedule scroll+select to fire after modal closes (survives any re-sort).
				_pendingSelectPhys = physRow;

				if (slot_type === 'slot') {
					// Schema slot edit: expert gate + cascade name/slot_group to slot_usage rows.
					if (!this.context.expert_user) {
						$('#fkm-error').hide().text('');
						$('#fkm-warn').show().html(
							'<strong>Expert user mode is required</strong> ' + this.context.applyDhTerms(
								'to edit a {{schema slot}}. Enable it via Settings menu → "Toggle expert user mode".')
						);
						return;
					}
					hot.setDataAtCell(buildCells(visualRow), 'field_key_modal');
					// Cascade name and/or slot_group to every slot_usage row for this slot.
					// slot_usage rows live in classDH.hot (not hot/Slot DH).
					const nameChanged  = fieldId   !== initName;
					const groupChanged = slotGroup !== initSlotGroup;
					if (nameChanged || groupChanged) {
						const cascadeCells = [];
						const cHot    = classDH.hot;
						const srcData = cHot.getSourceData();
						for (let physIdx = 0; physIdx < srcData.length; physIdx++) {
							const r = srcData[physIdx];
							if (r[classDH.slot_type_column]   !== 'slot_usage') continue;
							if (r[classDH.schema_name_column] !== schemaId)     continue;
							if (r[classDH.slot_name_column]   !== initName)     continue;
							const vRow = cHot.toVisualRow(physIdx);
							if (vRow === null || vRow === -1) continue;
							if (nameChanged)  cascadeCells.push([vRow, classDH.slot_name_column,  fieldId]);
							if (groupChanged) cascadeCells.push([vRow, classDH.slot_group_column, slotGroup]);
						}
						if (cascadeCells.length) cHot.setDataAtCell(cascadeCells, 'field_key_modal');
					}

					// Re-rank: when slot_group changes, reposition this schema slot to the end
					// of the target section and reassign sequential ranks to all schema slots.
					if (groupChanged) {
						const rankColS = dh.slot_rank_column;
						const srcDataS = hot.getSourceData();

						// Collect all schema slots for this schema.
						const allSchemaSlots = [];
						for (let pi = 0; pi < srcDataS.length; pi++) {
							const r = srcDataS[pi];
							if (r[dh.slot_type_column]   !== 'slot')   continue;
							if (r[dh.schema_name_column] !== schemaId) continue;
							const rank = typeof r[rankColS] === 'number' ? r[rankColS] : Infinity;
							allSchemaSlots.push({ pi, rank, slot_group: r[dh.slot_group_column] || '' });
						}

						// Sort by current rank (unranked rows sort to end).
						allSchemaSlots.sort((a, b) =>
							a.rank === Infinity ? 1 : b.rank === Infinity ? -1 : a.rank - b.rank
						);

						// Remove the edited slot; find insertion point after last slot in target group.
						const withoutEditedS = allSchemaSlots.filter(s => s.pi !== physRow);
						let insertIdxS = withoutEditedS.length; // default: append at end
						for (let i = withoutEditedS.length - 1; i >= 0; i--) {
							if (withoutEditedS[i].slot_group === slotGroup) { insertIdxS = i + 1; break; }
						}

						// Rebuild ordered list with edited slot at its new position.
						const newOrderS = [
							...withoutEditedS.slice(0, insertIdxS),
							{ pi: physRow },
							...withoutEditedS.slice(insertIdxS),
						];

						// Assign sequential ranks (1-based) to every schema slot.
						const rankCellsS = [];
						for (let i = 0; i < newOrderS.length; i++) {
							const { pi } = newOrderS[i];
							const vr = pi === physRow ? visualRow : hot.toVisualRow(pi);
							if (vr !== null && vr !== -1) rankCellsS.push([vr, rankColS, i + 1]);
						}
						if (rankCellsS.length) hot.setDataAtCell(rankCellsS, 'field_key_modal');
						// Re-sort so rows move to their new rank positions, then navigate to the slot.
						const sortPluginS = hot.getPlugin('multiColumnSorting');
						if (sortPluginS) {
							const curCfgS = sortPluginS.getSortConfig();
							sortPluginS.sort(curCfgS.length ? curCfgS : dh.defaultMultiColumnSortConfig);
						} else {
							hot.render();
						}
					}
				} else {
					// Class slot (slot_usage / attribute) edit.

					// Attribute → slot_usage: a matching schema slot must already exist.
					if (initSlotType === 'attribute' && slot_type === 'slot_usage' && !fieldInLibrary) {
						$('#fkm-error').show().text(
							this.context.applyDhTerms(
								`Field ID "${fieldId}" has no matching {{schema slot}} in this {{schema}}. ` +
								'Create a {{schema slot}} with this name first (expert user mode required), then convert this field.'
							)
						);
						return;
					}

					// Expert gate: block non-expert users from renaming a slot_usage Field ID
					// -- renaming propagates to the schema library and requires expert mode.
					if (!this.context.expert_user && slot_type === 'slot_usage' && fieldId !== initName) {
						$('#fkm-error').show().text(
							this.context.applyDhTerms(
								'Expert user mode is required to rename a linked {{schema slot}}. ' +
								'Enable it via Settings menu → “Toggle expert user mode”.'
							)
						);
						return;
					}

					// Expert gate: block non-expert users from changing a slot_usage title
					// that is currently an explicit copy of the base schema slot's title --
					// mirrors the beforeChange hook's inheritance guard for direct cell edits.
					if (!this.context.expert_user && slot_type === 'slot_usage' &&
							title !== initTitle && fieldInLibrary && slotDH.slotDefinitionIndex) {
						const defPhysRow = slotDH.slotDefinitionIndex.get(`${schemaId}\0${fieldId}`);
						if (defPhysRow !== undefined) {
							const _emptyFkm = (v) => v === null || v === undefined || v === '';
							const baseTitle = slotDH.hot.getSourceDataAtCell(defPhysRow, slotDH.slot_title_column);
							if (!_emptyFkm(baseTitle) && initTitle === baseTitle) {
								$('#fkm-error').show().text(
									this.context.applyDhTerms(
										`The <strong>${fieldId}</strong> {{slot}} <strong>title</strong> is linked to a {{schema slot}} by the same name which supplies a value to this {{slot}}. ` +
										'To edit linked {{slots}}, you must enable <strong>Expert User</strong> mode. ' +
										'Enable it via Settings menu → “Toggle expert user mode”.'
									)
								);
								return;
							}
						}
					}

					// Re-rank: when slot_group changes within the same class, reposition this
					// slot to the end of the target section and reassign sequential ranks to
					// all class slots (attribute + slot_usage share the same rank space).
					// This applies to all field types (attribute, slot_usage) regardless of
					// expert mode, since the user explicitly chose the new section via the FKM.
					//
					// IMPORTANT: HOT 15.x defers setDataAtCell writes via setImmediate, so the
					// actual datamap.set() runs in a future event-loop tick.  If sort() is called
					// synchronously after setDataAtCell, the deferred write fires after the sort
					// and uses the POST-sort visual→physical mapping, writing to the wrong row.
					// Fix: for the section-change path (which calls sort()), write directly via
					// setSourceDataAtCell (immediate), then fire afterChange manually before sort.
					if (slotGroup !== initSlotGroup && classId === initClassId) {
						const rankCol3 = dh.slot_rank_column;
						const srcData3 = hot.getSourceData();

						// Capture old values for afterChange notification, then write immediately.
						const fkmChanges = buildCells(visualRow).map(([vr, col, val]) => [
							vr, col, hot.getSourceDataAtCell(physRow, col), val,
						]);
						for (const [, col, , val] of fkmChanges) {
							hot.setSourceDataAtCell(physRow, col, val);
						}

						// Collect ALL class slots (attribute + slot_usage) for this schema + class.
						const allClassSlots = [];
						for (let pi = 0; pi < srcData3.length; pi++) {
							const r = srcData3[pi];
							if (r[dh.schema_name_column]   !== schemaId) continue;
							if (r[dh.slot_class_id_column] !== classId)  continue;
							const t = r[dh.slot_type_column];
							if (t !== 'slot_usage' && t !== 'attribute') continue;
							const rank = typeof r[rankCol3] === 'number' ? r[rankCol3] : Infinity;
							allClassSlots.push({ pi, rank, slot_group: r[dh.slot_group_column] || '' });
						}

						// Sort by current rank (unranked rows sort to end).
						allClassSlots.sort((a, b) =>
							a.rank === Infinity ? 1 : b.rank === Infinity ? -1 : a.rank - b.rank
						);

						// Remove the edited slot; find insertion point after last slot in target group.
						const withoutEdited = allClassSlots.filter(s => s.pi !== physRow);
						let insertIdx = withoutEdited.length; // default: append at end
						for (let i = withoutEdited.length - 1; i >= 0; i--) {
							if (withoutEdited[i].slot_group === slotGroup) { insertIdx = i + 1; break; }
						}

						// Rebuild ordered list with edited slot at its new position.
						const newOrder = [
							...withoutEdited.slice(0, insertIdx),
							{ pi: physRow },
							...withoutEdited.slice(insertIdx),
						];

						// Assign sequential ranks (1-based) directly by physical row.
						for (let i = 0; i < newOrder.length; i++) {
							hot.setSourceDataAtCell(newOrder[i].pi, rankCol3, i + 1);
						}

						// Fire afterChange so hooks (markDirty, refreshMenusForTab) run with the
						// pre-sort visual→physical mapping, before sort() changes it.
						hot.runHooks('afterChange', fkmChanges, 'field_key_modal');

						// Re-sort so rows move to their new rank positions, then navigate to the slot.
						const sortPlugin3 = hot.getPlugin('multiColumnSorting');
						if (sortPlugin3) {
							const curCfg3 = sortPlugin3.getSortConfig();
							sortPlugin3.sort(curCfg3.length ? curCfg3 : dh.defaultMultiColumnSortConfig);
						} else {
							hot.render();
						}
					} else {
						// No section change: use setDataAtCell normally (no sort follows, so the
						// deferred write lands on the correct physical row).
						hot.setDataAtCell(buildCells(visualRow), 'field_key_modal');
					}

					// Attribute → slot_usage with existing base slot: copy base slot values into
					// empty or conflicting cells of the converted row so inherited values are applied.
					if (initSlotType === 'attribute' && slot_type === 'slot_usage' &&
							fieldInLibrary && slotDH.slotDefinitionIndex) {
						const defPhysRow = slotDH.slotDefinitionIndex.get(`${schemaId}\0${fieldId}`);
						if (defPhysRow !== undefined) {
							const _empty2 = (v) => v === null || v === undefined || v === '';
							const SKIP_COLS2 = new Set([
								dh.schema_name_column, dh.slot_class_id_column,
								dh.slot_type_column,   dh.slot_name_column,
								dh.slot_name_to_column?.['rank'],
							]);
							// Cross-HOT column map: ClassSlot col idx → Slot col idx.
							const dhToSlotCol2 = {};
							for (const [sn, ci] of Object.entries(dh.slot_name_to_column || {})) {
								const slotCi = slotDH.slot_name_to_column?.[sn];
								if (slotCi !== undefined) dhToSlotCol2[ci] = slotCi;
							}
							// Block 1 (slot_group change re-rank) may have called sortPlugin3.sort(),
							// changing the visual↔physical mapping.  Recompute the visual row for
							// physRow so we write to the correct row even after that re-sort.
							const copyVR = hot.toVisualRow(physRow) ?? visualRow;
							const toCopy = [];
							for (let col = 0; col < hot.countCols(); col++) {
								if (SKIP_COLS2.has(col)) continue;
								const slotCol2 = dhToSlotCol2[col];
								if (slotCol2 === undefined) continue;
								const baseVal = slotDH.hot.getSourceDataAtCell(defPhysRow, slotCol2);
								if (_empty2(baseVal)) continue;            // nothing to inherit
								const attrVal = hot.getSourceDataAtCell(physRow, col);
								// Copy base value if attribute cell is empty OR conflicts with inherited value.
								if (_empty2(attrVal) || String(attrVal) !== String(baseVal)) {
									toCopy.push([copyVR, col, baseVal]);
								}
							}
							if (toCopy.length) hot.setDataAtCell(toCopy, 'field_key_modal');
						}
					}

					// Re-rank after attribute → slot_usage conversion, but only when the
					// copy-base-values block above actually changed the slot_group -- meaning
					// the slot needs to be repositioned in the new section.  If the section
					// is unchanged, the slot keeps its existing rank.
					if (initSlotType === 'attribute' && slot_type === 'slot_usage') {
						const rankCol4  = dh.slot_rank_column;
						const effGroup4 = hot.getSourceDataAtCell(physRow, dh.slot_group_column) || '';
						const srcData4  = hot.getSourceData();

						// Section unchanged -- copy-base-values block did not move the slot;
						// skip re-positioning so the rank stays as-is.
						if (effGroup4 !== slotGroup) {

						// Collect ALL class slots (attribute + slot_usage) for this schema + class.
						const allSlots4 = [];
						for (let pi = 0; pi < srcData4.length; pi++) {
							const r = srcData4[pi];
							if (r[dh.schema_name_column]   !== schemaId) continue;
							if (r[dh.slot_class_id_column] !== classId)  continue;
							const t = r[dh.slot_type_column];
							if (t !== 'slot_usage' && t !== 'attribute') continue;
							const rank = typeof r[rankCol4] === 'number' ? r[rankCol4] : Infinity;
							allSlots4.push({ pi, rank, slot_group: r[dh.slot_group_column] || '' });
						}

						// Sort by current rank (unranked rows sort to end).
						allSlots4.sort((a, b) =>
							a.rank === Infinity ? 1 : b.rank === Infinity ? -1 : a.rank - b.rank
						);

						// Remove the edited slot; find insertion point after last slot in effective group.
						const without4  = allSlots4.filter(s => s.pi !== physRow);
						let insertIdx4  = without4.length; // default: append at end
						for (let i = without4.length - 1; i >= 0; i--) {
							if (without4[i].slot_group === effGroup4) { insertIdx4 = i + 1; break; }
						}

						// Rebuild ordered list with the converted slot at its new position.
						const newOrder4  = [
							...without4.slice(0, insertIdx4),
							{ pi: physRow },
							...without4.slice(insertIdx4),
						];

						// Assign sequential ranks (1-based) to every class slot.
						const rankCells4 = [];
						for (let i = 0; i < newOrder4.length; i++) {
							const { pi } = newOrder4[i];
							// Use hot.toVisualRow(pi) for all rows -- visualRow may be stale
							// after Block 1's sortPlugin3.sort() changed the visual↔physical mapping.
							const vr = hot.toVisualRow(pi);
							if (vr !== null && vr !== -1) rankCells4.push([vr, rankCol4, i + 1]);
						}
						if (rankCells4.length) hot.setDataAtCell(rankCells4, 'field_key_modal');

						// Re-sort so rows move to their new rank positions, then navigate to the slot.
						const sortPlugin4 = hot.getPlugin('multiColumnSorting');
						if (sortPlugin4) {
							const curCfg4 = sortPlugin4.getSortConfig();
							sortPlugin4.sort(curCfg4.length ? curCfg4 : dh.defaultMultiColumnSortConfig);
						} else {
							hot.render();
						}
						} // end if (effGroup4 !== slotGroup)
					}

				}
			}

			$modal.modal('hide');
		});
	}


	// The opposite of loadSchemaYAML!
	/**
	 * Builds the YAML string for the currently selected schema row.
	 * Returns { schema_name, yaml_string } or null if no schema is named/selected.
	 */
	_buildSchemaYaml(schema_name = null) {
		const dh_schema = this.context.dhs.Schema;
		let schema_focus_row;
		if (!schema_name) {
			schema_focus_row = dh_schema.current_selection[0];
			schema_name = dh_schema.hot.getDataAtCell(schema_focus_row, 0);
		} else {
			const name_col = dh_schema.slot_name_to_column['name'];
			schema_focus_row = -1;
			for (let r = 0; r < dh_schema.hot.countSourceRows(); r++) {
				if (dh_schema.hot.getSourceDataAtCell(r, name_col) === schema_name) {
					schema_focus_row = dh_schema.hot.toVisualRow(r);
					break;
				}
			}
		}
		if (!schema_name) return null;

		/** Provide defaults here in ordered object prototype so that saved object
		 * is consistent.  At class and slot level ordered object prototypes are
		 * also used, but empty values are cleared out at bottom of save script.
		 */
		let new_schema = new Map([
			['id', ''],
			['name', ''],
			['title', ''],
			['description', ''],
			['version', ''],
			['in_language', 'en'],
			['default_prefix', ''],
			['imports', ['linkml:types']],
			['prefixes', {}],
			// 'annotations' placeholder ensures it appears between 'prefixes' and 'classes'
			// in the saved YAML; deleted below if nothing is written to it.
			['annotations', {}],
			['classes', new Map()],
			['slots', new Map()],
			['enums', {}],
			['types', {
				token: {
					name: 'token',
					typeof: 'string',
					description: 'Equivalent to an xs:token. A string that has all whitespace trimmed off of beginning and end, and all internal whitespace segments reduced to single spaces. Whitespace includes #x9 (tab), #xA (linefeed), and #xD (carriage return).',
					base: 'str',
					uri: 'xsd:token'
				},
				WhitespaceMinimizedString: {
					name: 'WhitespaceMinimizedString',
					typeof: 'string',
					description: 'Equivalent to an xs:token. Name is preserved here for backward compatibility.',
					base: 'str',
					uri: 'xsd:token'
				},
				Provenance: {
					name: 'Provenance',
					typeof: 'string',
					description: 'A field containing a DataHarmonizer versioning marker. It is issued by DataHarmonizer when validation is applied to a given row of data.',
					base: 'str',
					uri: 'xsd:token'
				}   
			}],
			['settings', {}],
			['extensions', {}]
		]);

		// A loaded schema keeps its own types, text included.  Schema Builder's
		// built-in types above are added only where a slot uses one it lacks.
		const loaded_types = this._loadedSchemaTypes[schema_name];
		let builtin_types = null;
		if (loaded_types) {
			builtin_types = new_schema.get('types');
			new_schema.set('types', structuredClone(loaded_types));
		}

		// loop-local variable: the root class name captured from the Schema record.
		let schema_root_class = '';
		// Extensions other than locales, from the Extension tab (see case 'Extension').
		const other_extensions = {};

		// Loop through loaded DH schema and all its dependent child tabs.
		let components = ['Schema', ... Object.keys(this.context.relations['Schema'].child)];
		// Slot (schema-level) must be written before ClassSlot: it populates new_schema.slots
		// with base slot definitions that the slot_usage dedup logic (further down) looks up.
		// injectDynamicClasses appends ClassSlot after all existing classes, so it may
		// come after Slot in the FK-derived child order -- reorder here if needed.
		{
			const _slotIdx = components.indexOf('Slot');
			const _csIdx   = components.indexOf('ClassSlot');
			if (_slotIdx > _csIdx && _slotIdx !== -1 && _csIdx !== -1) {
				components.splice(_slotIdx, 1);
				components.splice(_csIdx, 0, 'Slot');
			}
		}
		for (let [, tab_name] of components.entries()) {
			// For Schema, key slot is 'name'; for all other tables it is 
			// 'schema_id' which has a foreign key relationship to schema
			let schema_key_slot = (tab_name === 'Schema') ? 'name' : 'schema_id';
			let rows = this.context.crudFindAllRowsByKeyVals(tab_name, {[schema_key_slot]: schema_name})
			let dependent_dh = this.context.dhs[tab_name];

			// Sort rows within each tab so the YAML output reflects user-assigned field order.
			// Slot (schema-level): sort by rank, then slot name.
			// ClassSlot (class-scoped): sort by class_id first, then by rank and
			// slot name within each class. Blank ranks sort last, equal to each
			// other, so the saved order never depends on the grid's row order.
			if (tab_name === 'Slot' || tab_name === 'ClassSlot') {
				const _rankCol  = dependent_dh.slot_rank_column;
				const _nameCol  = dependent_dh.slot_name_to_column['name'];
				const _classCol = tab_name === 'ClassSlot' ? dependent_dh.slot_class_id_column : undefined;
				const _hot      = dependent_dh.hot;
				const cell = (row, col) => (col === undefined ? '' : _hot.getSourceDataAtCell(row, col));
				rows.sort((a, b) => {
					const cA = String(cell(a, _classCol) ?? '');
					const cB = String(cell(b, _classCol) ?? '');
					if (cA !== cB) return cA < cB ? -1 : 1;
					return compareRankThenName(
						cell(a, _rankCol), cell(a, _nameCol),
						cell(b, _rankCol), cell(b, _nameCol)
					);
				});
			}

			// Schema | Prefix | Class | UniqueKey | Slot | Annotation | Enum | PermissibleValue | Setting | Extension
			for (let dep_row of rows) {
				// Convert row slots into an object for easier reference.
				let record = {};
				for (let [dep_col, dep_slot] of Object.entries(dependent_dh.slots)) {
					// 'row_update' attribute may avoid triggering grid events
					let value = dependent_dh.hot.getSourceDataAtCell(dep_row, dep_col);
					if (value !== undefined && value !== null && value !== '') { //.length > 0 // took out !!value - was skipping numbers.
						// YAML: Quotes need to be stripped from boolean, Integer and decimal values
						// Expect that this datatype is the first any_of range item.        
						// ALL multiselect values are converted to appropriate array or
						// key/value pairs as detailed below.
						record[dep_slot.name] = setJSON(value, dep_slot.datatype);
					}
				}

				// Do appropriate constructions per schema component
				let target_obj = null;
				switch (tab_name) {
					case 'Schema':
						//console.log("SCHEMA",tab_name, {... record})
						this.copyAttributes(tab_name, record, new_schema,
							['id','name','title','description','version','in_language','default_prefix']);
						schema_root_class = record.root_class || '';

						// TODO Ensure each Schema.locales entry exists under Container.extensions.locales...

						break;

					case 'Prefix':
						new_schema.get('prefixes')[record.prefix] = record.reference;
						break;

					case 'Class': // Added in order
						target_obj = this.getClass(new_schema, record.name);
						// ALL MULTISELECT MULTIVALUED_DELIMITER ('|') delimited fields get converted back into lists.
						if (record.see_also)
								record.see_also = this.getArrayFromDelimited(record.see_also);

						this.copyAttributes(tab_name, record, target_obj,
							['name','title','description','version','class_uri','is_a','see_also']
						);

						// Pass through any rules that were present in the originally loaded
						// schema.  The Rule tab is a placeholder (no editable columns), so
						// rules can never be authored or modified through the Schema Builder UI.
						// Re-injecting the stashed array here prevents silent data loss on save.
						{
							const savedRules = this._loadedSchemaRules?.[schema_name]?.[record.name];
							if (savedRules?.length) {
								target_obj.set('rules', savedRules);
							}
						}

						break;

					case 'UniqueKey': {
						let class_record = this.getClass(new_schema, record.class_id);
						if (!class_record.get('unique_keys'))
							 class_record.set('unique_keys', {});

						// Build with description before unique_key_slots for deterministic
						// save order: description is set first (if present), then
						// unique_key_slots, then any remaining attributes.
						if (!record.unique_key_slots) {
							console.warn(`Skipping UniqueKey row "${record.name}": missing unique_key_slots`);
							break;
						}
						target_obj = class_record.get('unique_keys')[record.name] = {};
						this.copyAttributes(tab_name, record, target_obj, ['description']);
						target_obj.unique_key_slots = record.unique_key_slots.split(MULTIVALUED_DELIMITER);
						this.copyAttributes(tab_name, record, target_obj, ['notes']);
						break;
					}

					case 'ClassSlotList':
						// ClassSlotList is a derived view of slot_usage; it is not saved to YAML.
						// class.slots is intentionally omitted: slot_usage is the comprehensive
						// source of which schema-level slots a class uses.
						break;

					case 'Slot':
						// Slot holds schema-level slot definitions (slot_type always 'slot').
						// Fall through: same handler processes both Slot and ClassSlot rows, using
						// slot_type to route to schema.slots, class.slot_usage, or class.attributes.
						// falls through
					case 'ClassSlot':
						if (record.name) {

							let slot_name = record.name;
							let su_class_obj = null;
							if (['slot_usage','attribute'].includes(record.slot_type)) {
								if (!record.class_id) {
									console.warn(`Skipping ${record.slot_type} row "${slot_name}": missing class_id`);
									break;
								}
								su_class_obj = this.getClass(new_schema, record.class_id);
							}
							switch (record.slot_type) {

								// slot_usage and attribute cases are connected to a class
								// An Annotation row (a foreign_key, say) can reach this
								// slot_usage or attribute first and leave an entry with only
								// its annotations; lay it over a full one so the rank and
								// key order are kept.
								case 'slot_usage': {
									su_class_obj.get('slots').push(slot_name);
									const usage = su_class_obj.get('slot_usage');
									const fresh = this.makeSlotLike(
										slot_name,
										record.rank > 0 ? record.rank : Object.keys(usage).length + (usage[slot_name] ? 0 : 1)
									);
									target_obj = usage[slot_name] = usage[slot_name] ? Object.assign(fresh, usage[slot_name]) : fresh;
									break;
								}

								case 'attribute': {
									// See https://linkml.io/linkml/intro/tutorial02.html for Container objects.
									// plural attributes
									const attrs = su_class_obj.get('attributes');
									const fresh = this.makeSlotLike(
										slot_name,
										record.rank > 0 ? record.rank : Object.keys(attrs).length + (attrs[slot_name] ? 0 : 1)
									);
									target_obj = attrs[slot_name] = attrs[slot_name] ? Object.assign(fresh, attrs[slot_name]) : fresh;
									break;
								}

								// Defined as a Schema slot in case where slot_type is empty:
								case 'slot':
								default: 
									target_obj = this.getSlot(new_schema, slot_name);
									//target_obj = new_schema.get('slots')[slot_name] ??= {name: slot_name};
									break;
							}

							let ranges = record.range?.split(MULTIVALUED_DELIMITER) || [];
							if (ranges.length > 1) {
								record.any_of = ranges.map((x) => ({ range: x }));
								record.range = '';
								// Move min/max into the numeric any_of entry (nested pattern)
								const numericEntry = record.any_of.find((e) => this.schema.types?.[e.range]);
								if (numericEntry) {
									if (record.minimum_value != null) { numericEntry.minimum_value = record.minimum_value; delete record.minimum_value; }
									if (record.maximum_value != null) { numericEntry.maximum_value = record.maximum_value; delete record.maximum_value; }
								}
							};

							if (record.aliases)
								record.aliases = this.getArrayFromDelimited(record.aliases);
							if (record.todos)
								record.todos = this.getArrayFromDelimited(record.todos);
							if (record.exact_mappings)
								record.exact_mappings = this.getArrayFromDelimited(record.exact_mappings);
							if (record.comments)
								record.comments = this.getArrayFromDelimited(record.comments);
							if (record.examples)
								record.examples = this.getArrayFromDelimited(record.examples, 'value');
							// Simplifying https://linkml.io/linkml-model/latest/docs/UnitOfMeasure/ to just ucum_unit.
							if (record.unit)
								record.unit = {ucum_code: record.unit};
							if (record.structured_pattern) {
								//const reg_string = record.structured_pattern;
								//console.log('structure', reg_string)
								record.structured_pattern = {
									'syntax': record.structured_pattern,
									'partial_match': false,
									'interpolated': true
								};
							}     
							// For slot_usage rows, strip any field values that were inherited
							// from the base schema slot at load time so only true overrides are
							// written to YAML.  Base-slot rows are processed first (slots precede
							// classes in the row ordering), so new_schema.get('slots') already
							// has the base slot's values when this code runs.
							if (record.slot_type === 'slot_usage') {
								const baseSlot = new_schema.get('slots').get(slot_name);
								if (baseSlot) {
									const skipKeys = new Set(['name','slot_type','class_id','schema_id','rank']);
									// Treat null/undefined/'' as equivalent when comparing so that clearing
									// a base-slot value also strips the matching value from slot_usage rows,
									// and so that slot_group (section) is deduplicated like all other attrs.
									// Lists and objects (comments, examples, exact_mappings, todos, any_of,
									// structured_pattern) are built fresh for each row above, so compare
									// them by content; === never matched them and they were all saved again.
									const _normDedup = (v) =>
										(v === null || v === undefined || (Array.isArray(v) && v.length === 0)) ? ''
										: (typeof v === 'object' ? JSON.stringify(v) : v);
									for (const key of Object.keys(record)) {
										if (skipKeys.has(key)) continue;
										const baseVal = baseSlot instanceof Map ? baseSlot.get(key) : baseSlot?.[key];
										if (_normDedup(record[key]) === _normDedup(baseVal)) delete record[key];
									}
								} else {
									dhAlert(`Schema misconfiguration: slot_usage "${slot_name}" in class "${record.class_id}" has no corresponding entry in the schema's global slots list.`);
								}
							}

							// target_obj .name, .rank, .range, .any_of are handled above.
							this.copyAttributes(tab_name, record, target_obj, ['name','title','slot_uri','version','slot_group','description','comments','notes','aliases','inlined','inlined_as_list','range','any_of','unit','required','recommended','ifabsent','identifier','multivalued','minimum_value','maximum_value','minimum_cardinality','maximum_cardinality','pattern','structured_pattern','todos','equals_expression','examples','exact_mappings']);

							//if (slot_name== 'passage_number')
							//  console.log('passage_number', record.minimum_value, target_obj)
						}
						break;

					case 'Annotation':

						// If slot type is more specific then switch target to appropriate reference.
						switch (record.annotation_type) {
							case 'schema': 
								target_obj = new_schema;
								break

							case 'class':
								target_obj = this.getClass(new_schema, record.class_name);
								break;

							case 'slot':
								target_obj = new_schema.get('slots').get(record.slot_name);
								console.log('annotation', target_obj, record.annotation_type, record.slot_name, new_schema)
								break;

							case 'slot_usage':
								target_obj = this.getClass(new_schema, record.class_name);
								target_obj = target_obj.get('slot_usage')[record.slot_name] ??= {};
								break;

							case 'attribute':
								target_obj = this.getClass(new_schema, record.class_name);
								target_obj = target_obj.get('attributes')[record.slot_name] ??= {};
								break;
						}

						// And we're just adding annotations[record.name] onto given target_obj:
						if (target_obj instanceof Map) {
							if (!target_obj.has('annotations'))
								target_obj.set('annotations', {});
							target_obj = target_obj.get('annotations');
						}
						else {
							if (!('annotations' in target_obj))
								target_obj['annotations'] =  {};
							target_obj = target_obj.annotations;
						}

						target_obj[record.name] = {
							key: record.name, // convert name to 'key'
							value: record.value
						}

						//FUTURE: ADD MENU FOR COMMON ANNOTATIONS LIKE 'foreign_key'? Provide help info that way.

						break;

					case 'Enum': {
						let enum_obj = new_schema.get('enums')[record.name] ??= {};
						if (record.inherits)
							record.inherits = this.getArrayFromDelimited(record.inherits);
						this.copyAttributes(tab_name, record, enum_obj, ['name','title','enum_uri','description','inherits']);
						break;
					}

					case 'PermissibleValue': { // LOOP?????? 'text shouldn't be overwritten.
						// Ensure the permissible value code (text) is always a string.
						// YAML parsers coerce unquoted numeric keys/values to JS numbers;
						// if HOT stored the cell as a number we must stringify it here so
						// YAML.stringify writes  text: '6.02'  (quoted) not  text: 6.02.
						record.text = String(record.text ?? '');
						let permissible_values = new_schema.get('enums')[record.enum_id].permissible_values ??= {};
						target_obj = permissible_values[record.text] ??= {};
						if (record.exact_mappings) {
							record.exact_mappings = this.getArrayFromDelimited(record.exact_mappings);
						}
						if (record.broad_mappings) {
							record.broad_mappings = this.getArrayFromDelimited(record.broad_mappings);
						}
						// 'text' is already used as the permissible_values YAML key above;
					// writing it again inside pvDef would be redundant.
					this.copyAttributes(tab_name, record, target_obj, ['title','description','meaning','is_a','exact_mappings','broad_mappings','notes']);
					// Remove empty-string fields (e.g. meaning:'') so they are not persisted.
					deleteEmptyKeyVals(target_obj);
					break;
					}

					case 'EnumSource':

						// Required field so error situation if it isn't .includes or .minus:
						if (record.criteria) { 

							let enum_target_obj = new_schema.get('enums')[record.enum_id] ??= {};
							enum_target_obj = enum_target_obj[record.criteria] ??= [];

							if (record.source_nodes) {
								record.source_nodes = this.getArrayFromDelimited(record.source_nodes);
							}

							if (record.relationship_types) {
								record.relationship_types = this.getArrayFromDelimited(record.relationship_types);
							}
							// The .includes and .minus attributes hold arrays of specifications.
							let target_ptr = enum_target_obj.push({});
							console.log(target_ptr, enum_target_obj)
							enum_target_obj = enum_target_obj[target_ptr-1];

							this.copyAttributes(tab_name, record, enum_target_obj, ['source_ontology','is_direct','source_nodes','include_self','relationship_types']);
						}
						break;

					case 'Setting':
						new_schema.get('settings')[record.name] = record.value;
						break;

					case 'Extension':
						// Locales are kept in this.schemaLocales (written below). Any
						// other extension, such as the form layouts in
						// extensions.forms, is written back as it is held.
						// Forms are kept in this.schemaForms (written below) too.
						if (record.name && record.name !== 'locales') {
							let ext_value = record.value;
							if (typeof ext_value === 'string') {
								try { ext_value = YAML.parse(ext_value); } catch (e) { /* keep the text */ }
							}
							if (ext_value !== undefined && ext_value !== null && ext_value !== '') {
								other_extensions[record.name] = ext_value;
							}
						}
						break;

					case 'Type':
						// Coming soon, saving all custom/loaded data types.
						// Issue: Keep LinkML imported types uncompiled?
						break;
				}
			}
		};

		console.table("SAVING SCHEMA", new_schema);

		// Write a simple link between tables as LinkML does, by the slot's
		// range alone: drop a foreign_key annotation that only repeats what a
		// class range says (see lib/utils/foreignKeys.js).
		dropRangeForeignKeys(new_schema);

		// Get rid of empty values.// Remove all class and slot attributes that
		// have empty values "", {}, [].
		new_schema.get('classes').forEach((class_map) => {
			deleteEmptyKeyVals(class_map);
			// slot_usage and attribute entries are pre-initialised plain objects
			// (see makeSlotLike); clean their empty sentinels too.
			const slot_usage = class_map.get('slot_usage');
			if (slot_usage) {
				Object.values(slot_usage).forEach((su) => deleteEmptyKeyVals(su));
			}
			const attributes = class_map.get('attributes');
			if (attributes) {
				Object.values(attributes).forEach((attr) => deleteEmptyKeyVals(attr));
			}
		});

		// Apply tree_root from the Schema row's root_class field.
		// Exactly one class gets tree_root: true; all others have it removed.
		new_schema.get('classes').forEach((class_map, class_name) => {
			if (schema_root_class && class_name === schema_root_class) {
				class_map.set('tree_root', true);
			} else {
				class_map.delete('tree_root');
			}
		});

		// Auto-generate the root-class (e.g. "Container") with one attribute per
		// non-root class so the saved YAML always has a valid tree_root container.
		// This completely replaces any Container class already in new_schema so
		// stale Class-tab data cannot leave orphaned or missing attribute entries.
		if (schema_root_class) {
			const autoAttrs = {};
			// Keep the loaded root class's attribute for each class it still
			// ranges over, name included: JSON data files are keyed by it.
			const loadedAttrs = this._loadedRootAttributes[schema_name]?.[schema_root_class] ?? {};
			const loadedByRange = {};
			for (const [attr_name, attr] of Object.entries(loadedAttrs)) {
				if (attr?.range && !(attr.range in loadedByRange))
					loadedByRange[attr.range] = [attr_name, attr];
			}
			let rank = 1;
			new_schema.get('classes').forEach((_, class_name) => {
				if (class_name === schema_root_class) return; // skip the root class itself
				const kept = loadedByRange[class_name];
				if (kept) {
					autoAttrs[kept[0]] = { ...structuredClone(kept[1]), name: kept[0], rank: rank++ };
					return;
				}
				autoAttrs[class_name] = {
					name:            class_name,
					rank:            rank++,
					inlined_as_list: true,
					range:           class_name,
					multivalued:     true,
				};
			});
			new_schema.get('classes').set(schema_root_class, new Map([
				['name',       schema_root_class],
				['tree_root',  true],
				['attributes', autoAttrs],
			]));
		}

		console.log("SLOTS", new_schema.get('slots'))
		new_schema.get('slots').forEach((attr_map) => {
			deleteEmptyKeyVals(attr_map);
		});

		const save_locales = this.getSchemaLocales(String(schema_name));
		const save_extensions = {...other_extensions};
		const save_forms = this.getSchemaForms(String(schema_name));
		if (save_forms && Object.keys(save_forms).length) {
			save_extensions.forms = {tag: 'forms', value: structuredClone(save_forms)};
		}
		if (save_locales) {
			save_extensions.locales = {tag: 'locales', value: save_locales};
		}
		if (Object.keys(save_extensions).length) {
			new_schema.set('extensions', save_extensions);
		}

		// Leave out schema-level fields that were never filled in (title,
		// description, default_prefix ...) rather than writing empty strings.
		for (const key of ['id', 'name', 'title', 'description', 'version', 'in_language', 'default_prefix']) {
			if (new_schema.get(key) === '') new_schema.delete(key);
		}

		// With a loaded schema's own types, add a built-in type only where a slot
		// uses it and the schema doesn't define it.
		if (builtin_types) {
			const types = new_schema.get('types');
			const used = new Set();
			const addRanges = (slot) => {
				const get = (k) => (slot instanceof Map ? slot.get(k) : slot?.[k]);
				if (get('range')) used.add(get('range'));
				for (const e of get('any_of') ?? []) if (e?.range) used.add(e.range);
			};
			new_schema.get('slots').forEach(addRanges);
			new_schema.get('classes').forEach((classMap) => {
				for (const key of ['slot_usage', 'attributes'])
					Object.values(classMap.get?.(key) ?? {}).forEach(addRanges);
			});
			for (const [name, def] of Object.entries(builtin_types)) {
				if (!(name in types) && used.has(name)) types[name] = def;
			}
		}

		// Remove 'annotations' placeholder if nothing was written to it
		// (non-annotated schemas should not emit an empty annotations: {} block).
		if (new_schema.has('annotations') && Object.keys(new_schema.get('annotations') ?? {}).length === 0) {
			new_schema.delete('annotations');
		}

		// ---- Robot-mode: ensure 'type' slot exists and is at rank 2 in every class ----
		// In robot mode every class tab may contain owl:NamedIndividual rows that need
		// the TYPE directive; having an empty 'type' column is harmless for owl:Class rows.
		// Also move 'type' to immediately follow 'ontology_id' (rank 2) for consistent
		// column ordering -- enforced here rather than patching individual YAML files.
		if (getAnnotationValue(this.context.template?.default?.schema?.annotations, 'application') === 'robot') {
			for (const [, classMap] of (new_schema.get('classes') ?? new Map())) {
				for (const containerKey of ['slot_usage', 'attributes']) {
					const container = classMap.get(containerKey);
					if (!container || typeof container !== 'object') continue;
					const idEntry = container['ontology_id'];
					if (!idEntry) continue;
					const targetRank = idEntry.rank + 1;

					// Add 'type' at rank 2 when missing.
					if (!container['type']) {
						for (const slotEntry of Object.values(container)) {
							if ((slotEntry.rank ?? Infinity) >= targetRank) slotEntry.rank += 1;
						}
						container['type'] = { name: 'type', rank: targetRank };
					}

					// Move 'type' to rank 2 if it exists at a different rank.
					const typeEntry = container['type'];
					const typeRank  = typeEntry.rank;
					if (typeRank === targetRank) continue;
					for (const slotEntry of Object.values(container)) {
						if (slotEntry === typeEntry) continue;
						if (slotEntry.rank >= targetRank && slotEntry.rank < typeRank) {
							slotEntry.rank += 1;
						}
					}
					typeEntry.rank = targetRank;
				}
			}
		}

		const yaml_string = YAML.stringify(new_schema, {
			singleQuote: true,
			lineWidth: 0,
			customTags: ['timestamp']
		});

		return { schema_name, yaml_string };
	}

	async saveSchema() {
		const result = this._buildSchemaYaml();
		if (!result) {
			dhAlert("The currently selected schema needs to be named before saving. If you have named your schema please make sure it is selected before saving");
			return;
		}
		const { schema_name, yaml_string } = result;
		const dh_schema = this.context.dhs.Schema;
		// forBroadCount=true: skip intermediate row-selection narrowing so the
		// tally counts ALL EnumValue/UniqueKey records for the schema, not just
		// those belonging to the currently-selected Enum or Class row.
		const [, raw_change_message] = dh_schema.getChangeReport('Schema', false, {}, true);
		// For schema saves the key is uniform (the schema name), already shown in
		// the dialog title, so strip the "with key: ..." detail from each entry.
		let confirm_message = raw_change_message.replace(/ with key:[\s\S]*?(?=\n -|$)/g, '');
		// Extensions: count what the file will hold. Forms (from the Form tab)
		// aren't rows of the Extension table, so its own count leaves them out.
		const saved_exts = Object.keys(YAML.parse(yaml_string)?.extensions ?? {}).sort();
		const ext_line = saved_exts.length
			? `\n - ${saved_exts.length} Extension record(s): ${saved_exts.join(', ')}`
			: '';
		if (/\n - \d+ Extension record\(s\)[^\n]*/.test(confirm_message)) {
			confirm_message = confirm_message.replace(/\n - \d+ Extension record\(s\)[^\n]*/, ext_line);
		} else confirm_message += ext_line;

		const confirmed = await dhConfirm(
			`Save the following schema parts:\n${confirm_message}`,
			{ title: `Save Schema -- ${schema_name}`, okLabel: 'Save' }
		);
		if (!confirmed) return false;

		const blob = new Blob([yaml_string], { type: 'text/plain' });
		const handle = await pickSaveTarget(`${schema_name}.yaml`, 'yaml', 1, this._lastSchemaHandle);
		if (handle) {
			const writable = await handle.createWritable();
			await writable.write(blob);
			await writable.close();
			this._lastSchemaHandle = handle;
		} else if (typeof window.showSaveFilePicker !== 'function') {
			// File System Access API not available — fall back to anchor download.
			const a = document.createElement('a');
			a.href = URL.createObjectURL(blob);
			a.setAttribute('download', `${schema_name}.yaml`);
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
		}
		// else: user cancelled the file picker — do not save.
		return true;
	}

	/**
	 * Opens a popup window containing a DataHarmonizer instance loaded with
	 * the currently selected schema (same content as saveSchema would export).
	 */
	demoSchema() {
		const result = this._buildSchemaYaml();
		if (!result) {
			dhAlert("A schema needs to be named and selected before running a demo. If you have named your schema please make sure it is selected.");
			return;
		}
		const { schema_name, yaml_string } = result;
		// Parse YAML Map → plain JS object suitable for Template.create(forced_schema)
		const schema = YAML.parse(yaml_string);

		// Validate minimum structure: at least one class with at least one field.
		const classes = schema.classes || {};
		const classNames = Object.keys(classes);
		if (classNames.length === 0) {
			dhAlert('Demo requires at least one table. Please add a table with at least one field before running a demo.');
			return;
		}
		const hasField = classNames.some(cn => {
			const cls = classes[cn];
			return (cls.slots && cls.slots.length > 0)
					|| (cls.slot_usage && Object.keys(cls.slot_usage).length > 0)
					|| (cls.attributes && Object.keys(cls.attributes).length > 0);
		});
		if (!hasField) {
			dhAlert('Demo requires at least one field in a table. Please add a field to a table before running a demo.');
			return;
		}

		sessionStorage.setItem(`dh_demo_${schema_name}`, JSON.stringify(schema));
		// &t= timestamp makes the URL unique on every call so window.open always
		// navigates the popup (causing it to reload from the updated sessionStorage).
		// Without it, an already-open popup with the same URL would just be focused
		// without reloading, so schema changes would not appear.
		const demoUrl = `${location.origin}${location.pathname}?demo=${encodeURIComponent(schema_name)}&t=${Date.now()}`;
		// Sanitize schema_name into a valid window target name (no spaces/special chars).
		// window.open reuses an existing window when the target name matches, so the
		// same schema always maps to the same popup instead of spawning a new one.
		const windowName = `dh_demo_${schema_name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
		window.open(demoUrl, windowName, 'popup,width=1400,height=900,resizable=yes,scrollbars=yes');
	}

	/**
	 * What the form page needs to show the selected schema as a form:
	 * { yaml, variation, className, title }, or null after telling the user
	 * why not. The table (class) selected on the Class tab is the one shown;
	 * a form layout in the schema's extensions.forms for that class is used
	 * when there is one.
	 */
	_formPayload(action, prefer = {}) {
		// The Form tab names its schema (the one selected on the Schema tab),
		// so its views and Demo form show the same schema as its tables.
		const result = this._buildSchemaYaml(prefer.schema ?? null);
		if (!result) {
			dhAlert(`A schema needs to be named and selected before you can ${action} it as a form. If you have named your schema please make sure it is selected.`);
			return null;
		}
		const schema = YAML.parse(result.yaml_string);
		const classes = schema.classes || {};
		const hasSlots = (c) => (c?.slots?.length > 0)
			|| (c?.slot_usage && Object.keys(c.slot_usage).length > 0)
			|| (c?.attributes && Object.keys(c.attributes).length > 0);
		const usable = Object.keys(classes).filter((n) => !classes[n].tree_root && hasSlots(classes[n]));
		if (!usable.length) {
			dhAlert('A form needs a table with at least one field. Please add a table with a field first.');
			return null;
		}
		let selected = null;
		try { selected = this.getSchemaEditorSelectedClass(); } catch (e) { selected = null; }
		const variations = formVariations(schema);
		let className = selected && usable.includes(selected) ? selected : null;
		let variation = null;
		if (prefer.variation && variations.some((v) => v.name === prefer.variation)) {
			variation = prefer.variation;
			className = variations.find((v) => v.name === variation).class ?? className;
		} else if (className) variation = variations.find((v) => v.class === className)?.name ?? null;
		else if (variations.length) variation = variations[0].name;
		if (!className && !variation) className = usable[0];
		if (variation && !className) className = variations.find((v) => v.name === variation)?.class ?? null;
		const vTitle = variations.find((v) => v.name === variation)?.title;
		const title = vTitle || classes[className]?.title || className || schema.title || result.schema_name;
		return { schema_name: result.schema_name, payload: { yaml: result.yaml_string, variation, className, title } };
	}

	/**
	 * The Form tab's "Demo form": opens form.html (beside schema_builder.html,
	 * in web/dist or on the dev server) and hands it the schema as edited,
	 * unsaved changes included, by window message. form.html says when it is
	 * ready; only the window opened here is answered.
	 */
	demoForm(prefer = {}) {
		const got = this._formPayload('demo', prefer);
		if (!got) return;
		const { schema_name, payload } = got;
		const windowName = `dh_form_${String(schema_name).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
		const win = window.open(`form.html?from=schema-builder&t=${Date.now()}`, windowName);
		if (!win) {
			dhAlert('The browser blocked the form window. Please allow pop-ups for this page and try again.');
			return;
		}
		if (this._formHandoff) window.removeEventListener('message', this._formHandoff);
		this._formHandoff = (e) => {
			if (e.source !== win || e.data?.type !== FORM_READY) return;
			win.postMessage({ type: FORM_PAYLOAD, payload }, '*');
		};
		window.addEventListener('message', this._formHandoff);
	}

	/**
	 * Exports the current schema as a fully self-contained HTML file: the
	 * built page's own inline app script and styles, with the schema embedded,
	 * so the file needs no network access to run.
	 */
	async exportStandaloneHtml() {
		// A schema is optional.  With one selected → standalone DH with embedded schema
		// (demo mode, no template switching).  With nothing selected → bare DH app that
		// can load any schema via "Load Template → from file / from URL".
		const result = this._buildSchemaYaml();

		// If a schema IS selected, validate it has at least one table with a field.
		if (result) {
			const schema = YAML.parse(result.yaml_string);
			const classes = schema.classes || {};
			const hasField = Object.values(classes).some(cls =>
				(cls.slots && cls.slots.length > 0) ||
				(cls.slot_usage && Object.keys(cls.slot_usage).length > 0) ||
				(cls.attributes && Object.keys(cls.attributes).length > 0)
			);
			if (!hasField) {
				dhAlert('Export requires at least one table with at least one field.');
				return;
			}
		}

		// The built page (yarn build:web) carries the whole app inline: one
		// module script and its styles. The exported page reuses them, so this
		// works from disk (file://) as well as over HTTP. The Schema Builder page
		// runs the same app code as index.html; the page only differs in markup.
		const appScript = document.querySelector('script[type="module"]:not([src])');
		if (!appScript || document.querySelector('script[type="module"][src]')) {
			dhAlert(
				'"Export as standalone DataHarmonizer" needs the built app (yarn build:web, then open web/dist/schema_builder.html).\n\n' +
				'From a saved schema you can also use the command line:\n' +
				'  node script/build-standalone.js --schema <saved-schema.yaml> --out output.html'
			);
			return;
		}
		const appStyles = [...document.querySelectorAll('head style')].map((el) => el.outerHTML).join('\n');

		// -- Schema-init block -----------------------------------------------------
		// With a schema: embed it and redirect to ?demo=standalone so Toolbar loads
		// it as a forced schema (no template switching, Load Template section hidden).
		// Without a schema: bare DH -- Load Template section is shown with "from file"
		// and "from URL" options; "from menu" is hidden by Toolbar when menu is empty.
		let schemaInitBlock;
		let title;
		let outFileName;

		if (result) {
			const schema = YAML.parse(result.yaml_string);
			// Embed schema as a JS object literal -- avoids double-JSON-stringify overhead
			// (halves the schema size in the HTML vs. embedding a quoted JSON string).
			// </script> inside the schema JSON must be escaped to avoid tag termination.
			const schemaLiteral = JSON.stringify(schema).replace(/<\/script>/gi, '<\\/script>');
			title = (schema.title || schema.name || 'DataHarmonizer')
				.replace(/</g, '&lt;').replace(/>/g, '&gt;');
			outFileName = `${result.schema_name}.html`;
			schemaInitBlock = `(function () {
  sessionStorage.setItem('dh_demo_standalone', JSON.stringify(${schemaLiteral}));
  if (!new URLSearchParams(location.search).get('demo')) {
    var url = location.href.split('?')[0] + '?demo=standalone';
    try {
      history.replaceState(null, '', url); // no reload -- works for http:// and file://
    } catch (e) {
      location.replace(url); // fallback: causes one reload, but sessionStorage persists
    }
  }
}());`;
		} else {
			title = 'DataHarmonizer';
			outFileName = 'data-harmonizer.html';
			schemaInitBlock = '// No schema embedded -- user loads a schema via Load Template.';
		}

		const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta http-equiv="X-UA-Compatible" content="IE=edge"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>${title}</title>
  <script>
${schemaInitBlock}
  </script>
${appStyles}
${appScript.outerHTML}
</head>
<body>
  <div class="container-fluid" id="dh-layout">
    <div class="row mt-3" id="dh-layout-toolbar">
      <div class="col"><div id="data-harmonizer-toolbar"></div></div>
    </div>
    <div class="row mt-3" id="dh-layout-grid">
      <div class="col">
        <ul id="data-harmonizer-tabs" class="nav nav-tabs" role="tablist"></ul>
        <div id="data-harmonizer-grid" class="tab-content"></div>
      </div>
    </div>
    <div class="row mt-2" id="dh-layout-footer">
      <div class="col"><div id="data-harmonizer-footer"></div></div>
    </div>
  </div>
</body>
</html>`;

		const blob = new Blob([html], { type: 'text/html' });
		const handle = await pickSaveTarget(
			outFileName, 'html', 1, this._lastSchemaHandle
		);
		if (handle) {
			const writable = await handle.createWritable();
			await writable.write(blob);
			await writable.close();
			this._lastSchemaHandle = handle;
		} else {
			// Fallback for browsers without File System Access API (Firefox, file://).
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = outFileName;
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			URL.revokeObjectURL(url);
		}
	}

	/**
	 * Open the Compare Schemas modal, populating both dropdowns with loaded
	 * schema names and pre-selecting the currently active schema in dropdown A.
	 */
	openCompareModal() {
		const schema_dh = this.context.dhs['Schema'];
		if (!schema_dh) { dhAlert('No schemas loaded.'); return; }

		const name_col = schema_dh.slot_name_to_column['name'];
		const schema_names = [];
		for (let row = 0; row < schema_dh.hot.countSourceRows(); row++) {
			const sn = schema_dh.hot.getSourceDataAtCell(row, name_col);
			if (sn) schema_names.push(sn);
		}
		if (schema_names.length < 2) {
			dhAlert('At least two schemas must be loaded to compare.');
			return;
		}

		const $a = $('#compare-schema-a-select').empty();
		const $b = $('#compare-schema-b-select').empty();
		schema_names.forEach(name => {
			$a.append($('<option>').val(name).text(name));
			$b.append($('<option>').val(name).text(name));
		});

		const active = this.getSchemaEditorSelectedSchema();
		if (active && schema_names.includes(active)) {
			$a.val(active);
			$b.val(schema_names.find(n => n !== active) ?? schema_names[1]);
		} else {
			$a.val(schema_names[0]);
			$b.val(schema_names[1]);
		}

		$('#compare-schemas-results').hide().html('');
		$('#compare-schemas-status').hide().text('');
		$('#compare-schemas-modal').modal('show');
	}

	/**
	 * Build in-memory JS objects for both named schemas (via the same serialisation
	 * path as Save, so edits are reflected) and diff them.
	 * Returns { substantive, enrichment, cosmetic } arrays of change entries.
	 */
	compareSchemas(schemaNameA, schemaNameB) {
		const build = (name) => {
			const result = this._buildSchemaYaml(name);
			if (!result) throw new Error(`Schema "${name}" could not be built.`);
			return YAML.parse(result.yaml_string);
		};
		return this._analyzeSchemas(build(schemaNameA), build(schemaNameB));
	}

	/**
	 * Recursive deep diff of two plain JS objects, ignoring list order.
	 * Mirrors the logic of compare_schemas.py's analyze() / DeepDiff call.
	 *
	 * Change classifications:
	 *   ENRICHMENT -- title added to a permissible_value entry
	 *   COSMETIC   -- redundant slot_usage name field; str→single-item-list wrapping
	 *   SUBSTANTIVE -- everything else (including case-only value changes)
	 *
	 * Each entry is [path, oldVal, newVal, isCaseOnly].
	 */
	_analyzeSchemas(oldObj, newObj) {
		const substantive = [], enrichment = [], cosmetic = [];

		const classify = (path, oldVal, newVal) => {
			if (newVal !== '[ADDED]' && path.includes("permissible_values") && path.endsWith("['title']"))
				return 'ENRICHMENT';
			if (newVal !== '[REMOVED]' && path.includes("slot_usage") && path.endsWith("['name']")
					&& typeof newVal === 'string') {
				const m = path.match(/\['([^']+)'\]\['name'\]$/);
				if (m && m[1] === newVal) return 'COSMETIC';
			}
			if (path.endsWith("['rank']")) return 'COSMETIC';
			return 'SUBSTANTIVE';
		};

		const isCaseOnly = (a, b) =>
			typeof a === 'string' && typeof b === 'string' && a !== b && a.toLowerCase() === b.toLowerCase();

		const record = (path, oldVal, newVal) => {
			const kind = classify(path, oldVal, newVal);
			const cap = isCaseOnly(oldVal, newVal);
			const entry = [path, oldVal, newVal, cap];
			if (kind === 'ENRICHMENT') enrichment.push(entry);
			else if (kind === 'COSMETIC') cosmetic.push(entry);
			else substantive.push(entry);
		};

		const diff = (a, b, path) => {
			if (a === b) return;

			const isArr = (v) => Array.isArray(v);
			const typeOf = (v) => isArr(v) ? 'array' : (v === null ? 'null' : typeof v);
			const tA = typeOf(a), tB = typeOf(b);

			if (tA !== tB) {
				// str → single-item list with same content is cosmetic
				if (typeof a === 'string' && isArr(b) && b.length === 1 && a.trim() === String(b[0]).trim())
					cosmetic.push([path, a, b, false]);
				else
					record(path, `${tA}:${JSON.stringify(a)}`, `${tB}:${JSON.stringify(b)}`);
				return;
			}

			if (isArr(a)) {
				// Order-independent: treat each item by its JSON serialisation
				const ser = (v) => JSON.stringify(v);
				const aMap = new Map(a.map(v => [ser(v), v]));
				const bMap = new Map(b.map(v => [ser(v), v]));
				for (const [k, v] of aMap) if (!bMap.has(k)) record(`${path}[item]`, v, '[REMOVED]');
				for (const [k, v] of bMap) if (!aMap.has(k)) record(`${path}[item]`, '[ADDED]', v);
				return;
			}

			if (tA === 'object' && a !== null && b !== null) {
				const keysA = new Set(Object.keys(a));
				const keysB = new Set(Object.keys(b));
				const added = {}, removed = {};

				for (const k of new Set([...keysA, ...keysB])) {
					if (keysA.has(k) && keysB.has(k)) diff(a[k], b[k], `${path}['${k}']`);
					else if (keysA.has(k)) removed[k] = a[k];
					else added[k] = b[k];
				}

				// Detect key-name case-change pairs (removed + added at same parent, same value)
				const matchedA = new Set(), matchedR = new Set();
				for (const [rk, rv] of Object.entries(removed)) {
					for (const [ak, av] of Object.entries(added)) {
						if (matchedA.has(ak)) continue;
						if (ak !== rk && ak.toLowerCase() === rk.toLowerCase()
								&& JSON.stringify(av) === JSON.stringify(rv)) {
							substantive.push([path,
								`[KEY CASE CHANGE] '${rk}': ${JSON.stringify(rv)}`,
								`[KEY CASE CHANGE] '${ak}': ${JSON.stringify(av)}`,
								true]);
							matchedA.add(ak); matchedR.add(rk);
							break;
						}
					}
				}
				for (const [k, v] of Object.entries(added))   if (!matchedA.has(k)) record(`${path}['${k}']`, '[ADDED]', v);
				for (const [k, v] of Object.entries(removed)) if (!matchedR.has(k)) record(`${path}['${k}']`, v, '[REMOVED]');
				return;
			}

			// Scalar difference
			record(path, a, b);
		};

		diff(oldObj, newObj, 'root');
		return { substantive, enrichment, cosmetic };
	}

	/** HTML-escape a plain string for safe insertion into innerHTML. */
	_escHtml(str) {
		return String(str)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	/**
	 * Render the result of _analyzeSchemas() as an HTML string for display
	 * inside the Compare Schemas modal results panel.
	 */
	renderCompareReport(results, schemaA, schemaB) {
		const { substantive, enrichment, cosmetic } = results;
		const MAXLEN = 120;
		const esc = (s) => this._escHtml(s);

		const fmt = (val) => {
			if (val === '[ADDED]' || val === '[REMOVED]') return val;
			const s = (typeof val === 'string') ? val : JSON.stringify(val);
			return s.length > MAXLEN ? s.slice(0, MAXLEN) + '…' : s;
		};

		const isEmpty = (v) => v === null || v === undefined || v === '';
		const fmtVal  = (v) => isEmpty(v) ? '<em>empty</em>' : esc(fmt(v));

		const fmtEntry = ([path, oldVal, newVal, cap]) => {
			const tag = cap ? ' <em class="compare-case-tag">[CASE CHANGE]</em>' : '';
			let h = `<div class="compare-entry">`;
			h += `<div class="compare-path">${esc(path)}${tag}</div>`;
			if (oldVal === '[ADDED]') {
				h += `<div class="compare-new is-created">${fmtVal(newVal)}</div>`;
			} else if (newVal === '[REMOVED]') {
				h += `<div class="compare-old is-deleted">${fmtVal(oldVal)}</div>`;
			} else {
				h += `<div class="compare-old">${fmtVal(oldVal)}</div>`;
				h += `<div class="compare-new">${fmtVal(newVal)}</div>`;
			}
			h += `</div>`;
			return h;
		};

		// Compress runs of consecutive rank changes that share the same parent
		// path and delta into a first entry, a "..." placeholder, and a last entry.
		const compressRankRuns = (entries) => {
			const out = [];
			let i = 0;
			while (i < entries.length) {
				const [path, oldVal, newVal] = entries[i];
				if (!path.endsWith("['rank']") ||
						typeof oldVal !== 'number' || typeof newVal !== 'number') {
					out.push(entries[i++]);
					continue;
				}
				// Strip the per-field segment to get the common parent prefix.
				const prefix = path.replace(/\['[^']+'\]\['rank'\]$/, '');
				const delta  = newVal - oldVal;
				let j = i + 1;
				while (j < entries.length) {
					const [p2, o2, n2] = entries[j];
					if (!p2.endsWith("['rank']") ||
							typeof o2 !== 'number' || typeof n2 !== 'number') break;
					if (p2.replace(/\['[^']+'\]\['rank'\]$/, '') !== prefix) break;
					if (n2 - o2 !== delta) break;
					j++;
				}
				const runLen = j - i;
				if (runLen < 3) {
					for (let k = i; k < j; k++) out.push(entries[k]);
				} else {
					out.push(entries[i]);                         // first
					const mid  = runLen - 2;
					const sign = delta >= 0 ? `+${delta}` : `${delta}`;
					out.push([`... (${mid} more rank shift${mid !== 1 ? 's' : ''}, all ${sign})`, '[ADDED]', '[REMOVED]']);
					out.push(entries[j - 1]);                     // last
				}
				i = j;
			}
			return out;
		};

		const fmtSection = (label, entries, open = false) => {
			const openAttr = open ? ' open' : '';
			const detail = entries.length
				? entries.map(fmtEntry).join('')
				: '<div class="compare-entry text-muted">None.</div>';
			return `<details class="compare-section"${openAttr}>
				<summary class="compare-section-summary">${esc(label)} (${entries.length})</summary>
				<div class="compare-section-body">${detail}</div>
			</details>`;
		};

		let html = `<div class="compare-report">`;
		html += `<p class="compare-header mb-2">
			<strong>A (baseline):</strong> ${esc(schemaA)}<br>
			<strong>B (compare to):</strong> ${esc(schemaB)}</p>`;

		if (!substantive.length && !enrichment.length && !cosmetic.length) {
			html += '<p class="text-success font-weight-bold">No differences found.</p>';
		} else {
			html += fmtSection('SUBSTANTIVE CHANGES', substantive, true);
			html += fmtSection('ENRICHMENT -- permissible_value title additions', enrichment);
			const compressedCosmetic = compressRankRuns(cosmetic);
			html += fmtSection('COSMETIC -- redundant name fields / list wrapping', compressedCosmetic);
			html += `<p class="compare-summary mt-2">
				<strong>Summary:</strong> ${substantive.length} substantive,
				${enrichment.length} enrichment,
				${cosmetic.length} cosmetic</p>`;
		}
		html += '</div>';
		return html;
	}

	getArrayFromDelimited(value, filter_attribute = null) {
		if (!value || Array.isArray(value))
			return value; // Error case actually.
		return value.split(MULTIVALUED_DELIMITER)
			.map((item) => filter_attribute ? {[filter_attribute]: item} : item)
	}

	/**
	* Target object gets added/updated the given attribute_list fields, in order.
	* 
	*/
	copyAttributes(class_name, record, target, attribute_list) {
		for (let [, attr_name] of Object.entries(attribute_list)) {
			if (attr_name in record) { //No need to create/save empty values
				if (target instanceof Map) {// Required for Map, preserves order.
					target.set(attr_name, record[attr_name]);
				}
				else {
					if (!target || !record) {
						console.log(`Error: Saving ${class_name}, missing parameters:`, record, target, attribute_list)
						dhAlert(`Software Error: Saving ${class_name} ${attr_name}: no target or record`);
					}
					else {
						target[attr_name] = record[attr_name];
					}
				}
			}
		}
	};

	/** 
	* Components of a schema are set up as Maps with all attributes detailed,
	* so order of attributes is preserved. Empty components get removed at end
	* of processing with the deleteEmptyKeyVals() call.
	*/
	getClass(schema, name) {
		if (!schema.get('classes').has(name)) {
			schema.get('classes').set(name, new Map([
				['name', ''],
				['title', ''],
				['description', ''],
				['version', ''],
				['class_uri', ''],
				['is_a', ''],
				['tree_root', ''],
				['see_also', []],
				['unique_keys', {}],
				['slots', []],
				['slot_usage', {}],
				['attributes', {}]
			]) );
		}
		return schema.get('classes').get(name);
	};

	/**
	 * Returns a plain object with every slot-like key pre-initialised to the
	 * same empty sentinel values that getSlot() uses, in the same insertion
	 * order.  Used for slot_usage and attribute entries so their saved key
	 * order is deterministic and matches the canonical getSlot() order.
	 * deleteEmptyKeyVals() removes the sentinels during the save cleanup pass.
	 */
	makeSlotLike(name, rank) {
		return {
			name,
			title:               '',
			slot_uri:            '',
			version:             '',
			slot_group:          '',
			rank,
			description:         '',
			comments:            '',
			notes:               '',
			aliases:             '',
			inlined:             '',
			inlined_as_list:     '',
			range:               '',
			any_of:              '',
			unit:                {},
			required:            '',
			recommended:         '',
			identifier:          '',
			multivalued:         '',
			minimum_value:       '',
			maximum_value:       '',
			minimum_cardinality: '',
			maximum_cardinality: '',
			pattern:             '',
			structured_pattern:  {},
			todos:               '',
			equals_expression:   '',
			examples:            '',
			exact_mappings:      [],
		};
	}

	getSlot(schema, name) {
		if (!schema.get('slots').has(name)) {
			schema.get('slots').set(name, new Map([
				['name', ''],
				['title', ''],
				['slot_uri', ''],
				['version', ''],
				['slot_group', ''],
				// 'rank' intentionally omitted: schema-level slots do not store rank
				// in the file. Rank is class-specific ordering and lives only in slot_usage.
				['description', ''],
				['comments', ''],
				['notes', ''],
				['aliases', ''],
				['inlined', ''],
				['inlined_as_list', ''],
				['range', ''],
				['any_of', ''],
				['unit', {}],
				['required', ''],
				['recommended', ''],
				['identifier', ''],
				['multivalued', ''],
				['minimum_value', ''],
				['maximum_value', ''],
				['minimum_cardinality', ''],
				['maximum_cardinality', ''],
				['pattern', ''],
				['structured_pattern', {}],
				['todos', ''],
				['equals_expression', ''],
				['examples', ''],
				['exact_mappings', []],
				['attributes', {}]
			]) );
		}
		return schema.get('slots').get(name);
	};

	/***************************** LOAD & SAVE SCHEMAS **************************/

	/**
	 * Returns true if the currently focused Schema row is empty and safe to
	 * load a new schema into.  If it has any data, shows a dhAlert and returns
	 * false.  Called by toolbar / menu handlers BEFORE opening a file picker so
	 * the user gets the error without having to pick a file first.
	 */
	schemaRowFreeForLoad() {
		const dh_schema = this.context.dhs?.Schema;
		if (!dh_schema) return true;

		let focus_row = 0;
		const focus_cell = dh_schema.hot.getSelected();
		if (focus_cell) {
			focus_row = parseInt(focus_cell[0][0]);
			if (focus_row < 0) focus_row = 0;
		}

		if (!dh_schema.hot.isEmptyRow(focus_row)) {
			dhAlert(
				'The selected Schema row already has data in it.\n\n' +
				'Please click on an empty Schema row before loading a schema file.'
			);
			return false;
		}
		return true;
	}

	/**
	 * Dynamically adjust `required`/`recommended` on the `title` and `description`
	 * columns of the Slot (Field) and Enum (Picklist) DH instances based on whether
	 * the currently loaded schema has `application: robot`.
	 *
	 * When `isRobot` is true those fields are downgraded to recommended (OWL-derived
	 * schemas often lack titles/descriptions for all slots).  When false the
	 * DH_LinkML defaults (`required: true`) are restored so non-robot schemas keep
	 * their normal validation.
	 *
	 * After modifying `dh.slots` the HOT column settings are refreshed via
	 * `updateSettings({columns})` so validators and cell renderers pick up the change.
	 */
	_applyRobotSlotRequirements(isRobot) {
		const TARGET_SLOTS = ['title', 'description'];
		const TARGET_DHS   = ['Slot', 'ClassSlot', 'Enum'];  // Field tab = Slot + ClassSlot, Picklist tab = Enum

		for (const dhName of TARGET_DHS) {
			const dh = this.context.dhs?.[dhName];
			if (!dh) continue;
			let changed = false;
			for (const slotName of TARGET_SLOTS) {
				const colIdx = dh.slot_name_to_column?.[slotName];
				if (colIdx === undefined) continue;
				const slotDef = dh.slots?.[colIdx];
				if (!slotDef) continue;
				if (isRobot) {
					slotDef.required    = null;
					slotDef.recommended = true;
				} else {
					slotDef.required    = true;
					slotDef.recommended = null;
				}
				// Also update the Validator's induced-slot copy so the required check
				// in Validator.js uses the new state when validate() is called.
				dh.validator?.setInducedSlotProperty(slotName, 'required',    slotDef.required);
				dh.validator?.setInducedSlotProperty(slotName, 'recommended', slotDef.recommended);
				changed = true;
			}
			if (changed) {
				dh.hot.render();
			}
		}
	}

	// Classes & slots (tables & fields) in loaded schema editor schema guide what can be imported.
	// See lib/grid/README.md (Loading data)
	// Note: setDataAtCell triggers: beforeUpdateData, afterUpdateData, afterChange
	loadSchemaYAML(text) {
		// Critical to ensure focus click work gets data loaded before timing
		// reaction in response to loading data / data sets.
		let dh_schema = this.context.dhs.Schema;
		dh_schema.hot.suspendExecution();

		let schema = null;
		try {
			schema = YAML.parse(text);
			if (schema === null)
				throw new SyntaxError('Schema .yaml file could not be parsed.  Did you select a .json file instead?')
		}
		catch ({ name, message }) {
			dhAlert(`Unable to open schema.yaml file.  ${name}: ${message}`);
			return false;
		}

		let schema_name = schema.name; // Using this as the identifier field for schema (but not .id uri)
		let loaded_schema_name = schema.name; // In case of loading 2nd version of a given schema.

		let dh_uk = this.context.dhs.UniqueKey;
		let dh_csl = this.context.dhs.ClassSlotList;
		let dh_slot = this.context.dhs.ClassSlot;
		let dh_pv = this.context.dhs.PermissibleValue;
		/** Since user has selected one row/place to load schema at, the Schema table itself
		 * is handled differently from all the subordinate tables.
		 *
		 * If user already has a schema loaded by same name, then:
		 *   - If user is focused on row having same schema, then overwrite (reload) it.
		 *   - If user is on empty row then load the schema as [schema]_X or schema_[version]
		 *     This enables versions of a given schema to be loaded and compared.
		 *   - Otherwise let user know to select an empty row.
		 * 
		 * FUTURE: simplify to having new Schema added to next available row from top.
		 */
		let rows = this.context.crudFindAllRowsByKeyVals('Schema', {'name': schema_name});
		let focus_cell = dh_schema.hot.getSelected(); // Might not be one if user just accessed loadSchema by menu
		let focus_row = 0;
		if (focus_cell) {
			focus_row = parseInt(focus_cell[0][0]); // can be -1 row
			if (focus_row < 0)
				focus_row = 0;
		}

		// Find an empty row
		if (!focus_cell) {
			for (focus_row = 0; focus_row < dh_schema.hot.countRows(); focus_row ++) {
				if (dh_schema.hot.isEmptyRow(focus_row)) {
					break;
				}
			}
			// here we have focus_row be next available empty row, or new row # at
			// bottom of full table.
			dh_schema.hot.selectCell(focus_row, 0);
		}


		const focusRowEmpty = dh_schema.hot.isEmptyRow(focus_row);
		let reload = false;
		if (rows.length > 0) {
			// RELOAD: If focused row is where schema_name is, then consider this a reload
			if (rows[0] == focus_row) {
				reload = true;
			}
			else {
				// Empty row so load schema here under a [schema_x] name
				if (focusRowEmpty) {
					let base_name = schema.name + '_';
					if (schema.version) {
						base_name = base_name + schema.version + '_';
					}
					let ptr = 1;
					while (this.context.crudFindAllRowsByKeyVals('Schema', {'name': base_name + ptr}).length) {
						ptr++;
					}
					loaded_schema_name = base_name + ptr;
				}
				// Some other data is in this row -- block the load.
				else {
					this.schemaRowFreeForLoad(); return;
				}
			}
		}
		if (!focusRowEmpty) {
			this.schemaRowFreeForLoad(); return;
		}

		// If user has requested Schema reload, then delete all existing rows in
		// all tables subordinate to Schema that have given schema_name as their
		// schema_id key. Possible to improve efficiency via delta insert/update?
		// (+Prefix) | Class (+UniqueKey) | Slot (+SlotUsage) | Enum (+PermissableValues)
		if (reload === true) {  
			for (let class_name of Object.keys(this.context.relations['Schema'].child)) {
				this.deleteRowsByKeys(class_name, {'schema_id': schema_name});
			}
		}

		// Capture class-level rules from the parsed schema before flattening into
		// HOT rows.  The Rule tab is a placeholder with no editable columns, so rules
		// cannot be edited or regenerated from tab data; they must be stashed here and
		// re-injected verbatim by _buildSchemaYaml() to avoid silent data loss.
		this._loadedSchemaRules[loaded_schema_name] = {};
		for (const [className, classDef] of Object.entries(schema.classes ?? {})) {
			if (Array.isArray(classDef?.rules) && classDef.rules.length > 0) {
				this._loadedSchemaRules[loaded_schema_name][className] = classDef.rules;
			}
		}
		this._loadedSchemaTypes[loaded_schema_name] = schema.types
			? structuredClone(schema.types) : null;
		this._loadedRootAttributes[loaded_schema_name] = {};
		for (const [className, classDef] of Object.entries(schema.classes ?? {})) {
			if (classDef?.tree_root === true && classDef.attributes) {
				this._loadedRootAttributes[loaded_schema_name][className] =
					structuredClone(classDef.attributes);
			}
		}

		// Now fill in all of Schema simple attribute slots via uploaded schema slots.
		// Allowing setDataAtCell here since performance impact is low.
		for (let [dep_col, dep_slot] of Object.entries(dh_schema.slots)) {
			if (dep_slot.name in schema) {
				let value = null;
				// List of schema slot value exceptions to handle:
				switch (dep_slot.name) {
					// Name change can occur with v.1.2.3_X suffix 
					case 'name':
						value = loaded_schema_name;
						break;
					case 'see_also':
						value = this.getDelimitedString(schema.see_also);
						break;
					case 'imports':
						value = this.getDelimitedString(schema.imports);
						break;

					default:
						value = schema[dep_slot.name] ??= '';
						// Guard: YAML arrays for single-value slots (e.g. in_language: ['en','fr']
						// from an older schema that used multi-select) must be serialised to a
						// semicolon-delimited string so HOT stores a primitive, not an object.
						if (Array.isArray(value)) value = this.getDelimitedString(value);
				}
				dh_schema.hot.setDataAtCell(focus_row, parseInt(dep_col), value, 'upload');
			}
		}

		/* As well, "schema.extensions", may contain a locale.  If so, we add 
		 * right-click functionality on textual cells to enable editing of this
		 * content, and the local extension is saved.
		 * schema.extensions?.locales?.value contains {[locale]:[schema] ...}
		 */
		const locales = schema.extensions?.locales?.value;
		// Replaces any locales left under this name, e.g. by a schema reload.
		this.setSchemaLocales(loaded_schema_name, locales);
		// Form layouts (extensions.forms), edited on the Form tab.
		const forms_ext = schema.extensions?.forms;
		const forms_value = forms_ext && typeof forms_ext === 'object' && 'value' in forms_ext ? forms_ext.value : forms_ext;
		this.setSchemaForms(loaded_schema_name, forms_value ? structuredClone(forms_value) : null);
		if (locales) {
			const locale_list = Object.keys(locales).join(MULTIVALUED_DELIMITER);
			dh_schema.hot.setDataAtCell(focus_row, dh_schema.slot_name_to_column['locales'], locale_list, 'upload')
		}

		// For each DH instance, tables contains the current table of data for that instance.
		// For efficiency in loading a new schema, we add to end of each existing table.
		let tables = {};
		for (let class_name of Object.keys(this.context.relations['Schema'].child)) {
			const dh_table = this.context.dhs[class_name];
			// Doing console.log(hot.getData()) only returns visible rows.  
			// getSourceData() returns source (visible and hidden) 
			tables[dh_table.template_name] = dh_table.hot.getSourceData();

			// Need to RELEASE FILTER?
			//const filtersPlugin = dh_table.hot.getPlugin('filters');
			//filtersPlugin.clearConditions();
			//filtersPlugin.filter();
		}

		this.checkForAnnotations(tables, loaded_schema_name, null, null, 'schema', schema);

		// 2nd pass, now start building up table records from core Schema prefixes,
		// enums, slots, classes, settings, extensions entries:
		// Positional rank counter for schema.slots entries.
		// File-stored rank is ignored because rank is class-specific ordering and
		// must not be inherited by class slots.
		let schemaSlotRank = 1;

		let conversion = {
			prefixes: 'Prefix',
			enums:    'Enum', // Done before slots and classes so slot.range and
												//class.slot_usage range can include them.
			slots:    'Slot', // Done before classes because class.slot_usage and
												// class.attributes add items AFTER main inheritable
												// slots. FUTURE: ENSURE ORDERING ???
			classes:  'Class',
			settings: 'Setting',
			extensions: 'Extension'
		};


		for (let [schema_part, class_name] of Object.entries(conversion)) {

			let dh = this.context.dhs[class_name];

			// Cycle through parts of uploaded schema's corresponding prefixes /
			// classes / slots / enums
			// value may be a string or an object in its own right.

			for (let [item_name, value] of Object.entries(schema[schema_part] || {})) {

				// Do appropriate constructions per schema component
				switch (class_name) {
					//case 'Schema': //done above
					//  break;

					case 'Prefix':
						this.addRowRecord(dh, tables, {
							schema_id: loaded_schema_name, 
							prefix:    item_name, 
							reference: value // In this case value is a string
						}); 
						break;

					case 'Setting':
						this.addRowRecord(dh, tables, {
							schema_id: loaded_schema_name, 
							name:    item_name, 
							value:   value // In this case value is a string
						}); 
						break;

					case 'Extension':
						// FUTURE: make this read-only?
						// Each locale entry gets copied to the Extension table/class in a shallow way.
						// The locales themselves are kept in this.schemaLocales (see above).
						this.addRowRecord(dh, tables, {
							schema_id: loaded_schema_name, 
							name:     item_name, 
							value:    value // In this case value is a string or object.  It won't be renderable via DH
						}); 

						break;

					case 'Enum': {
						let enum_id = value.name || item_name;
						this.addRowRecord(dh, tables, {
							schema_id:   loaded_schema_name,
							name:        enum_id,
							title:       value.title,
							description: value.description,
							enum_uri:    value.enum_uri,
							inherits:    this.getDelimitedString(value.inherits)
						});
						// If enumeration has permissible values, add them to dh_permissible_value table.
						if (value.permissible_values) {
							for (let [key_name, obj] of Object.entries(value.permissible_values)) {
								this.addRowRecord(dh_pv, tables, {
									schema_id: loaded_schema_name,
									enum_id:   enum_id,
									text:      key_name,
									title:     obj.title,
									description: obj.description,
									meaning:   obj.meaning,
									exact_mappings: this.getDelimitedString(obj.exact_mappings),
									broad_mappings: this.getDelimitedString(obj.broad_mappings),
									is_a:      obj.is_a,
									notes:     obj.notes // ??= ''
								});
							};
						}
						// Handling the arrays of downloadable / cacheable enumeration inclusion and excluded sources.
						if (value.includes)
							this.setEnumSource(tables, loaded_schema_name, enum_id, value.includes, 'includes');
						if (value.minus)
							this.setEnumSource(tables, loaded_schema_name, enum_id, value.minus, 'minus');

						break;
					}

					// Slot table is LinkML "slot_definition".  This same datatype is
					// referenced by class.slot_usage and class.annotation, so those
					// entries are added here.
					case 'Slot': {
						// Setting up empty class name as empty string since human edits to
						// create new generic slots will create same.
						let slot_name = value.name || item_name;
						this.addSlotRecord(dh, tables, loaded_schema_name, '', 'slot', slot_name, { ...value, rank: schemaSlotRank++ });
						this.checkForAnnotations(tables, loaded_schema_name, null, slot_name, 'slot', value);
						break;
					}

					case 'Class': {
						// value.name is the explicit name field inside the class object;
						// fall back to item_name (the YAML dict key) when it is absent,
						// e.g. the Container class has no name: field in schema.yaml.
						let class_name = value.name || item_name;
						this.addRowRecord(dh, tables, {
							schema_id:   loaded_schema_name, 
							name:        class_name, 
							title:       value.title,
							description: value.description,
							version:     value.version,
							class_uri:   value.class_uri,
							is_a:        value.is_a,
							tree_root:   value.tree_root ?? null,
							see_also:    this.getDelimitedString(value.see_also)
						}); 

						this.checkForAnnotations(tables, loaded_schema_name, class_name, null, 'class', value); // i.e. class.annotations = ...

						// FUTURE: could ensure the unique_key_slots are marked required here.
						if (value.unique_keys) {
							for (let [key_name, obj] of Object.entries(value.unique_keys)) {
								this.addRowRecord(dh_uk, tables, {
									schema_id: loaded_schema_name,
									class_id:  class_name,
									name:      key_name,
									unique_key_slots: this.getDelimitedString(obj.unique_key_slots),
									description: obj.description,
									notes:     obj.notes // ??= ''
								});
							};
						};

						// class.slot_usage holds slot_definitions which are overrides on slots of slot_type 'slot'
						// Assign positional rank if the file doesn't supply one -- rank is
						// class-specific ordering and may be absent from older YAML files.
						let slotUsageRank = 1;
						if (value.slot_usage) {
							for (let [slot_name, obj] of Object.entries(value.slot_usage)) {
								const objWithRank = (obj.rank != null) ? obj : { ...obj, rank: slotUsageRank };
								this.addSlotRecord(dh_slot, tables, loaded_schema_name, class_name, 'slot_usage', slot_name, objWithRank);
								slotUsageRank++;
							};
						}
						// Backward compat: class.slots entries that have no slot_usage entry are
						// synthesized as empty slot_usage rows so slot_usage becomes comprehensive.
						// This avoids data loss when re-saving schemas that only used class.slots.
						if (Array.isArray(value.slots)) {
							const existingSlotUsage = new Set(Object.keys(value.slot_usage || {}));
							for (const slot_name of value.slots) {
								if (!existingSlotUsage.has(slot_name)) {
									this.addSlotRecord(dh_slot, tables, loaded_schema_name, class_name, 'slot_usage', slot_name, { rank: slotUsageRank++ });
								}
							}
						}
						// class.attributes holds slot_definitions which are custom (not related to schema slots)


						// IGNORE attributes FOR CONTAINER?
						if (value.attributes) {
							for (let [slot_name, obj] of Object.entries(value.attributes)) {
								this.addSlotRecord(dh_slot, tables, loaded_schema_name, class_name, 'attribute', slot_name, obj);
								// dh, tables, schema_name, class_name, slot_type, slot_key, slot_obj
							};
						}

						// Populate ClassSlotList as a derived view of slot_usage.
						// Order: class.slots order first (when present), then any extra slot_usage keys.
						// Because the backward compat step above synthesises slot_usage for every
						// class.slots entry, slot_usage is now comprehensive and ClassSlotList is
						// always derivable from it alone -- no separate save step needed.
						{
							const seenSlots = new Set();
							if (Array.isArray(value.slots)) {
								for (const slot_name of value.slots) {
									if (!seenSlots.has(slot_name)) {
										seenSlots.add(slot_name);
										this.addRowRecord(dh_csl, tables, {
											schema_id: loaded_schema_name,
											class_id:  class_name,
											name:      slot_name,
										});
									}
								}
							}
							for (const slot_name of Object.keys(value.slot_usage || {})) {
								if (!seenSlots.has(slot_name)) {
									seenSlots.add(slot_name);
									this.addRowRecord(dh_csl, tables, {
										schema_id: loaded_schema_name,
										class_id:  class_name,
										name:      slot_name,
									});
								}
							}
						}

						break;
					}
				}
			};

		};

		// Inherit base-slot content into slot_usage rows so the ClassSlot tab shows
		// complete field definitions at a glance.  Schema-level slots ('slot' type) are
		// in tables['Slot']; class-scoped rows (slot_usage, attribute) are in tables['ClassSlot'].
		// Because the two DHs have different column layouts (ClassSlot has class_id, Slot does
		// not), we use slot_name_to_column maps for cross-DH column lookup rather than direct
		// column-index matching.
		{
			const slotN2C  = this.context.dhs['Slot'].slot_name_to_column;
			const classN2C = this.context.dhs['ClassSlot'].slot_name_to_column;
			const typeCol   = classN2C['slot_type'];
			const nameCol_c = classN2C['name'];
			const schemCol_c = classN2C['schema_id'];
			const nameCol_s  = slotN2C['name'];
			const schemCol_s = slotN2C['schema_id'];
			const skipSlotNames = new Set(['schema_id', 'slot_type', 'class_id', 'name']);
			const baseIndex = new Map();
			for (const row of (tables['Slot'] || [])) {
				baseIndex.set(`${row[schemCol_s]}\0${row[nameCol_s]}`, row);
			}
			for (const row of (tables['ClassSlot'] || [])) {
				if (row[typeCol] !== 'slot_usage') continue;
				const baseRow = baseIndex.get(`${row[schemCol_c]}\0${row[nameCol_c]}`);
				if (!baseRow) continue;
				for (const [slotName, slotCol] of Object.entries(classN2C)) {
					if (skipSlotNames.has(slotName)) continue;
					const baseCol = slotN2C[slotName];
					if (baseCol === undefined) continue;
					if ((row[slotCol] === null || row[slotCol] === undefined || row[slotCol] === '') &&
							baseRow[baseCol] !== null && baseRow[baseCol] !== undefined && baseRow[baseCol] !== '') {
						row[slotCol] = baseRow[baseCol];
					}
				}
			}
		}

		// Remove the root class's child-table rows from ClassSlot and UniqueKey
		// before writing to HOT.  The root class's attributes (the Container-style
		// pointers to each data class) are auto-generated on save, so they have no
		// use in the editor UI.  The root class row itself is kept in tables['Class']
		// so it appears in the Class tab as a read-only/dimmed row for the user to
		// see (per cells() callback in initHotSettings).
		// NOTE: tables[] rows are numeric arrays (created by addRowRecord); use
		// column indices from slot_name_to_column, not string property names.
		{
			const rootEntry = Object.entries(schema.classes || {}).find(([, c]) =>
				c.tree_root === true || !!getAnnotationValue(c.annotations, 'tree_root')
			);
			if (rootEntry) {
				const rootClassName  = rootEntry[0];
				const slotClassIdCol = dh_slot.slot_name_to_column['class_id'];
				const ukClassIdCol   = dh_uk.slot_name_to_column['class_id'];
				const cslClassIdCol  = dh_csl.slot_name_to_column['class_id'];
				tables['ClassSlot'] = (tables['ClassSlot'] || []).filter(
					row => row[slotClassIdCol] !== rootClassName);
				if (tables['UniqueKey']) tables['UniqueKey'] = tables['UniqueKey'].filter(
					row => row[ukClassIdCol] !== rootClassName);
				if (tables['ClassSlotList']) tables['ClassSlotList'] = tables['ClassSlotList'].filter(
					row => row[cslClassIdCol] !== rootClassName);
			}
		}

		// Clear validation state from the previous schema across all tabs before
		// loading new data.  updateSettings() below replaces the source data but
		// does not touch invalid_cells, so stale error markers would otherwise
		// survive the schema switch.
		for (const dh of Object.values(this.context.dhs)) {
			dh.clearValidationResults();
		}

		// Get all of the DH instances loaded.
		for (let class_name of Object.keys(this.context.relations['Schema'].child)) {
			let dh = this.context.dhs[class_name];
			// AVOID: dh.hot.loadData(...); INNEFICIENT
			dh.hot.updateSettings({data:Object.values(tables[class_name])});
		}

		// Adjust required/recommended on title+description slots for robot schemas.
		const isRobotSchema = getAnnotationValue(schema.annotations, 'application') === 'robot';
		this._applyRobotSlotRequirements(isRobotSchema);

		// Restore any persisted column widths for the newly loaded schema.
		// Pass loaded_schema_name explicitly so _colWidthsSchemaKey() doesn't
		// try to read the Schema tab selection before it is committed.
		for (const dh of Object.values(this.context.dhs)) {
			dh.restoreColWidths(loaded_schema_name);
		}

		// Set the root_class pseudo-slot on the Schema row from the class that has
		// tree_root: true in the loaded schema.  Covers both the bare-boolean form
		// (tree_root: true) and the LinkML annotation form (explicit {tag,value}
		// or shorthand), matching _buildMenuEntryFromSchema.
		// The root class row itself is now kept in tables['Class'] (visible in the
		// Class tab as a read-only/dimmed row) so there is no need to set it here
		// from tables[] -- we read directly from the original parsed schema object.
		{
			const rootEntry = Object.entries(schema.classes || {}).find(([, c]) =>
				c.tree_root === true || !!getAnnotationValue(c.annotations, 'tree_root')
			);
			if (rootEntry) {
				const rootClassCol = dh_schema.slot_name_to_column['root_class'];
				if (rootClassCol !== undefined) {
					dh_schema.hot.setDataAtCell(focus_row, rootClassCol, rootEntry[0], 'upload');
				}
			}
		}

		// resumeExecution() must run before selectCell and crudCalculateDependentKeys.
		// Operations queued during suspension (including selectCell) are flushed here.
		dh_schema.hot.resumeExecution();

		// Deselect all child DHs so stale FK selections from the previous schema
		// context (e.g. class_id='TestTable' belonging to a different schema row)
		// don't carry over into the newly-loaded schema and hide its rows in
		// dependent tabs (Slot, UniqueKey, SlotGroup …).  We do this here rather
		// than in crudCalculateDependentKeys so that normal Schema-row tab clicks
		// (where preserving the child selection is correct) are unaffected.
		for (const [name, dh] of Object.entries(this.context.dhs)) {
			if (name === 'Schema') continue;
			dh.hot.deselectCell();
		}

		// Explicitly re-select the loaded row so that getSelected() returns focus_row
		// reliably when crudCalculateDependentKeys reads it below.  Without this,
		// getSelected() may return null or a stale row index in some timing scenarios
		// (e.g. if the file-chooser dialog caused the HOT to deselect), which would
		// leave schema_id=null in the FK cascade and cause the Field tab to show no rows.
		dh_schema.hot.selectCell(focus_row, 0);

		// Refresh schema-scoped menus (SchemaClassMenu, SchemaSlotMenu, etc.) AFTER
		// selectCell so that getSchemaEditorSelectedSchema() reads the correct row and
		// filters class/slot/enum lists to the just-loaded schema.  Calling refreshMenus
		// before selectCell would use current_selection[0] = null, which falls back to
		// 'DH_LinkML' and excludes all loaded-schema classes from SchemaClassMenu --
		// leaving the Class tab's is_a dropdown empty.
		this.context.schemaEditor.refreshMenus();

		if (locales) {
			this.context.schemaEditor?._refreshTranslationTab(loaded_schema_name);
		}

		// Re-apply concise view to ALL DHs here, after all updateSettings() calls
		// (data load, restoreColWidths, refreshMenus) have reset the hidden-columns
		// plugin state.  refreshTabDisplay only covers the currently-visible tab.
		for (const dh of Object.values(this.context.dhs)) {
			this.context.toolbar?._applyConciseView(dh);
		}

		this.context.crudCalculateDependentKeys(dh_schema.template_name);
		// Clear OWL quality data from any previous import so it does not persist
		// across schema loads.  The OWL import wizard re-sets these after this call.
		this._owlDuplicateLabels = [];
		this._owlTypeIssues = [];
		this.renderStatisticsTab();
	};

	setEnumSource(tables, loaded_schema_name, enum_id, source_array, criteria) {
		for (let source of source_array) {
			this.addRowRecord(this.dhs.EnumSource, tables, {
				schema_id:        loaded_schema_name,
				enum_id:          enum_id,
				criteria:         criteria,
				source_ontology:  source.source_ontology,
				is_direct:        source.is_direct,
				source_nodes:     this.getDelimitedString(source.source_nodes),
				include_self:     source.include_self, 
				relationship_types: this.getDelimitedString(source.relationship_types)
			});
		}
	}

	/**
	 * Annotations are currently possible on schema, class, slot, slot_usage and attribute.
	 * source_obj often doesn't have schema_name, class_name, slot_name so they are parameters.
	 * 
	 */ 
	checkForAnnotations(tables, schema_name, class_name, slot_name, annotation_type, source_obj) {
		// For now DH annotations only apply to slots, slot_usages, and class.attributes
		if (source_obj.annotations) {
			let dh_annotation = this.context.dhs.Annotation;
			let base_record = {
				schema_id: schema_name,
				annotation_type: annotation_type,
			}
			switch (annotation_type) {
			case 'schema':
				break;
			case 'class':
				base_record.class_name = class_name;
				break;
			case 'slot':
				base_record.slot_name = slot_name;
				break;
			case 'slot_usage':
			case 'attribute':
				base_record.class_name = class_name;
				base_record.slot_name = slot_name;
				break;
			}
			for (let [tag] of Object.entries(source_obj.annotations)) {
				const rawVal = getAnnotationValue(source_obj.annotations, tag);
				let record = Object.assign(base_record, {
					annotation_type: annotation_type,
					name:  tag,
					// Object-valued annotations cannot be edited via UI; display as JSON text.
					value: (rawVal !== null && typeof rawVal === 'object') ? JSON.stringify(rawVal) : rawVal
				});
				// NORMALLY name: would be key: but current problem is that header in
				// schema_editor tables is using [text] as slot_group for a field
				// yields that if that [text] is a slot name, then title is being
				// looked up as a SLOT rather than as an enumeration - because DH code
				// doesn’t have enumeration yet...
				this.addRowRecord(dh_annotation, tables, record);
			};
		}
	}

	/** The slot object, and the Class.slot_usage object (which gets to enhance
	 * add attributes to a slot but not override existing slot attributes) are
	 * identical in potential attributes, so construct the same object for both
	 * 
	 * slot_obj may contain annotations, in which case they get added to
	 * annotations table
	 */ 
	addSlotRecord(dh, tables, schema_name, class_name, slot_type, slot_key, slot_obj) {

		let slot_record = {
			schema_id:   schema_name,
			slot_type:   slot_type, // slot or slot_usage or annotation
			name:        slot_key,

			// For slots associated with a table by slot_usage or attribute.
			// Only include class_id when the target DH has that column (ClassSlot
			// does; the schema-level Slot DH does not).
			...('class_id' in (dh.slot_name_to_column ?? {}) ? { class_id: class_name } : {}),
			rank:        slot_obj.rank, 
			slot_group:  slot_obj.slot_group || '',
			inlined:     slot_obj.inlined ?? null,
			inlined_as_list: slot_obj.inlined_as_list ?? null,

			slot_uri:    slot_obj.slot_uri,
			title:       slot_obj.title,
			range:       slot_obj.range || this.getDelimitedString(slot_obj.any_of, 'range'),
			unit:        slot_obj.unit?.ucum_code || '', // See https://linkml.io/linkml-model/latest/docs/UnitOfMeasure/
			required:    slot_obj.required ?? null,
			recommended: slot_obj.recommended ?? null,
			description: slot_obj.description,
			aliases:     slot_obj.aliases,
			identifier:  slot_obj.identifier ?? null,
			multivalued: slot_obj.multivalued ?? null,
			...getNumericConstraints(slot_obj, this.schema),
			minimum_cardinality: slot_obj.minimum_cardinality,
			maximum_cardinality: slot_obj.maximum_cardinality,
			pattern:     slot_obj.pattern,
			//NOTE that structured_pattern's partial_match and interpolated parameters are ignored.
			structured_pattern: slot_obj.structured_pattern?.syntax || '',
			ifabsent:    slot_obj.ifabsent,
			equals_expression: slot_obj.equals_expression,
			todos:       this.getDelimitedString(slot_obj.todos), 
			exact_mappings: this.getDelimitedString(slot_obj.exact_mappings),
			comments:    this.getDelimitedString(slot_obj.comments),
			examples:    this.getDelimitedString(slot_obj.examples, 'value'),
			version:     slot_obj.version,
			notes:       slot_obj.notes
		};
		this.addRowRecord(dh, tables, slot_record);

		// Slot type can be 'slot' or 'slot_usage' or 'attribute' here.
		if (slot_type === 'slot_usage')
			this.checkForAnnotations(tables, schema_name, class_name, slot_key, 'slot_usage', slot_obj);
		else if (slot_type === 'attribute')
			this.checkForAnnotations(tables, schema_name, class_name, slot_key, 'attribute', slot_obj);
	};

	/**
	 * Returns value as is if it isn't an array, but if it is, returns it as
	 * semi-colon delimited list.
	 * @param {Array or String} to convert into semi-colon delimited list.
	 * @param {String} filter_attribute: A some lists contain objects 
	 */
	getDelimitedString(value, filter_attribute = null) {
		if (Array.isArray(value)) {
			if (filter_attribute) {
				return value
					.map((item) =>
						item !== null && typeof item === 'object'
							? item[filter_attribute]
							: item
					)
					.filter((item) => item !== undefined && item !== null)
					.join(MULTIVALUED_DELIMITER);
			}
			return value.join(MULTIVALUED_DELIMITER);
		}
		return value;
	}


	setToBoolean(value) {
		if (typeof value === 'boolean') return value;
		if (value === null || value === undefined) return false;
		return value.toLowerCase() === 'true';
	}

	deleteRowsByKeys(class_name, keys) {
		let rows = this.context.crudFindAllRowsByKeyVals(class_name, keys);
		this.context.crudDeleteRowsByPhysical(class_name, rows);
	};

	/**
	 * Open the "Copy to Schema" modal for selected rows in the given DH instance.
	 * Populates the target schema selector, analyses dependencies, then shows
	 * a summary of what will be copied before the user confirms.
	 */
	openCopyToSchemaModal(sourceDh) {
		if (sourceDh.template_name === 'Schema') {
			dhAlert(
				'Copying whole schemas is not supported here. Only parts of a schema (tables, fields, enumerations, etc.) can be copied to another schema.\n\n' +
				'To make a visible copy of an entire schema, load it a second time from its source file -- it will appear as a separate row.'
			);
			return;
		}

		// Collect unique non-empty physical rows from all selection ranges.
		const selection = sourceDh.hot.getSelected() || [];
		const physRowSet = new Set();
		for (const [r1, , r2] of selection) {
			const lo = Math.min(r1, r2);
			const hi = Math.max(r1, r2);
			for (let vr = lo; vr <= hi; vr++) {
				const pr = sourceDh.hot.toPhysicalRow(vr);
				if (!sourceDh.hot.isEmptyRow(pr)) physRowSet.add(pr);
			}
		}
		if (physRowSet.size === 0) {
			dhAlert('Please select one or more non-empty rows to copy.');
			return;
		}
		const physRows = [...physRowSet];

		// On the Field tab, all selected rows must share the same slot_type.
		// Mixing types (e.g. slot_usage + attribute) in one copy operation is not
		// supported -- the copy logic treats all rows identically.
		if (sourceDh.template_name === 'Slot' && sourceDh.slot_type_column !== undefined) {
			const types = new Set(
				physRows.map(pr => sourceDh.hot.getSourceDataAtCell(pr, sourceDh.slot_type_column))
					.filter(t => t != null && t !== '')
			);
			if (types.size > 1) {
				dhAlert(
					`The selected fields have mixed types: ${[...types].join(', ')}.\n\n` +
					'Copy fields can only process one field type at a time. ' +
					'Please select only slot_usage rows, only attribute rows, or only slot rows and try again.'
				);
				return;
			}
		}

		// Collect ALL source schema IDs from the selected rows (usually just one).
		const sourceSchemaIds = new Set();
		if (sourceDh.schema_name_column !== undefined) {
			for (const pr of physRows) {
				const sid = sourceDh.hot.getSourceDataAtCell(pr, sourceDh.schema_name_column);
				if (sid) sourceSchemaIds.add(sid);
			}
		}
		// Use the first source schema ID for dependency lookups.
		const sourceSchemaId = [...sourceSchemaIds][0] ?? null;

		// Collect schema names from the Schema tab.
		const dh_schema = this.context.dhs.Schema;
		const schemaNames = [];
		for (let pr = 0; pr < dh_schema.hot.countSourceRows(); pr++) {
			if (dh_schema.hot.isEmptyRow(pr)) continue;
			const name = dh_schema.hot.getSourceDataAtCell(pr, dh_schema.slot_name_column);
			if (name) schemaNames.push(name);
		}
		if (schemaNames.length === 0) {
			dhAlert('No schemas found. Please create a target schema first.');
			return;
		}

		// Populate the target schema select; disable source schema(s) to prevent
		// copying rows back to the schema they came from.
		const $select = $('#copy-to-schema-select').empty();
		for (const name of schemaNames) {
			const isSource = sourceSchemaIds.has(name);
			const label = isSource ? `${name} (source)` : name;
			const opt = $('<option>').val(name).text(label);
			if (isSource) opt.prop('disabled', true);
			$select.append(opt);
		}
		// Default to the first schema that isn't a source.
		const nonSource = schemaNames.find(n => !sourceSchemaIds.has(n));
		if (nonSource) $select.val(nonSource);

		// If there are no selectable targets, inform the user.
		if (!nonSource) {
			dhAlert('No other schemas available to copy to. Please create a target schema first.');
			return;
		}

		// Set the field-list header with count and source schema name.
		const schemaLabel = [...sourceSchemaIds].join(', ');
		$('#copy-parent-deps-label').text(
			`These ${this.context.applyDhTerms('{{slot}}')}(s) will be copied from ${schemaLabel}:`
		);
		$('#copy-to-schema-title').text(this.context.applyDhTerms('Copy {{slots}} to {{schema}}'));
		$('#copy-to-class-label').text(this.context.applyDhTerms('Copy to {{class}}:'));
		$('#copy-include-picklists-label').text(this.context.applyDhTerms('Copy {{enums}} and {{permissible values}}'));
		$('#copy-dependent-records-label').text(this.context.applyDhTerms('Copy dependent {{class}} records'));

		// Persist state for use when the confirm button is clicked.
		this._copyState = { sourceDh, physRows, sourceSchemaId };

		// Detect whether any selected rows carry a class_id (slot_usage, attribute,
		// SlotGroup, etc.).  If so, show a "Copy to table" selector so the user can
		// pick which class in the target schema should own the copied rows.
		const classIdCol = sourceDh.slot_name_to_column['class_id'];
		const hasClassId = classIdCol !== undefined && physRows.some(pr => {
			const v = sourceDh.hot.getSourceDataAtCell(pr, classIdCol);
			return v != null && v !== '';
		});
		this._copyState.hasClassId = hasClassId;

		// Collect unique source class IDs in the order they appear in the selection.
		const sourceClassIds = [];
		if (classIdCol !== undefined) {
			const seen = new Set();
			for (const pr of physRows) {
				const v = sourceDh.hot.getSourceDataAtCell(pr, classIdCol);
				if (v && !seen.has(v)) { seen.add(v); sourceClassIds.push(v); }
			}
		}

		const updateClassSelect = (targetSchema) => {
			if (!hasClassId || !targetSchema) {
				$('#copy-to-class-row').hide();
				return;
			}
			// Build the set of class names that already exist in the target schema.
			const classDh = this.context.dhs['Class'];
			const targetClassNames = new Set();
			if (classDh) {
				const nameCol   = classDh.slot_name_to_column['name'];
				const schemaCol = classDh.slot_name_to_column['schema_id'];
				for (let pr = 0; pr < classDh.hot.countSourceRows(); pr++) {
					if (classDh.hot.isEmptyRow(pr)) continue;
					if (schemaCol !== undefined &&
							classDh.hot.getSourceDataAtCell(pr, schemaCol) !== targetSchema) continue;
					const name = nameCol !== undefined
						? classDh.hot.getSourceDataAtCell(pr, nameCol) : null;
					if (name) targetClassNames.add(name);
				}
			}
			const $classSelect = $('#copy-to-class-select').empty();
			const newSuffix = this.context.applyDhTerms(' (new {{class}})');
			// Source class(es) first. If the class doesn't yet exist in the target
			// schema, append "(new table)" (or the active-mode equivalent) so the
			// user knows it will be created alongside the copied rows.
			const sourceClassSet = new Set(sourceClassIds);
			for (const srcClass of sourceClassIds) {
				const label = targetClassNames.has(srcClass) ? srcClass : srcClass + newSuffix;
				$classSelect.append($('<option>').val(srcClass).text(label));
			}
			// Then remaining classes that exist in the target but weren't sources.
			for (const name of targetClassNames) {
				if (!sourceClassSet.has(name)) {
					$classSelect.append($('<option>').val(name).text(name));
				}
			}
			$classSelect.prop('selectedIndex', 0);
			$('#copy-to-class-row').show();
		};

		// Refresh the dependency summary whenever the target schema or class changes.
		const updateDeps = () => {
			const targetSchema = $select.val();
			const targetClass  = hasClassId ? ($('#copy-to-class-select').val() || null) : null;
			if (!targetSchema) {
				$('#copy-parent-deps-row').hide();
				$('#copy-table-records-section').hide();
				$('#copy-picklists-section').hide();
				return;
			}

			const pvTabName = Object.keys(this.context.relations['Enum']?.child || {})[0] || null;
			const PICKLIST_TABS = new Set(['Picklists', 'Picklist choices']);
			const PICKLIST_TARGET_TABS = new Set(['Enum', pvTabName].filter(Boolean));
			const sourceIsEnum = sourceDh.template_name === 'Enum';
			const isPicklistDep = d => PICKLIST_TABS.has(d.tabName);
			const isPicklistSub = s => PICKLIST_TARGET_TABS.has(s.targetTabName);

			// Deps from directly selected rows.
			const allDeps = this._analyzeCopyDependencies(sourceDh, physRows, sourceSchemaId, targetSchema, { targetClassId: targetClass });
			const parentDepsFromSelected = allDeps.filter(d => !isPicklistDep(d));
			// When copying Enums, their PVs are Section-2 subordinates; for all other
			// source tabs, Enum/PV deps (via `range`) go to Section 3.
			const picklistDepsFromSelected = sourceIsEnum ? [] : allDeps.filter(d => isPicklistDep(d));

			// Subordinate child records.
			const allSubs = this._analyzeSubordinates(sourceDh, physRows, sourceSchemaId, targetSchema);
			const tableSubs = sourceIsEnum ? allSubs : allSubs.filter(s => !isPicklistSub(s));
			const picklistSubsFromSubs = sourceIsEnum ? [] : allSubs.filter(s => isPicklistSub(s));

			// Transitive deps of table-subs (e.g. Enums from child Slot `range` fields).
			const allSubDeps = this._computeSubDeps(tableSubs, sourceSchemaId, targetSchema);

			// Remove back-references to the rows being copied themselves.
			const selectedNamesInSource = new Set();
			const srcNameCol = sourceDh.slot_name_to_column['name'];
			if (srcNameCol !== undefined) {
				for (const pr of physRows) {
					const n = sourceDh.hot.getSourceDataAtCell(pr, srcNameCol);
					if (n) selectedNamesInSource.add(n);
				}
			}
			const filteredSubDeps = allSubDeps.filter(d =>
				!(d.targetTabName === sourceDh.template_name && selectedNamesInSource.has(d.name))
			);
			const parentSubDeps = filteredSubDeps.filter(d => !isPicklistDep(d));
			const picklistSubDeps = filteredSubDeps.filter(d => isPicklistDep(d));

			// Deduplication helper.
			const dedup = (list) => {
				const seen = new Set();
				return list.filter(d => {
					const key = `${d.targetTabName}:${d.name}`;
					if (seen.has(key)) return false;
					seen.add(key);
					return true;
				});
			};

			const allParentDeps = dedup([...parentDepsFromSelected, ...parentSubDeps]);
			const allPicklistDeps = dedup([...picklistDepsFromSelected, ...picklistSubDeps, ...picklistSubsFromSubs]);
			const parentDepKeys = new Set(allParentDeps.map(d => `${d.targetTabName}:${d.name}`));
			const allTableSubs = tableSubs.filter(s => !parentDepKeys.has(`${s.targetTabName}:${s.name}`));

			// Translate a raw tabName (DH-mode key or class title) to a display label.
			const _sectionTermKey = {
				'Schema field':    'schema slot',
				'Table':           'Class',
				'Table section':   'SlotGroup',
				'Picklists':       'Enum',
				'Picklist choices':'PermissibleValue',
			};
			const _terms = this.context.getDhTermVars();
			const _cap = s => s.charAt(0).toUpperCase() + s.slice(1);
			const sectionLabel = s => {
				const key = _sectionTermKey[s];
				const raw = key ? (_terms[key] ?? s) : (_terms[s] ?? s);
				return _cap(String(raw));
			};

			// Render section headers + item names as divs (matches picklist line height).
			// firstSection, if given, is placed at the top of the ordering.
			const renderItemTable = (list, firstSection = null) => {
				const sectionOrder = ['Schema field', 'Table', 'Table section', 'Picklists', 'Picklist choices'];
				if (firstSection && !sectionOrder.includes(firstSection)) sectionOrder.unshift(firstSection);
				else if (firstSection) { sectionOrder.splice(sectionOrder.indexOf(firstSection), 1); sectionOrder.unshift(firstSection); }
				for (const d of list) {
					if (!sectionOrder.includes(d.tabName)) sectionOrder.push(d.tabName);
				}
				const grouped = {};
				for (const d of list) { (grouped[d.tabName] ??= []).push(d); }
				let html = '';
				for (const section of sectionOrder) {
					if (!grouped[section]) continue;
					const items = grouped[section].sort((a, b) => a.name.localeCompare(b.name));
					const total = items.reduce((sum, d) => sum + d.rowCount, 0);
					html += `<div class="mb-1"><strong>${sectionLabel(section)} (${total})</strong></div>`;
					for (const d of items) {
						html += `<div class="mb-0" style="padding-left:1em">${d.name}</div>`;
					}
				}
				return html;
			};

			// Render section-header divs only (count in header, no item rows).
			const renderSummaryTable = (list) => {
				const sectionOrder = ['Schema field', 'Table', 'Table section', 'Picklists', 'Picklist choices'];
				for (const s of list) {
					if (!sectionOrder.includes(s.tabName)) sectionOrder.push(s.tabName);
				}
				const grouped = {};
				for (const s of list) { (grouped[s.tabName] ??= []).push(s); }
				let html = '';
				for (const section of sectionOrder) {
					if (!grouped[section]) continue;
					const total = grouped[section].reduce((sum, s) => sum + s.rowCount, 0);
					html += `<div class="mb-1"><strong>${sectionLabel(section)} (${total})</strong></div>`;
				}
				return html;
			};

			// --- Section 1: Selected rows + parent records (always copied, always shown) ---
			// Build one dep entry per selected row so they appear at the top of the list.
			const sourceTabTitle = this.context.template.current.schema.classes[sourceDh.template_name]?.title
				|| sourceDh.template_name;

			// Detect name conflicts: slot names that already exist in the target schema/class.
			const conflictNames = new Set();
			if (srcNameCol !== undefined) {
				const tSchemaCol = sourceDh.slot_name_to_column['schema_id'];
				const tClassCol  = sourceDh.slot_name_to_column['class_id'];
				for (let pr2 = 0; pr2 < sourceDh.hot.countSourceRows(); pr2++) {
					if (sourceDh.hot.isEmptyRow(pr2)) continue;
					if (tSchemaCol !== undefined &&
							sourceDh.hot.getSourceDataAtCell(pr2, tSchemaCol) !== targetSchema) continue;
					if (targetClass && tClassCol !== undefined &&
							sourceDh.hot.getSourceDataAtCell(pr2, tClassCol) !== targetClass) continue;
					const n = sourceDh.hot.getSourceDataAtCell(pr2, srcNameCol);
					if (n) conflictNames.add(n);
				}
			}

			const selectedDeps = physRows.map(pr => {
				const name = srcNameCol !== undefined
					? (sourceDh.hot.getSourceDataAtCell(pr, srcNameCol) || `Row ${pr}`)
					: `Row ${pr}`;
				return { tabName: sourceTabTitle, name, rowCount: 1, hasConflict: conflictNames.has(name) };
			});

			// Render selected rows; conflicts get a checked "overwrite" checkbox.
			const selsSorted = [...selectedDeps].sort((a, b) => a.name.localeCompare(b.name));
			let selHtml = `<div class="mb-1"><strong>${sectionLabel(sourceTabTitle)} (${selectedDeps.length})</strong></div>`;
			for (const d of selsSorted) {
				if (d.hasConflict) {
					const safeName = d.name.replace(/"/g, '&quot;');
					selHtml += `<div class="mb-0" style="padding-left:1em">` +
						`<label class="mb-0"><input type="checkbox" class="slot-overwrite-checkbox" checked ` +
						`data-slot="${safeName}"> ${d.name} ` +
						`<span class="text-warning small">(exists -- overwrite)</span></label></div>`;
				} else {
					selHtml += `<div class="mb-0" style="padding-left:1em">${d.name}</div>`;
				}
			}
			const parentDepsHtml = allParentDeps.length ? renderItemTable(allParentDeps) : '';
			$('#copy-parent-deps-list').html(selHtml + parentDepsHtml);
			$('#copy-parent-deps-row').show();

			// --- Section 2: Dependent table records ---
			if (allTableSubs.length === 0) {
				$('#copy-table-records-section').hide();
			} else {
				$('#copy-table-records-list').html(renderSummaryTable(allTableSubs));
				$('#copy-table-records-section').show();
			}

			// --- Section 3: Picklists + per-PV checkboxes ---
			// Hide when Section 2 already contains enums/PVs (e.g. source is the
			// Enum tab -- PVs appear as Section-2 subordinates) or when there are
			// simply no picklist deps to display.
			if (allPicklistDeps.length === 0 || allTableSubs.some(s => isPicklistSub(s))) {
				$('#copy-picklists-section').hide();
			} else {
				const enumDeps = allPicklistDeps.filter(d => d.tabName === 'Picklists');
				const pvDepsByEnum = new Map();
				allPicklistDeps.filter(d => d.tabName === 'Picklist choices')
					.forEach(d => pvDepsByEnum.set(d.name, d));

				let html = '';
				for (const enumDep of enumDeps) {
					const enumName = enumDep.name;
					const safeEnum = enumName.replace(/"/g, '&quot;');
					const pvDep = pvDepsByEnum.get(enumName);
					const count = pvDep ? pvDep.records.length : 0;
					html += `<div class="mb-1"><label class="mb-0"><input type="checkbox" class="enum-copy-checkbox" checked data-enum="${safeEnum}"> <strong>${enumName}</strong>${count ? ` (${count})` : ''}</label></div>`;
					if (pvDep) {
						for (const record of pvDep.records) {
							const pvText = record.text ?? '';
							const pvLabel = record.title || pvText;
							const safePv = pvText.replace(/"/g, '&quot;');
							html += `<div class="ml-3"><label class="mb-0"><input type="checkbox" class="pv-copy-checkbox" checked data-enum="${safeEnum}" data-pv="${safePv}"> ${pvLabel}</label></div>`;
						}
					}
				}
				$('#copy-picklists-list').html(html);
				// Unchecking an enum disables and grays its PV checkboxes.
				$('#copy-picklists-list').off('change.enumToggle').on('change.enumToggle', '.enum-copy-checkbox', function () {
					const enumName = $(this).data('enum');
					const on = $(this).is(':checked');
					$('#copy-picklists-list .pv-copy-checkbox')
						.filter(function () { return $(this).data('enum') === enumName; })
						.prop('disabled', !on)
						.closest('label').css('opacity', on ? '' : 0.5);
				});
				$('#copy-picklists-section').show();
			}
		};
		$select.off('change.copySchema').on('change.copySchema', () => {
			updateClassSelect($select.val());
			updateDeps();
		});
		$('#copy-to-class-select').off('change.copyClass').on('change.copyClass', updateDeps);
		updateClassSelect(nonSource);
		updateDeps();

		$('#copy-to-schema-modal').modal('show');
	}

	/**
	 * Build a { slot_name: value } record dict for a single physical row
	 * in a DH instance, omitting null / empty values.
	 */
	_gatherRowRecord(dh, physRow) {
		const record = {};
		for (const [colStr, slot] of Object.entries(dh.slots)) {
			const val = dh.hot.getSourceDataAtCell(physRow, parseInt(colStr));
			if (val !== null && val !== undefined && val !== '') {
				record[slot.name] = val;
			}
		}
		return record;
	}

	/**
	 * Analyse which dependency rows must accompany the selected rows to the
	 * target schema.  Returns an array of dependency descriptors:
	 *   { tabName, targetTabName, name, rowCount, records }
	 * where `records` are already mutated to use schema_id = targetSchema.
	 *
	 * Dependencies detected:
	 *   - class_id FK → Class row
	 *   - enum_id FK  → Enum row + its PermissibleValues
	 *   - slot_usage  → base Slot row (slot_type = 'slot')
	 *   - range attr  → Enum row + its PermissibleValues (if range names an Enum)
	 *   - Enum source → auto-include PermissibleValues for every selected Enum row
	 */
	_analyzeCopyDependencies(sourceDh, physRows, sourceSchemaId, targetSchema, options = {}) {
		// Find the permissible-value tab name dynamically from the Enum's child relation.
		const pvTabName = Object.keys(this.context.relations['Enum']?.child || {})[0] || null;

		const deps = [];
		const seenDeps = new Set();
		const seenPVs = new Set();

		// Pre-compute base slot names already present in the selection so they
		// are not duplicated in the dependencies list.
		const selectedBaseSlotNames = new Set();
		if (sourceDh.template_name === 'Slot') {
			const typeCol = sourceDh.slot_name_to_column['slot_type'];
			const nameCol = sourceDh.slot_name_to_column['name'];
			if (typeCol !== undefined && nameCol !== undefined) {
				for (const pr of physRows) {
					if (sourceDh.hot.getSourceDataAtCell(pr, typeCol) === 'slot') {
						const n = sourceDh.hot.getSourceDataAtCell(pr, nameCol);
						if (n) selectedBaseSlotNames.add(n);
					}
				}
			}
		}

		const addClassDep = (className) => {
			const key = `Class:${className}`;
			if (seenDeps.has(key)) return;
			seenDeps.add(key);
			if (this.context.crudFindAllRowsByKeyVals('Class', { schema_id: targetSchema, name: className }).length > 0) return;
			const srcRows = this.context.crudFindAllRowsByKeyVals('Class', { schema_id: sourceSchemaId, name: className });
			if (srcRows.length === 0) return;
			const dh = this.context.dhs['Class'];
			deps.push({
				tabName: 'Table', targetTabName: 'Class', name: className,
				rowCount: srcRows.length,
				records: srcRows.map(pr => { const r = this._gatherRowRecord(dh, pr); r.schema_id = targetSchema; return r; }),
			});
		};

		const addEnumPVsDep = (enumName) => {
			if (!pvTabName) return;
			const key = `PVs:${enumName}`;
			if (seenPVs.has(key)) return;
			seenPVs.add(key);
			// Skip if target already has permissible values for this enum.
			if (this.context.crudFindAllRowsByKeyVals(pvTabName, { schema_id: targetSchema, enum_id: enumName }).length > 0) return;
			const pvDh = this.context.dhs[pvTabName];
			if (!pvDh) return;
			const srcRows = this.context.crudFindAllRowsByKeyVals(pvTabName, { schema_id: sourceSchemaId, enum_id: enumName });
			if (srcRows.length === 0) return;
			deps.push({
				tabName: 'Picklist choices', targetTabName: pvTabName, name: enumName,
				rowCount: srcRows.length,
				records: srcRows.map(pr => { const r = this._gatherRowRecord(pvDh, pr); r.schema_id = targetSchema; return r; }),
			});
		};

		const addEnumDep = (enumName) => {
			const key = `Enum:${enumName}`;
			if (seenDeps.has(key)) return;
			seenDeps.add(key);
			const enumMissing = this.context.crudFindAllRowsByKeyVals('Enum', { schema_id: targetSchema, name: enumName }).length === 0;
			if (enumMissing) {
				const srcRows = this.context.crudFindAllRowsByKeyVals('Enum', { schema_id: sourceSchemaId, name: enumName });
				if (srcRows.length > 0) {
					const dh = this.context.dhs['Enum'];
					deps.push({
						tabName: 'Picklists', targetTabName: 'Enum', name: enumName,
						rowCount: srcRows.length,
						records: srcRows.map(pr => { const r = this._gatherRowRecord(dh, pr); r.schema_id = targetSchema; return r; }),
					});
				}
			}
			// Always bring permissible values along with the enum.
			addEnumPVsDep(enumName);
		};

		const addBaseSlotDep = (slotName) => {
			// Skip if the base slot is already part of the selection being copied.
			if (selectedBaseSlotNames.has(slotName)) return;
			const key = `BaseSlot:${slotName}`;
			if (seenDeps.has(key)) return;
			seenDeps.add(key);
			if (this.context.crudFindAllRowsByKeyVals('Slot', { schema_id: targetSchema, slot_type: 'slot', name: slotName }).length > 0) return;
			const srcRows = this.context.crudFindAllRowsByKeyVals('Slot', { schema_id: sourceSchemaId, slot_type: 'slot', name: slotName });
			if (srcRows.length === 0) return;
			const dh = this.context.dhs['Slot'];
			deps.push({
				tabName: 'Schema field', targetTabName: 'Slot', name: slotName,
				rowCount: srcRows.length,
				records: srcRows.map(pr => { const r = this._gatherRowRecord(dh, pr); r.schema_id = targetSchema; return r; }),
			});
		};


		for (const physRow of physRows) {
			// class_id FK dependency (Slot slot_usage/attribute, SlotGroup, UniqueKey tabs).
			// Use the caller-supplied targetClassId override when provided (the user
			// chose a different class in the target schema via "Copy to table").
			const classIdCol = sourceDh.slot_name_to_column['class_id'];
			if (classIdCol !== undefined) {
				const srcClassId = sourceDh.hot.getSourceDataAtCell(physRow, classIdCol);
				const classId = options.targetClassId ?? srcClassId;
				if (classId) addClassDep(classId);
			}

			// enum_id FK dependency (PermissibleValue tab).
			const enumIdCol = sourceDh.slot_name_to_column['enum_id'];
			if (enumIdCol !== undefined) {
				const enumId = sourceDh.hot.getSourceDataAtCell(physRow, enumIdCol);
				if (enumId) addEnumDep(enumId);
			}

			// Slot-tab-specific dependencies.
			if (sourceDh.template_name === 'Slot') {
				const typeCol = sourceDh.slot_name_to_column['slot_type'];
				const nameCol = sourceDh.slot_name_to_column['name'];

				// Base slot required for slot_usage rows (suppressed when that base
				// slot is already in the selection).
				if (typeCol !== undefined && nameCol !== undefined) {
					const slotType = sourceDh.hot.getSourceDataAtCell(physRow, typeCol);
					const slotName = sourceDh.hot.getSourceDataAtCell(physRow, nameCol);
					if (slotType === 'slot_usage' && slotName) addBaseSlotDep(slotName);
				}


				// `range` attribute that names an Enum → Enum + PermissibleValues.
				// slot_usage rows often don't set `range` directly -- they inherit it
				// from the base slot (slot_type='slot', same name).  Fall back to the
				// base slot's range when the current row has no range of its own.
				const rangeCol = sourceDh.slot_name_to_column['range'];
				if (rangeCol !== undefined) {
					let rangeVal = sourceDh.hot.getSourceDataAtCell(physRow, rangeCol);
					if (!rangeVal && typeCol !== undefined && nameCol !== undefined) {
						const slotType = sourceDh.hot.getSourceDataAtCell(physRow, typeCol);
						const slotName = sourceDh.hot.getSourceDataAtCell(physRow, nameCol);
						if (slotType === 'slot_usage' && slotName) {
							const baseDh = this.context.dhs['Slot'];
							const baseRangeCol = baseDh?.slot_name_to_column['range'];
							if (baseDh && baseRangeCol !== undefined) {
								const baseRows = this.context.crudFindAllRowsByKeyVals('Slot', {
									schema_id: sourceSchemaId, slot_type: 'slot', name: slotName,
								});
								if (baseRows.length > 0) {
									rangeVal = baseDh.hot.getSourceDataAtCell(baseRows[0], baseRangeCol);
								}
							}
						}
					}
					if (rangeVal) {
						// The range column may hold a MULTIVALUED_DELIMITER-delimited list when the
						// slot uses any_of: [{range: A}, {range: B}].  Check each part.
						const rangeNames = rangeVal.split(MULTIVALUED_DELIMITER).map(s => s.trim()).filter(Boolean);
						for (const rn of rangeNames) {
							const isEnum = sourceSchemaId
								? this.context.crudFindAllRowsByKeyVals('Enum', { schema_id: sourceSchemaId, name: rn }).length > 0
								: false;
							if (isEnum) addEnumDep(rn);
						}
					}
				}
			}

			// When copying Enum rows directly, auto-include their PermissibleValues.
			if (sourceDh.template_name === 'Enum') {
				const nameCol = sourceDh.slot_name_to_column['name'];
				if (nameCol !== undefined) {
					const enumName = sourceDh.hot.getSourceDataAtCell(physRow, nameCol);
					if (enumName) addEnumPVsDep(enumName);
				}
			}
		}

		return deps;
	}

	/**
	 * Find all direct child (subordinate) rows for the selected physRows.
	 * Uses relations[srcTab].child to discover which tabs have FK references
	 * back to the source tab, then collects those rows grouped by parent key.
	 *
	 * Returns an array of dep objects in the same shape as _analyzeCopyDependencies
	 * so both lists can be rendered and executed identically.
	 */
	_analyzeSubordinates(sourceDh, physRows, sourceSchemaId, targetSchema) {
		const srcTabName = sourceDh.template_name;
		const childRelations = this.context.relations[srcTabName]?.child ?? {};
		if (Object.keys(childRelations).length === 0) return [];

		// Canonical display-section names (same as _analyzeCopyDependencies).
		const pvTabName = Object.keys(this.context.relations['Enum']?.child || {})[0] || null;
		const TAB_DISPLAY = {
			Slot:      'Schema field',
			Class:     'Table',
			Enum:      'Picklists',
		};
		if (pvTabName) TAB_DISPLAY[pvTabName] = 'Picklist choices';

		const subordinates = [];
		const seenKeys = new Set();

		for (const [childTabName, fkMapping] of Object.entries(childRelations)) {
			const childDh = this.context.dhs[childTabName];
			if (!childDh) continue;

			// fkMapping: { [parent_slot_name]: child_fk_slot_name }
			// e.g. Class → Slot: { 'name': 'class_id' }

			for (const physRow of physRows) {
				// Resolve the filter that selects child rows belonging to this parent row.
				const childFilter = { schema_id: sourceSchemaId };
				let canSearch = true;

				for (const [parentSlot, childFkSlot] of Object.entries(fkMapping)) {
					const col = sourceDh.slot_name_to_column[parentSlot];
					if (col === undefined) { canSearch = false; break; }
					const val = sourceDh.hot.getSourceDataAtCell(physRow, col);
					if (!val) { canSearch = false; break; }
					childFilter[childFkSlot] = val;
				}
				if (!canSearch) continue;

				const dedupKey = `sub:${childTabName}:${JSON.stringify(childFilter)}`;
				if (seenKeys.has(dedupKey)) continue;
				seenKeys.add(dedupKey);

				const childRows = this.context.crudFindAllRowsByKeyVals(childTabName, childFilter);
				if (childRows.length === 0) continue;

				// Group display name: the non-schema-id FK values joined.
				const groupName = Object.entries(childFilter)
					.filter(([k]) => k !== 'schema_id')
					.map(([, v]) => v)
					.join(' / ');

				const displayName = TAB_DISPLAY[childTabName] ?? childTabName;

				subordinates.push({
					tabName: displayName,
					targetTabName: childTabName,
					name: groupName,
					rowCount: childRows.length,
					_physRows: childRows,
					_childDh: childDh,
					records: childRows.map(pr => {
						const r = this._gatherRowRecord(childDh, pr);
						r.schema_id = targetSchema;
						return r;
					}),
				});
			}
		}

		return subordinates;
	}

	/**
	 * For each subordinate returned by _analyzeSubordinates, run
	 * _analyzeCopyDependencies on its rows to capture transitive dependencies
	 * (e.g. Enums referenced by Slot `range` fields).  Results are deduplicated
	 * across all subs and returned as a flat array.
	 */
	_computeSubDeps(subs, sourceSchemaId, targetSchema) {
		const subDeps = [];
		const seenKey = new Set();
		for (const sub of subs) {
			if (!sub._childDh || !sub._physRows || sub._physRows.length === 0) continue;
			const childDeps = this._analyzeCopyDependencies(
				sub._childDh, sub._physRows, sourceSchemaId, targetSchema
			);
			for (const d of childDeps) {
				const key = `${d.targetTabName}:${d.name}`;
				if (!seenKey.has(key)) {
					seenKey.add(key);
					subDeps.push(d);
				}
			}
		}
		return subDeps;
	}

	/**
	 * Append records (slot_name → value dicts) to a tab by bulk-appending rows
	 * to the underlying HOT source data.
	 */
	_appendRowsToTab(tabName, records) {
		const dh = this.context.dhs[tabName];
		if (!dh || records.length === 0) return;
		const newRows = records.map(record => {
			const rowArr = new Array(dh.slots.length).fill(null);
			for (const [slotName, value] of Object.entries(record)) {
				if (slotName in dh.slot_name_to_column) {
					rowArr[dh.slot_name_to_column[slotName]] = value;
				}
			}
			return rowArr;
		});
		// getSourceData() can return null/undefined entries for HOT's internal
		// minRows placeholders, or all-null arrays for rows inserted via alter()
		// but never populated.  Filter both out so stale empty rows don't
		// accumulate across repeated loadData calls and then sort to the top.
		// Note: HOT stores rows inserted via alter()+setDataAtCell() as plain
		// objects with numeric string keys (not true Arrays), so we must handle
		// both Array rows and plain-object rows.
		const currentData = dh.hot.getSourceData()
			.filter(row => {
				if (row == null) return false;
				if (Array.isArray(row)) {
					return row.some(cell => cell != null && cell !== '');
				}
				// Plain-object row (alter+setDataAtCell): accept if any value is set.
				return Object.values(row).some(cell => cell != null && cell !== '');
			})
			.map(row => {
				if (Array.isArray(row)) return [...row];
				// Convert plain-object row (numeric string keys) to a dense array.
				const arr = new Array(dh.slots.length).fill(null);
				for (const [k, v] of Object.entries(row)) {
					const idx = +k;
					if (!isNaN(idx) && idx < arr.length) arr[idx] = v;
				}
				return arr;
			});
		// HOT 15: loadData() calls initIndexMappers() which resets the row index
		// mapper to identity order, but the multiColumnSorting plugin's afterLoadData
		// hook only re-sorts on the initial load (initialLoad === true).  Every
		// subsequent loadData leaves rows in insertion order with no sort applied,
		// even though the sort-arrow header indicators remain.  Save the active sort
		// config and re-apply it after loadData so the display stays correctly sorted.
		const sortPlugin = dh.hot.getPlugin('multiColumnSorting');
		const prevSortConfig = sortPlugin?.getSortConfig?.() ?? [];
		dh.hot.loadData([...currentData, ...newRows]);
		if (prevSortConfig.length > 0) {
			sortPlugin.sort(prevSortConfig);
		}
	}

	/**
	 * Execute the copy confirmed by the user: write dependency rows first,
	 * then the selected rows, all targeting the chosen schema.
	 */
	executeCopyToSchema() {
		const state = this._copyState;
		if (!state) return;
		const { sourceDh, physRows, sourceSchemaId } = state;
		const targetSchema = $('#copy-to-schema-select').val();
		if (!targetSchema) return;
		// The class select always has a value: either the source class (which
		// _analyzeCopyDependencies will copy to the target if missing) or a class
		// the user explicitly chose from those already in the target schema.
		const targetClass = state.hasClassId
			? ($('#copy-to-class-select').val() || null) : null;

		const pvTabName = Object.keys(this.context.relations['Enum']?.child || {})[0] || null;
		const PICKLIST_TABS = new Set(['Picklists', 'Picklist choices']);
		const PICKLIST_TARGET_TABS = new Set(['Enum', pvTabName].filter(Boolean));
		const sourceIsEnum = sourceDh.template_name === 'Enum';
		const isPicklistDep = d => PICKLIST_TABS.has(d.tabName);
		const isPicklistSub = s => PICKLIST_TARGET_TABS.has(s.targetTabName);

		const allDeps = this._analyzeCopyDependencies(sourceDh, physRows, sourceSchemaId, targetSchema, { targetClassId: targetClass });
		const parentDepsFromSelected = allDeps.filter(d => !isPicklistDep(d));
		const picklistDepsFromSelected = sourceIsEnum ? [] : allDeps.filter(d => isPicklistDep(d));

		const allSubs = this._analyzeSubordinates(sourceDh, physRows, sourceSchemaId, targetSchema);
		const tableSubs = sourceIsEnum ? allSubs : allSubs.filter(s => !isPicklistSub(s));
		const picklistSubsFromSubs = sourceIsEnum ? [] : allSubs.filter(s => isPicklistSub(s));

		const allSubDeps = this._computeSubDeps(tableSubs, sourceSchemaId, targetSchema);

		const selectedNamesInSource = new Set();
		const srcNameCol = sourceDh.slot_name_to_column['name'];
		if (srcNameCol !== undefined) {
			for (const pr of physRows) {
				const n = sourceDh.hot.getSourceDataAtCell(pr, srcNameCol);
				if (n) selectedNamesInSource.add(n);
			}
		}
		const filteredSubDeps = allSubDeps.filter(d =>
			!(d.targetTabName === sourceDh.template_name && selectedNamesInSource.has(d.name))
		);
		const parentSubDeps = filteredSubDeps.filter(d => !isPicklistDep(d));
		const picklistSubDeps = filteredSubDeps.filter(d => isPicklistDep(d));

		const dedup = (list) => {
			const seen = new Set();
			return list.filter(d => {
				const key = `${d.targetTabName}:${d.name}`;
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			});
		};

		const allParentDeps = dedup([...parentDepsFromSelected, ...parentSubDeps]);
		const allPicklistDeps = dedup([...picklistDepsFromSelected, ...picklistSubDeps, ...picklistSubsFromSubs]);
		const parentDepKeys = new Set(allParentDeps.map(d => `${d.targetTabName}:${d.name}`));
		const allTableSubs = tableSubs.filter(s => !parentDepKeys.has(`${s.targetTabName}:${s.name}`));

		const includeTableRecords = $('#copy-include-table-records').is(':checked');
		const includePicklists = $('#copy-include-picklists').is(':checked');

		// Gather the selected records HERE -- before any _appendRowsToTab call --
		// because each _appendRowsToTab call filters out empty HOT minRows phantom
		// rows and then calls loadData(), which physically re-indexes all rows.
		// If any empty rows existed at physical positions before the selected rows
		// (e.g. HOT's initial minRows=5 phantoms that precede CanCOGeN data loaded
		// via addRowRecord/updateSettings), the physical indices in physRows become
		// stale after the first loadData and _gatherRowRecord would read the wrong
		// row, copying a different CanCOGeN field with schema_id overridden to the
		// target schema.  Reading physRows before any loadData guarantees correct data.
		const tabName = sourceDh.template_name;
		const classIdColIdx = sourceDh.slot_name_to_column['class_id'];
		const selectedRecords = physRows.map(pr => {
			const rec = this._gatherRowRecord(sourceDh, pr);
			rec.schema_id = targetSchema;
			// Override class_id when the user selected a target table and the source
			// row actually has a class_id (slot_usage, attribute, SlotGroup, etc.).
			if (targetClass && classIdColIdx !== undefined) {
				const srcClassId = sourceDh.hot.getSourceDataAtCell(pr, classIdColIdx);
				if (srcClassId) rec.class_id = targetClass;
			}
			return rec;
		});

		// Collect overwrite/skip decisions from the per-row checkboxes rendered in the modal.
		const overwriteNames = new Set();
		const skipNames = new Set();
		$('#copy-parent-deps-list .slot-overwrite-checkbox').each(function () {
			const slotName = $(this).data('slot');
			if ($(this).is(':checked')) overwriteNames.add(slotName);
			else skipNames.add(slotName);
		});

		// For overwrite: update existing rows in the target schema in-place.
		if (overwriteNames.size > 0) {
			const nameColIdx   = sourceDh.slot_name_to_column['name'];
			const schemaColIdx = sourceDh.slot_name_to_column['schema_id'];
			const classColIdx  = sourceDh.slot_name_to_column['class_id'];
			const recByName    = new Map(selectedRecords.map(r => [r.name, r]));
			const changes      = [];
			for (let pr2 = 0; pr2 < sourceDh.hot.countSourceRows(); pr2++) {
				if (sourceDh.hot.isEmptyRow(pr2)) continue;
				if (schemaColIdx !== undefined &&
						sourceDh.hot.getSourceDataAtCell(pr2, schemaColIdx) !== targetSchema) continue;
				if (targetClass && classColIdx !== undefined &&
						sourceDh.hot.getSourceDataAtCell(pr2, classColIdx) !== targetClass) continue;
				const n = nameColIdx !== undefined
					? sourceDh.hot.getSourceDataAtCell(pr2, nameColIdx) : null;
				if (!n || !overwriteNames.has(n)) continue;
				const srcRec = recByName.get(n);
				if (!srcRec) continue;
				for (const [colStr, slot] of Object.entries(sourceDh.slots)) {
					const colIdx = parseInt(colStr);
					const newVal = srcRec[slot.name] ?? null;
					const oldVal = sourceDh.hot.getSourceDataAtCell(pr2, colIdx);
					if (newVal !== oldVal) changes.push([pr2, colIdx, newVal]);
				}
			}
			if (changes.length > 0) {
				sourceDh.hot.batch(() => {
					for (const [pr2, col, val] of changes) sourceDh.hot.setSourceDataAtCell(pr2, col, val);
				});
			}
		}

		// Records not overwritten in-place and not explicitly skipped are appended as new rows.
		const recordsToAppend = selectedRecords.filter(r =>
			!overwriteNames.has(r.name) && !skipNames.has(r.name)
		);

		// Write order: parent deps → picklists → selected rows → table subs.
		for (const dep of allParentDeps) { this._appendRowsToTab(dep.targetTabName, dep.records); }
		if (includePicklists) {
			for (const dep of allPicklistDeps) {
				// Skip the entire enum (and its PVs) if the enum checkbox is unchecked.
				const enumChecked = $('#copy-picklists-list .enum-copy-checkbox')
					.filter(function () { return $(this).data('enum') === dep.name; })
					.is(':checked');
				if (!enumChecked) continue;

				if (dep.tabName === 'Picklist choices') {
					// Only copy permissible values whose per-row checkboxes are checked.
					const checkedRecords = dep.records.filter(record => {
						const pvText = record.text ?? '';
						return $('#copy-picklists-list .pv-copy-checkbox').filter(function () {
							return $(this).data('enum') === dep.name && $(this).data('pv') === pvText;
						}).is(':checked');
					});
					if (checkedRecords.length > 0) {
						this._appendRowsToTab(dep.targetTabName, checkedRecords);
					}
				} else {
					this._appendRowsToTab(dep.targetTabName, dep.records);
				}
			}
		}

		if (recordsToAppend.length > 0) this._appendRowsToTab(tabName, recordsToAppend);

		if (includeTableRecords) {
			for (const sub of allTableSubs) { this._appendRowsToTab(sub.targetTabName, sub.records); }
		}

		this.refreshMenus();
		$('#copy-to-schema-modal').modal('hide');
		this._copyState = null;

		const totalCopied = recordsToAppend.length + overwriteNames.size
			+ allParentDeps.reduce((sum, d) => sum + d.rowCount, 0)
			+ (includePicklists ? allPicklistDeps.reduce((sum, d) => sum + d.rowCount, 0) : 0)
			+ (includeTableRecords ? allTableSubs.reduce((sum, s) => sum + s.rowCount, 0) : 0);
		dhAlert(`${totalCopied} row(s) copied to schema "${targetSchema}".`);
	}

	/** Insert new row for corresponding table item in uploaded schema.

	 */
	addRowRecord(dh, tables, record) {

		let target_record = new Array(dh.slots.length).fill(null);
		for (let [slot_name, value] of Object.entries(record)) {
			if (slot_name in dh.slot_name_to_column) {
				target_record[dh.slot_name_to_column[slot_name]] = value;
			}
			else
				console.error(`Error: Upload of ${dh.template_name} table mentions key:value of (${slot_name}:${value}) but Schema model doesn't include this key`)
		}
		tables[dh.template_name].push(target_record);
	};


// END of SchemaEditor Class
}

export default SchemaEditor;