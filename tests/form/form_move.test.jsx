import { firstAnswer, scrollUnderPointer } from '@/lib/form/FormApp.jsx';

// Moving on to the next question: its first answer is scrolled to just under
// the mouse pointer, so the next click needs no hand movement.

describe('the next question\'s first answer under the pointer', () => {
  const question = (inner) => {
    const el = document.createElement('div');
    el.className = 'element question';
    el.innerHTML = inner;
    document.body.appendChild(el);
    return el;
  };
  afterEach(() => { document.body.innerHTML = ''; });

  test('the first answer is the first chip, option, pulldown or box', () => {
    expect(firstAnswer(question('<p>Why?</p><button class="option-hit" id="c-q=a">a</button><button class="option-hit">b</button>')).id).toBe('c-q=a');
    expect(firstAnswer(question('<p>Age</p><input type="text" name="age">')).name).toBe('age');
    expect(firstAnswer(question('<p>Pick</p><select name="m"></select>')).name).toBe('m');
    expect(firstAnswer(question('<p>Just text</p>'))).toBeNull();
  });

  test('scrolls the page so the answer\'s middle is at the pointer\'s height', () => {
    const q = question('<button class="option-hit">a</button>');
    const a = firstAnswer(q);
    a.getBoundingClientRect = () => ({ top: 500, height: 20, left: 0, width: 50, bottom: 520, right: 50 });
    const calls = [];
    const was = window.scrollBy;
    window.scrollBy = (o) => calls.push(o);
    try {
      expect(scrollUnderPointer(a, 300)).toBe(true);
      expect(calls[0]).toMatchObject({ top: 210, behavior: 'smooth' });
      // Above the pointer: scrolls back up.
      expect(scrollUnderPointer(a, 600)).toBe(true);
      expect(calls[1].top).toBe(-90);
    } finally {
      window.scrollBy = was;
    }
  });

  test('never so far that the question\'s top goes off the top of the page (below a sticky top bar)', () => {
    const bar = document.createElement('div');
    bar.className = 'topbar';
    bar.getBoundingClientRect = () => ({ top: 0, bottom: 57, height: 57, left: 0, right: 800, width: 800 });
    document.body.appendChild(bar);
    const q = question('<p>A long question, several lines</p><button class="option-hit">a</button>');
    const a = firstAnswer(q);
    // The question starts at 400, its first answer at 600; the pointer is near the top, at 100.
    q.getBoundingClientRect = () => ({ top: 400, height: 260, left: 0, width: 500, bottom: 660, right: 500 });
    a.getBoundingClientRect = () => ({ top: 600, height: 20, left: 0, width: 50, bottom: 620, right: 50 });
    const calls = [];
    const was = window.scrollBy;
    window.scrollBy = (o) => calls.push(o);
    try {
      expect(scrollUnderPointer(a, 100, q)).toBe(true);
      // 510 would put the answer under the pointer but the question's top at -110;
      // it stops with the question's top just under the bar (57 + 8).
      expect(calls[0].top).toBe(400 - 65);
      // With room, it goes all the way to the pointer.
      expect(scrollUnderPointer(a, 500, q)).toBe(true);
      expect(calls[1].top).toBe(110);
    } finally {
      window.scrollBy = was;
    }
  });

  test('with no pointer (keys or touch) or no answer, it does nothing, and the question is centred instead', () => {
    const a = firstAnswer(question('<button class="option-hit">a</button>'));
    expect(scrollUnderPointer(a, null)).toBe(false);
    expect(scrollUnderPointer(null, 300)).toBe(false);
  });
});

describe('scrollToElement', () => {
  test('a section scrolled to its top lands below the sticky title bar, not under it', async () => {
    const { scrollToElement } = await import('@/lib/form/FormApp.jsx');
    const box = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'topbar';
    const sec = document.createElement('section');
    box.style.overflowY = 'auto';
    box.append(bar, sec);
    document.body.appendChild(box);
    Object.defineProperty(box, 'scrollHeight', { value: 3000, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 600, configurable: true });
    box.scrollTop = 0;
    box.getBoundingClientRect = () => ({ top: 100, bottom: 700, height: 600, left: 0, right: 800, width: 800 });
    bar.getBoundingClientRect = () => ({ top: 100, bottom: 140, height: 40, left: 0, right: 800, width: 800 });
    sec.getBoundingClientRect = () => ({ top: 900, bottom: 1000, height: 100, left: 0, right: 800, width: 800 });
    let to = null;
    box.scrollTo = (o) => { to = o.top; };
    scrollToElement(sec, 'start');
    // The section's top goes 8px below the bar's bottom (140), so 900 - 148 = 752.
    expect(to).toBe(752);
    box.remove();
  });
});
