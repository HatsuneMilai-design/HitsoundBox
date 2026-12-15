// Both clients use the same Worker. Run its suite without adding Worker types to the desktop build.
await import(new URL('../../../web/tests/cloud/favorites.test.ts', import.meta.url).href);
