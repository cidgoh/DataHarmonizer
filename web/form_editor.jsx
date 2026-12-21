// Entry for the visual form editor (web/form_editor.html, built to
// web/dist/form_editor.html). The schema comes from, in order:
//   - Schema Builder's Form tab, "Edit visually" (form_editor.html?from=schema-builder),
//     which hands the edited schema over by window message; "Save to Schema
//     Builder" sends the edited forms back the same way,
//   - the page's <script id="dh-form-data"> (a page with a schema put in it),
//   - the address: form_editor.html?schema=<template folder>&form=<form name>,
//   - a schema file the user opens (the edits are then downloaded as YAML).
// See lib/form/FormEditorApp.jsx and lib/form/load.js.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import FormEditor from '@/lib/form/FormEditorApp.jsx';
import { FileButton } from '@/lib/form/FormApp.jsx';
import { readFormData, schemaFromText, loadFromAddress, receiveFromOpener, FORM_EDITOR_SAVE } from '@/lib/form/load.js';
import '@/lib/grid/grid.css';
import '@/lib/form/form.css';
import '@/lib/form/formEditor.css';

const params = new URLSearchParams(window.location.search);
const fromBuilder = params.has('from') && !!window.opener;

function Root() {
  const [loaded, setLoaded] = useState(() => {
    try {
      return readFormData(document);
    } catch (e) {
      return { error: e.message };
    }
  });
  const [waiting, setWaiting] = useState(() => !loaded && (params.has('schema') || params.has('from')));

  useEffect(() => {
    if (!waiting) return;
    const got = params.has('from') ? receiveFromOpener(window) : loadFromAddress(window.location);
    got
      .then((l) => setLoaded(l))
      .catch((e) => setLoaded({ error: e.message }))
      .finally(() => setWaiting(false));
  }, [waiting]);

  const openSchema = async (file) => {
    try {
      const text = await file.text();
      const schema = schemaFromText(text, file.name);
      setLoaded({ schema, text: /\.json$/i.test(file.name) ? null : text, initial: {}, key: Date.now(), fileName: file.name.replace(/\.json$/i, '.yaml') });
    } catch (e) {
      setLoaded((l) => ({ ...l, notice: `Could not open ${file.name}: ${e.message}` }));
    }
  };

  const saveToBuilder = (forms) => {
    window.opener?.postMessage({ type: FORM_EDITOR_SAVE, forms }, '*');
  };

  if (waiting) return <div className="app-error"><p>Loading the form…</p></div>;
  if (!loaded?.schema) {
    return (
      <div className="app-error">
        <h1>Form editor</h1>
        <p>{loaded?.error || loaded?.notice || 'Open a DataHarmonizer (LinkML) schema to lay out one of its tables as a form.'}</p>
        <FileButton label="Open a schema" accept=".yaml,.yml,.json" onFile={openSchema} />
      </div>
    );
  }
  document.title = `Form editor: ${loaded.initial?.title || loaded.schema.title || loaded.schema.name || ''}`;
  return (
    <FormEditor
      key={loaded.key}
      schema={loaded.schema}
      text={loaded.text}
      initial={loaded.initial}
      fileName={loaded.fileName}
      onSaveToBuilder={fromBuilder ? saveToBuilder : undefined}
      onOpenSchema={fromBuilder ? undefined : openSchema}
    />
  );
}

createRoot(document.getElementById('form-root')).render(<Root />);
