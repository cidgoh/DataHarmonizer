import '../lib/utils/jquery-global.js';
import $ from 'jquery';
// NOTE: do NOT import bootstrap proper – interaction with other events
// just import the precise libraries you need from it
import 'bootstrap/js/dist/tab';
import 'bootstrap/dist/css/bootstrap.min.css';

import { initI18n } from '../lib/utils/i18n';
import { Template } from '../lib/utils/templates';
import { getGettingStartedMarkup } from '../lib/toolbarGettingStarted';
import { Footer, Toolbar, AppContext } from '../lib';
import { menu } from 'schemas';
import { dhAlert } from '../lib/utils/dialog';

// Order matters: place this at bottom of imports for CSS overrides
import './index.css';

const dhRoot = document.querySelector('#data-harmonizer-grid');
const dhFooterRoot = document.querySelector('#data-harmonizer-footer');
const dhToolbarRoot = document.querySelector('#data-harmonizer-toolbar');
const dhNavTabs = document.querySelector('#data-harmonizer-tabs');

export function createDataHarmonizerContainer(dhId, isActive) {
  let dhSubroot = document.createElement('div');
  dhSubroot.id = dhId;
  dhSubroot.classList.add('data-harmonizer-grid', 'tab-pane', 'fade');
  if (isActive) {
    dhSubroot.classList.add('show', 'active');
  }
  dhSubroot.setAttribute('aria-labelledby', `tab-${dhId}`);
  // dhRoot
  dhRoot.appendChild(dhSubroot); // Appending to the parent container
  return dhSubroot;
}

export function createDataHarmonizerTab(dhId, tab_title, class_name, tooltip, isActive) {
  const template = document.createElement('template');
  template.innerHTML = `<li role="tab" id="tab-bar-${class_name}" class="nav-item ${tooltip.length ? 'tooltipy' :''}"><a class="nav-link${(isActive ? ' active' : '')}" id="tab-${dhId}" href=#${dhId} data-bs-target="#${dhId}" data-name="${class_name}" data-toggle="tab">${tab_title}</a>${tooltip.length ? '<span class="tooltipytext tinytip">' + tooltip + '</span>' : ''}</li>`;

  const dhTab = template.content.firstChild;

  dhNavTabs.appendChild(dhTab);
  return $(`#tab-bar-${class_name} > a`)[0];
}

// ?template=<folder>/<Template> opens that template; schema_builder.html
// redirects here with ?template=schema_editor/Schema, the Schema Builder.
const SCHEMA_EDITOR = 'schema_editor/Schema';
const templateParam = new URLSearchParams(location.search).get('template');
const isSchemaEditor = templateParam === SCHEMA_EDITOR;

/** A template path the menu lists ("folder/Template"), or the Schema Builder's. */
function knownTemplate(path) {
  if (path === SCHEMA_EDITOR) return true;
  const [folder, name] = String(path).split('/');
  return Object.values(menu ?? {}).some((m) => m.folder === folder && m.templates && name in m.templates);
}

if (isSchemaEditor) {
  document.body.classList.add('schema-editor');
  document.title = 'Schema Builder';
  // The Schema Builder's per-tab "Show all records" box (see SchemaEditor.js),
  // under the tab bar.
  dhNavTabs.insertAdjacentHTML('afterend', `
    <div id="dh-primary-show-all" style="display:none">
      <label>
        <input type="checkbox" id="show-all-records-cb">
        Show all records
      </label>
    </div>`);
}

// loading screen
$(dhRoot).append(`
    <div class="w-100 h-100 position-fixed fixed-top" id="loading-screen">
      <div class="d-flex h-100 align-items-center justify-content-center">
          <div class="spinner-border text-primary" role="status">
            <span class="sr-only">Please wait...</span>
          </div>
      </div>
    </div>
`);

// Make the top function asynchronous to allow for a data-loading/IO step
const main = async function () {
  const context = new AppContext();
  // Expose context for Playwright tests (diagnostics only — not production use).
  window._appContext = context;

  // Demo popup: schema passed via sessionStorage from the Schema Builder.
  // Skip menu.json / webpack schema loading entirely.
  const demoParam = new URLSearchParams(location.search).get('demo');
  if (demoParam) {
    const stored = sessionStorage.getItem(`dh_demo_${demoParam}`);
    if (stored) {
      const schema = JSON.parse(stored);
      // Mirror _buildMenuEntryFromSchema logic so multi-tab robot/Container schemas
      // load all tabs, not just the first non-Container class.
      //
      // 1. Any explicit tree_root class (excluding structural classes).
      let firstClass = Object.entries(schema.classes || {})
        .find(([name, c]) =>
          name !== 'Container' && name !== 'dh_interface' &&
          (c.tree_root === true || c.is_a === 'dh_interface')
        )?.[0];

      // 2. Container-based: single attribute → use that class; multiple → use 'Container'
      //    so AppContext loads every tab (same behaviour as file-load path).
      if (!firstClass && schema.classes?.Container) {
        const containerRanges = Object.values(
          schema.classes.Container.attributes || {}
        )
          .map((a) => a.range)
          .filter((r) => r && r in (schema.classes || {}));
        if (containerRanges.length === 1) {
          firstClass = containerRanges[0];
        } else if (containerRanges.length > 1) {
          firstClass = 'Container'; // loads all tabs via AppContext Container mode
        }
      }

      // 3. Last resort: first non-structural class.
      if (!firstClass) {
        firstClass = Object.keys(schema.classes || {}).find(
          (name) => name !== 'Container' && name !== 'dh_interface'
        );
      }

      const templatePath = `${schema.name}/${firstClass}`;
      context.reload(templatePath, null, schema).then(async (context) => {
        initI18n((/* lang */) => { $(document).localize(); });
        new Toolbar(dhToolbarRoot, context, {
          templatePath,
          forcedSchema: schema,
          getSchema: async (s) =>
            Template.create(s).then((result) => result.current.schema),
        });
        new Footer(dhFooterRoot, context, { modeLabel: 'DataHarmonizer Demo' });
      });
    }
    return;
  }

  let startPath = context.appConfig.template_path;
  const unknown = templateParam && !knownTemplate(templateParam);
  if (templateParam && !unknown) startPath = templateParam;
  context.reload(startPath)
    .then(async (context) => {
    // FUTURE: Connect to locale of browser? Takes `lang` as argument (unused)
    initI18n((/* lang */) => {
      $(document).localize();

      // HACK: manual content refereshes
      // usually because the HTML is custom generated/not from a template, or has inset translation code
      $('#getting-started-carousel-container').html(getGettingStartedMarkup());
    });

    new Toolbar(dhToolbarRoot, context, {
      templatePath: context.appConfig.template_path,
      releasesURL:
        'https://github.com/cidgoh/pathogen-genomics-package/releases',
      // getExportFormats() is an dictionary object of exports available for a given schema
      // The Toolbar constructor will set this to _defaultGetExportFormats() if none given;
      // getExportFormats: context.getExportFormats.bind(context),
      getSchema: async (schema) =>
        Template.create(schema).then((result) => result.current.schema),
    });

    new Footer(dhFooterRoot, context);
    if (unknown) dhAlert(`There is no template "${templateParam}", so the default template is open.`);
    return context;
  });
};

document.addEventListener('DOMContentLoaded', main);
