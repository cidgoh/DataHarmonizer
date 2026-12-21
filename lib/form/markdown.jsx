// A small Markdown reader for the form's own help page: headings, paragraphs,
// bullet and numbered lists, fenced code, **bold**, *italic*, `code` and
// [links](url). It builds React elements, never HTML strings.
// Headings get ids from their words, [text](#heading-words) links scroll to
// them within the page, and a line [TOC] lists the ## headings as links.

import React from 'react';

const SAFE_URL = /^(https?:|mailto:|#)/i;

/** The anchor of a heading: its words in lower case, joined by hyphens. */
export const headingSlug = (text) => String(text).replace(/[*`]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// A link within the page scrolls to its heading in the same help text, so
// it works inside a dialog and leaves the page address alone.
function jump(e, slug) {
  e.preventDefault();
  const root = e.currentTarget.closest('.markdown');
  const target = root?.querySelector(`[data-anchor="${slug}"]`);
  target?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
}

function inline(text, key = 'i') {
  const out = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\))/g;
  let last = 0;
  let m;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}.${n++}`;
    if (m[2] !== undefined) out.push(<strong key={k}>{inline(m[2], k)}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k}>{inline(m[3], k)}</em>);
    else if (m[4] !== undefined) out.push(<code key={k}>{m[4]}</code>);
    else if (m[6].startsWith('#')) {
      const slug = m[6].slice(1);
      out.push(<a key={k} href={m[6]} onClick={(e) => jump(e, slug)}>{inline(m[5], k)}</a>);
    } else if (SAFE_URL.test(m[6])) out.push(<a key={k} href={m[6]} target="_blank" rel="noreferrer noopener">{inline(m[5], k)}</a>);
    else out.push(m[5]);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, className }) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  const toc = lines.map((l) => l.match(/^##\s+(.*)$/)).filter(Boolean).map((m) => m[1]);
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.trim() === '[TOC]') {
      blocks.push(
        <ul key={k++} className="markdown-toc">
          {toc.map((t, j) => <li key={j}>{inline(`[${t}](#${headingSlug(t)})`, `t${j}`)}</li>)}
        </ul>,
      );
      i++;
      continue;
    }
    if (/^```/.test(line)) {
      const body = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push(<pre key={k++}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = Math.min(6, h[1].length + 1); // # is the page title: h2
      const Tag = `h${level}`;
      blocks.push(<Tag key={k++} data-anchor={headingSlug(h[2])}>{inline(h[2], `h${k}`)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '');
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])) item += ` ${lines[i++].trim()}`;
        items.push(item);
      }
      const Tag = ordered ? 'ol' : 'ul';
      blocks.push(<Tag key={k++}>{items.map((it, j) => <li key={j}>{inline(it, `l${k}.${j}`)}</li>)}</Tag>);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*([-*]|\d+\.)\s+)/.test(lines[i])) para.push(lines[i++].trim());
    blocks.push(<p key={k++}>{inline(para.join(' '), `p${k}`)}</p>);
  }
  return <div className={className ? `markdown ${className}` : 'markdown'}>{blocks}</div>;
}
