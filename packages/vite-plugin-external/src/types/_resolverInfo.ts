import type { ExternalEsExports } from "./deps";

export interface ExternalIIFE {
  format: "iife";
  moduleId: string;
  stashPath: string;
  globalName: string;
}

export interface ExternalES {
  format: "es";
  moduleId: string;
  stashPath: string;
  url: string;
  exports: ExternalEsExports;
}

export interface ExternalMetadata {
  externalized: Record<string, ExternalIIFE | ExternalES>;
}
