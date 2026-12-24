import { cleanHtml, mountHtmlEditor } from '@/lib/form/htmlEditor.js';

// The html editor saves only the tags its buttons make, balanced, with no
// attributes but a link's address.
describe('cleanHtml', () => {
  test('balances tags and keeps only the editor\'s own', () => {
    // As a browser reads it: the open <b> carries on into the next paragraph, then closes.
    expect(cleanHtml('<p>One <b>two</p><p>three').html).toBe('<p>One <strong>two</strong></p><p><strong>three</strong></p>');
    expect(cleanHtml('<ul><li>a<li>b</ul><p>c').html).toBe('<ul><li>a</li><li>b</li></ul><p>c</p>');
    expect(cleanHtml('<i>a</i><h1>T</h1><div>x</div>').html).toBe('<em>a</em><h3>T</h3><p>x</p>');
    const r = cleanHtml('<p onclick="x()" style="color:red">Hi <span class="k">there</span><img src=x onerror="alert(1)"><script>alert(2)</script></p>');
    expect(r.html).toBe('<p>Hi there</p>');
    expect(r.removed.sort()).toEqual(['img', 'script']);
  });

  test('links keep only a web or mail address', () => {
    expect(cleanHtml('<a href="https://x.org/a?b=1&c=2" target="_blank">x</a>').html).toBe('<a href="https://x.org/a?b=1&amp;c=2">x</a>');
    const bad = cleanHtml('<a href="javascript:alert(1)">x</a>');
    expect(bad.html).toBe('x');
    expect(bad.removed).toEqual(['a']);
  });

  test('text that looks like a tag stays text', () => {
    expect(cleanHtml('<p>use the &lt;fill in&gt; kit</p>').html).toBe('<p>use the &lt;fill in&gt; kit</p>');
  });

  test('tables are removed (their text stays); lists stay', () => {
    const r = cleanHtml('<ul><li>a</li></ul><table><tr><td>c</td></tr></table>');
    expect(r.html).toBe('<ul><li>a</li></ul>c');
    expect(r.removed.sort()).toEqual(['table', 'tbody', 'td', 'tr']);
  });
});

describe('the editor', () => {
  const open = (html) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const saved = [];
    mountHtmlEditor(host, { html, onSave: (h) => saved.push(h) });
    const save = () => host.querySelector('[data-act="save"]').click();
    return { host, saved, save };
  };

  test('shows what it is given safely, saves it cleaned', () => {
    const { host, saved, save } = open('<p onmouseover="x()">Hi <img src=x onerror="window.hit=1"> <b>bold</p>');
    expect(host.querySelector('.dh-html-editor-body').innerHTML).not.toMatch(/onerror|onmouseover|<img/);
    save(); // the image is gone: the first Save says so
    expect(saved).toEqual([]);
    expect(host.querySelector('.dh-html-editor-note').textContent).toMatch(/<img>/);
    save();
    expect(saved).toEqual(['<p>Hi  <strong>bold</strong></p>']);
  });

  test('a table is shown, and saving says it will go', () => {
    const { host, saved, save } = open('<p>x</p><table><tr><td>a</td></tr></table>');
    expect(host.querySelector('.dh-html-editor-body table')).toBeTruthy();
    save();
    expect(saved).toEqual([]);
    expect(host.querySelector('.dh-html-editor-note').textContent).toMatch(/<table>/);
  });

  test('html typed in Edit HTML is cleaned the same way', () => {
    const { host, saved, save } = open('<p>x</p>');
    const box = host.querySelector('.dh-html-editor-source input');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    host.querySelector('.dh-html-editor-code').value = '<p>New <b>bold';
    save();
    expect(saved).toEqual(['<p>New <strong>bold</strong></p>']);
  });
});
