export type ExternalEsExports = "auto" | "named" | "default" | "none";

export interface ExternalEsConfig {
  format: "es";
  url: string;
  exports?: ExternalEsExports;
}

export type External = string | ExternalEsConfig;

export type ExternalFn = (
  id: string,
  importer?: string,
  isResolved?: boolean,
) => External | boolean | undefined;

export type ExternalsItem = Record<string, External> | string | RegExp | ExternalFn;

export type Externals = ExternalsItem | ExternalsItem[];
