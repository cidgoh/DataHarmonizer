// Renders the Form template's html fields as React elements.
//
// The form file's HTML is parsed with DOMParser (which never runs scripts)
// and only a small set of tags is carried over, as React elements: no HTML
// string from the file is ever put into the page. Anything else is dropped,
// keeping its text. Text without any tags is read as plain text: blank lines
// separate paragraphs and single line breaks are kept.

import React from 'react';

const TAGS = {
  p: 'p', div: 'p', br: 'br', strong: 'strong', b: 'strong', em: 'em', i: 'em', u: 'u',
  ul: 'ul', ol: 'ol', li: 'li', a: 'a', sup: 'sup', sub: 'sub', span: null,
  h1: 'h3', h2: 'h3', h3: 'h4', h4: 'h5', h5: 'h6', h6: 'h6', blockquote: 'blockquote',
  table: 'table', thead: 'thead', tbody: 'tbody', tr: 'tr', td: 'td', th: 'th', hr: 'hr',
};
const SAFE_URL = /^(https?:|mailto:|#|\/|\.\/|\.\.\/|[\w.-]+(\/|$))/i;
const VOID = new Set(['br', 'hr']);

function looksLikeHtml(text) {
  return /<\/?[a-z][\s\S]*?>/i.test(text);
}

function plainBlocks(text) {
  return text.trim().split(/\n\s*\n/).map((para, i) => (
    <p key={i}>{para.split('\n').flatMap((line, j) => (j ? [<br key={`b${j}`} />, line] : [line]))}</p>
  ));
}

function convert(node, key) {
  if (node.nodeType === 3) return node.nodeValue; // text
  if (node.nodeType !== 1) return null;
  const tag = node.tagName.toLowerCase();
  if (tag === 'script' || tag === 'style' || tag === 'template') return null;
  const kids = [...node.childNodes].map((c, i) => convert(c, `${key}.${i}`)).filter((c) => c !== null && c !== '');
  if (!(tag in TAGS) || TAGS[tag] === null) return kids.length ? <React.Fragment key={key}>{kids}</React.Fragment> : null;
  const Out = TAGS[tag];
  const props = {};
  if (tag === 'a') {
    const href = node.getAttribute('href') || '';
    if (!SAFE_URL.test(href) || /^\s*javascript:/i.test(href)) return <React.Fragment key={key}>{kids}</React.Fragment>;
    props.href = href;
    props.target = '_blank';
    props.rel = 'noreferrer noopener';
  }
  if (tag === 'td' || tag === 'th') {
    for (const a of ['colspan', 'rowspan']) {
      const v = Number(node.getAttribute(a));
      if (v > 1) props[a === 'colspan' ? 'colSpan' : 'rowSpan'] = v;
    }
  }
  if (VOID.has(Out)) return <Out key={key} {...props} />;
  if (Out === 'table') {
    // React wants rows inside a tbody
    const hasBody = [...node.children].some((c) => /^(thead|tbody)$/i.test(c.tagName));
    return <div className="html-table-wrap" key={key}><table>{hasBody ? kids : <tbody>{kids}</tbody>}</table></div>;
  }
  return <Out key={key} {...props}>{kids}</Out>;
}

export function Html({ text, className, inline = false, plainText = false }) {
  if (text === undefined || text === null || String(text).trim() === '') return null;
  const src = String(text);
  let body;
  // plainText: a schema's own text (a slot's description), where "<fill in>" is words, not a tag.
  if (plainText || !looksLikeHtml(src)) {
    body = inline ? src.trim() : plainBlocks(src);
  } else {
    const doc = new DOMParser().parseFromString(`<body>${src}</body>`, 'text/html');
    body = [...doc.body.childNodes].map((n, i) => convert(n, `n${i}`));
    if (inline) {
      // In a chip or an option a lone paragraph should not add a block margin.
      const only = doc.body.children.length === 1 && doc.body.firstElementChild.tagName === 'P' && !doc.body.textContent.trim().startsWith('\n');
      if (only) body = [...doc.body.firstElementChild.childNodes].map((n, i) => convert(n, `n${i}`));
    }
  }
  const Tag = inline ? 'span' : 'div';
  return <Tag className={className ? `html ${className}` : 'html'}>{body}</Tag>;
}

/** Plain text of an html field (for chips, titles and labels). */
export function plain(text) {
  const src = String(text ?? '');
  if (!looksLikeHtml(src)) return src.replace(/\s+/g, ' ').trim();
  const doc = new DOMParser().parseFromString(`<body>${src.replace(/<br\s*\/?>/gi, '\n')}</body>`, 'text/html');
  return doc.body.textContent.replace(/\s+/g, ' ').trim();
}

/** The first line of an html field, as plain text. */
export function firstLine(text) {
  const src = String(text ?? '').replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n');
  return plain(src.split('\n').find((l) => plain(l)) ?? '');
}
