// Entry for the visual form editor (web/form_editor.html, built to
// web/dist/form_editor.html). The schema comes from, in order:
//   - Schema Builder's Form tab, whose Visual view is this page in a frame
//     (form_editor.html?from=schema-builder&embedded=1): the schema comes by
//     window message and every edit goes straight back the same way,
//   - the page's <script id="dh-form-data"> (a page with a schema put in it),
//   - the address: form_editor.html?schema=<template folder>&form=<form name>,
//   - a schema file the user opens (the edits are then downloaded as YAML).
// See lib/form/FormEditorApp.jsx and lib/form/load.js.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import FormEditor from '@/lib/form/FormEditorApp.jsx';
import { FileButton } from '@/lib/form/FormApp.jsx';
import {
  readFormData, schemaFromText, loadFromAddress, receiveFromOpener, handingPage,
  FORM_EDITOR_CHANGE, FORM_EDITOR_STATE, FORM_EDITOR_COMMAND,
} from '@/lib/form/load.js';
import '@/lib/grid/grid.css';
import '@/lib/form/form.css';
import '@/lib/form/formEditor.css';

const params = new URLSearchParams(window.location.search);
const fromBuilder = params.has('from') && !!handingPage(window);
const embedded = fromBuilder && params.has('embedded');
if (embedded) document.documentElement.classList.add('fe-embedded-page');

// In the Form tab, its bar works the editor: the editor's state goes up, the bar's commands come down.
const remote = embedded ? {
  onState: (state) => handingPage(window)?.postMessage({ type: FORM_EDITOR_STATE, state }, '*'),
  subscribe: (fn) => {
    const on = (e) => { if (e.source === handingPage(window) && e.data?.type === FORM_EDITOR_COMMAND) fn(e.data.cmd, e.data.value); };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  },
} : null;

/**
 * A failure while drawing the editor shows what went wrong, instead of an
 * empty page (and, in the Form tab, on the tab's message line too).
 */
class Failsafe extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    if (fromBuilder) handingPage(window)?.postMessage({ type: FORM_EDITOR_STATE, state: { error: String(error?.message ?? error) } }, '*');
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="app-error">
        <h1>The form editor stopped</h1>
        <p>{String(error?.message ?? error)}</p>
        <pre className="fe-error-stack">{String(error?.stack ?? '').split('\n').slice(0, 6).join('\n')}</pre>
        <button type="button" className="btn" onClick={() => window.location.reload()}>Start the editor again</button>
      </div>
    );
  }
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
      setLoaded({ schema, text: /\.json$/i.test(file.name) ? null : text, initial: {}, key: Date.now(), fileName: file.name.replace(/\.json$/i, '.yaml') });
    } catch (e) {
      setLoaded((l) => ({ ...l, notice: `Could not open ${file.name}: ${e.message}` }));
    }
  };

  const sendChange = (name, form) => {
    handingPage(window)?.postMessage({ type: FORM_EDITOR_CHANGE, name, form }, '*');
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
  if (!embedded) document.title = `Form editor: ${loaded.initial?.title || loaded.schema.title || loaded.schema.name || ''}`;
  return (
    <FormEditor
      key={loaded.key}
      schema={loaded.schema}
      text={loaded.text}
      initial={loaded.initial}
      fileName={loaded.fileName}
      onChange={fromBuilder ? sendChange : undefined}
      embedded={embedded}
      remote={remote}
      onOpenSchema={fromBuilder ? undefined : openSchema}
    />
  );
}

createRoot(document.getElementById('form-root')).render(<Failsafe><Root /></Failsafe>);
