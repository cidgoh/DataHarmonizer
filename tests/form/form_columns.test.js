import { tableFields } from '@/lib/form/editorSchema.js';

test('the Sections table columns come in the order Damion set', () => {
  expect(tableFields('sections').map((f) => f.title)).toEqual(
    ['Type', 'Name', 'Title', 'Description', 'Part of', 'Parts as pages', 'Initially', 'Submit button']);
});
