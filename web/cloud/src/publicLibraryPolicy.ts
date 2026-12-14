/** 所有匿名公开列表与门禁共用的库可见性规则。 */
type PublicLibrary = {
  visibility?: unknown;
  is_system?: unknown;
  verification_status?: unknown;
  status?: unknown;
};

export function isPublicLibrary(lib: PublicLibrary | null | undefined): boolean {
  return !!lib && lib.visibility === 'public' && lib.status !== 'hidden' &&
    (lib.is_system === 1 || lib.is_system === true ||
      lib.verification_status === 'verified' || lib.verification_status === 'approved');
}

export function publicLibrarySql(alias = 'l'): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(alias)) throw new Error('Invalid library SQL alias');
  return `${alias}.visibility = 'public' AND (${alias}.is_system = 1 OR ${alias}.verification_status IN ('verified','approved')) AND (${alias}.status IS NULL OR ${alias}.status != 'hidden')`;
}
