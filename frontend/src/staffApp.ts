// The staff app as one download: the shell and what it needs to know which page to load first.
// main.tsx imports this and nothing else of it, so public pages stay light and the pages' shared
// code stays in the shell's own chunk.
export { default } from './App';
export { preloadStartPage } from './lib/startPage';
