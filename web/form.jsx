// Entry for the standalone form page (web/form.html, built to one file).
// The schema comes from, in order:
//   - the page's <script id="dh-form-data"> (an exported form),
//   - sessionStorage, when Schema Editor's "Demo selected Form" opened the
//     page on a dev server (?demo=<key>),
//   - a schema file the user opens.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import FormPage, { FileButton } from '@/lib/form/FormApp.jsx';
import { readFormData, schemaFromText } from '@/lib/form/load.js';
import '@/lib/grid/grid.css';
import '@/lib/form/form.css';

function Root() {
  const [loaded, setLoaded] = useState(() => {
    try {
      return readFormData(document, window.location, window.sessionStorage);
    } catch (e) {
      return { error: e.message };
    }
  });
  const openSchema = async (file) => {
    try {
      const schema = schemaFromText(await file.text(), file.name);
      setLoaded({ schema, initial: {}, key: Date.now() });
    } catch (e) {
      setLoaded((l) => ({ ...l, notice: `Could not open ${file.name}: ${e.message}` }));
    }
  };
  if (!loaded?.schema) {
    return (
      <div className="app-error">
        <h1>Form</h1>
        <p>{loaded?.error || loaded?.notice || 'Open a DataHarmonizer (LinkML) schema to show one of its tables as a form.'}</p>
        <FileButton label="Open a schema" accept=".yaml,.yml,.json" onFile={openSchema} />
      </div>
    );
  }
  if (loaded.initial?.title) document.title = loaded.initial.title;
  return <FormPage key={loaded.key} schema={loaded.schema} initial={loaded.initial} onOpenSchema={openSchema} notice={loaded.notice} />;
}

createRoot(document.getElementById('form-root')).render(<Root />);
