// ONE source for the catalogue-size claims on spiritmediapublishing.com (pmseoaeo 2026-12-01, S14 class fix).
// Measured 2026-12-01: 568 published titles (every paperback, hardback, ebook and audiobook edition counted,
// Kevin 2026-08-28) across 263 books (the /bookstore/ ItemList). Claims are rounded DOWN.
// 2026-12-30: 655 titles, 269 books; the titles claim is 650+ (Kevin L5873).
// /bookstore/ fails the build if either claim exceeds the computed data (BookstoreBody `claims`).
// Never write "300+" (or any other literal count) for books/titles in a page: import these.
export const TITLES_NUM = 650;
export const BOOKS_NUM = 260;
export const TITLES_CLAIM = `${TITLES_NUM}+`;
export const BOOKS_CLAIM = `${BOOKS_NUM}+`;
// The Believer's Library, read on thebelieverslibrary.com/books 2027-01-01 (635 free Bibles, 1,162 free classics), rounded DOWN.
export const TBL_FREE_BIBLES = '600';
export const TBL_FREE_CLASSICS = '1,100';
