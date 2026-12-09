import type { FrameworkType, LinterType } from "@/choices";
import type { Options } from "@/create";

export interface PackageJSON {
  name?: string;
  version?: string;
  private?: boolean;
  description?: string;
  type?: "module" | "commonjs";
  imports?: Record<string, string | Record<string, string>>;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

export type PackageSlice = Pick<PackageJSON, "scripts" | "dependencies" | "devDependencies">;

type FeatureRegistry<T extends string | symbol | number> = Readonly<
  Partial<Record<T, PackageSlice>>
>;

export type FrameworkTemplate = FeatureRegistry<FrameworkType>;

type IntersectionType = "reactEslint" | "tsEslint";
export type LinterTemplate = FeatureRegistry<LinterType>;

type Intersection = PackageSlice & {
  condition: (opts: Options) => boolean;
};

type IntersectionRegistry<T extends string | symbol | number> = Readonly<
  Partial<Record<T, Intersection>>
>;
export type IntersectionTemplate = IntersectionRegistry<IntersectionType>;
