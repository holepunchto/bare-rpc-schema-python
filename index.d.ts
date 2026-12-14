import Schema from 'bare-rpc-schema'

interface GenerateOptions {
  /** The roles to declare a class for. Defaults to both roles of the schema. */
  roles?: string[]
}

interface Generated {
  /** The Python module. */
  source: string
  /** The distributions the module imports, mapped to their version specifiers. */
  dependencies: Record<string, string>
}

/**
 * Generate a Python module with a class for each role of the schema.
 * @param schema - The schema to generate the module of.
 * @param opts - The options of the generation.
 * @throws A `TypeError` if a role of `opts.roles` is not a role of the schema. A `SchemaError` if
 * two names of the schema are the same in Python, a name is reserved there, or an enum value or
 * variant branch has no letters or digits to name it by.
 */
declare function generate(schema: Schema, opts?: GenerateOptions): Generated

declare namespace generate {
  /**
   * The name of the class that the generated module declares for `role`. Its handlers are of the
   * class named `<className>Handlers`. It also gives the name of a type, such as `BlobsBlob` for
   * `blobs/blob`.
   */
  function className(role: string): string

  export { type GenerateOptions, type Generated }
}

export = generate
