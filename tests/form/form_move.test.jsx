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

  test('with no pointer (keys or touch) or no answer, it does nothing, and the question is centred instead', () => {
    const a = firstAnswer(question('<button class="option-hit">a</button>'));
    expect(scrollUnderPointer(a, null)).toBe(false);
    expect(scrollUnderPointer(null, 300)).toBe(false);
  });
});
