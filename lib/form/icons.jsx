import React from 'react';

// Material-style outline icons as inline SVG, so the built page needs no icon font.
const PATHS = {
  menu: 'M3 6h18M3 12h18M3 18h18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  dot: '',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  back: 'M19 12H5M11 6l-6 6 6 6',
  close: 'M6 6l12 12M18 6L6 18',
  info: 'M12 11v6M12 7.5v.01M12 3a9 9 0 100 18 9 9 0 000-18z',
  book: 'M4 5.5A2.5 2.5 0 016.5 3H20v15H6.5A2.5 2.5 0 004 20.5v-15zM4 20.5A2.5 2.5 0 006.5 23H20v-5',
  alert: 'M12 9v4M12 16.5v.01M10.3 3.9L2.5 17.5A2 2 0 004.2 20.5h15.6a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0012 3z',
  page: 'M7 3h7l5 5v13H7zM14 3v5h5',
  doc: 'M7 3h10v18H7zM10 8h4M10 12h4M10 16h2',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  all: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  save: 'M5 3h11l3 3v15H5zM8 3v5h7V3M8 14h8v7H8z',
  open: 'M3 7h6l2 2h10v11H3zM3 7V5h6l2 2',
  print: 'M7 9V3h10v6M7 17H4v-8h16v8h-3M7 14h10v7H7z',
  reset: 'M4 12a8 8 0 108-8 8 8 0 00-6 2.7M4 3v4h4',
  help: 'M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 17v.01M12 3a9 9 0 100 18 9 9 0 000-18z',
  chevron: 'M6 9l6 6 6-6',
  send: 'M4 12l16-8-6 16-2.5-6.5L4 12zM11.5 13.5L20 4',
  plus: 'M12 5v14M5 12h14',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5',
};

export function Icon({ name }) {
  if (name === 'dot') {
    return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="currentColor" /></svg>;
  }
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name] || ''} />
    </svg>
  );
}
