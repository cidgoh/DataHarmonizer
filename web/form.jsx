// Entry for the form page (web/form.html, built to web/dist/form.html).
// The schema comes from, in order:
//   - the page's <script id="dh-form-data"> (a page saved as one file),
//   - the address: form.html?schema=<template folder>&form=<form name>, or
//     ?schema=<path to schema.yaml> on a served page,
//   - Schema Builder's "Demo form" (form.html?from=schema-builder),
//   - a schema file the user opens.
// See lib/form/load.js.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import FormPage, { FileButton } from '@/lib/form/FormApp.jsx';
import { readFormData, schemaFromText, loadFromAddress, receiveFromOpener, onePageHtml,
  handingPage, FORM_ROW_SAVE, FORM_ROW_CANCEL } from '@/lib/form/load.js';
import '@/lib/grid/grid.css';
import '@/lib/form/form.css';

const params = new URLSearchParams(window.location.search);

function download(html, fileName) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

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
      setLoaded({ schema, text: /\.json$/i.test(file.name) ? null : text, initial: {}, key: Date.now() });
    } catch (e) {
      setLoaded((l) => ({ ...l, notice: `Could not open ${file.name}: ${e.message}` }));
    }
  };

  // "Save as one page": this page with the schema in it. Built page only.
  const canSave = !!document.querySelector('script[type="module"]:not([src])');
  const savePage = (pick) => {
    const payload = {
      yaml: loaded.text ?? JSON.stringify(loaded.schema),
      variation: pick.variation ?? null,
      className: pick.className ?? null,
      locale: pick.locale ?? null,
      title: document.title,
      // The same choice of forms; the one showing now opens first.
      ...(loaded.initial?.menu ? { menu: loaded.initial.menu } : {}),
    };
    const html = onePageHtml(document, payload);
    if (!html) return;
    const stem = `${loaded.schema.name || 'form'}${pick.variation ? `-${pick.variation}` : ''}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
    download(html, `${stem}.html`);
  };

  if (waiting) return <div className="app-error"><p>Loading the form…</p></div>;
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
  // A DataHarmonizer row edited in a dialog (form.html?from=dh-row): the
  // answers go back to the page that framed this one.
  const rowEdit = loaded.initial?.rowEdit
    ? {
      record: loaded.initial.record ?? {},
      onSave: (record, fields, start) => handingPage(window)?.postMessage({ type: FORM_ROW_SAVE, record, fields, start }, '*'),
      onCancel: () => handingPage(window)?.postMessage({ type: FORM_ROW_CANCEL }, '*'),
    }
    : null;
  return (
    <FormPage
      key={loaded.key}
      schema={loaded.schema}
      initial={loaded.initial}
      onOpenSchema={openSchema}
      onSavePage={canSave ? savePage : undefined}
      notice={loaded.notice}
      rowEdit={rowEdit}
    />
  );
}

createRoot(document.getElementById('form-root')).render(<Root />);
