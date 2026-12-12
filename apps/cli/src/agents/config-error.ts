/** A user's config file that cannot be read safely. The CLI stops without writing anything to it. */
export class ConfigFileError extends Error {
  constructor(readonly path: string, reason: string) {
    super(`No modifiqué ${path} porque ${reason}. Revísalo (o muévelo) y vuelve a intentarlo; tu archivo quedó igual.`);
  }
}
