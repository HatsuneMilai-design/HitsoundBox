import path from 'node:path';

export function isBarePackageImport(source: string) {
  return !source.startsWith('@shared/') &&
    /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[^:\\]*)?$/.test(source);
}

type Resolver = {
  resolve(source: string, importer: string, options: object): Promise<{ id: string } | null>;
};

export function resolveSharedBareDeps(appRoot: string) {
  const sharedRoot = path.resolve(appRoot, '../packages/shared/src') + path.sep;
  const anchor = path.join(appRoot, 'src', '__shared_resolve_anchor__.ts');
  return {
    name: 'resolve-shared-bare-deps',
    enforce: 'pre' as const,
    resolveId(this: Resolver, source: string, importer: string | undefined, options: object) {
      if (!importer) return null;
      const file = path.normalize(importer.split('?')[0]);
      if (!file.startsWith(sharedRoot)) return null;
      // The editor is shared, but each app still owns this stylesheet.
      if (source === '../NewcomerEventSection.css' &&
          file === path.join(sharedRoot, 'components/events/EventMarkdownEditor.tsx')) {
        return this.resolve('./components/NewcomerEventSection.css', anchor, { ...options, skipSelf: true });
      }
      if (!isBarePackageImport(source)) return null;
      return this.resolve(source, anchor, { ...options, skipSelf: true });
    },
  };
}
