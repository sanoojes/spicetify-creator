import type { Options } from "@/create";

export type FileAction = {
  modify?: (contents: string, options: Options) => string;
};

export type FileMapping = {
  from: string;
  to: string;
  action?: FileAction;
  isShared?: boolean;
};

export type FileSlice = FileMapping[] | ((options: Options) => FileMapping[]);

export type FileRegistry<T extends string | symbol | number> = Readonly<
  Partial<Record<T, FileSlice>>
>;
