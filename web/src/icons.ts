// Icons for the account, project and sidebar screens, and the logo.

const PATHS: Record<string, string> = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  files: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  sort: '<path d="M4 7h9M4 12h6M4 17h3"/><path d="M17 5v14"/><path d="M14 16l3 3 3-3"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  tag: '<path d="M20 12l-8 8-9-9V3h8z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  arrow: '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
};

export function ic(name: string, size = 16): string {
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] ?? ""}</svg>`
  );
}

let logoCount = 0;

/** The Jacaranda petal-nib logo. Each copy gets its own gradient id, so several can share a page. */
export function logo(size = 28): string {
  const g = `jpetal${logoCount++}`;
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 512 512" aria-hidden="true">` +
    `<defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#b9a0ee"/><stop offset="0.55" stop-color="#8d6bd1"/>` +
    `<stop offset="1" stop-color="#55398f"/></linearGradient></defs>` +
    `<g transform="rotate(40 256 256)">` +
    `<path d="M256 478 C238 420 150 340 148 272 C147 232 178 214 172 182 C166 160 118 148 122 108 C126 72 164 80 178 62 C196 36 232 44 256 66 C280 44 316 36 334 62 C348 80 386 72 390 108 C394 148 346 160 340 182 C334 214 365 232 364 272 C362 340 274 420 256 478 Z" fill="url(#${g})"/>` +
    `<path d="M256 66 C280 44 316 36 334 62 C348 80 386 72 390 108 C394 148 346 160 340 182 C334 214 365 232 364 272 C362 340 274 420 256 478 Z" fill="#ffffff" opacity="0.14"/>` +
    `<path d="M256 92 C292 150 296 220 256 282 C216 220 220 150 256 92 Z" fill="#e9defc" opacity="0.6"/>` +
    `<path d="M252 288 L260 288 L257 468 L255 468 Z" fill="#ffffff"/>` +
    `<circle cx="256" cy="284" r="22" fill="#ffffff"/></g></svg>`
  );
}
