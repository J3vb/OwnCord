export interface NoticePackage {
  name: string;
  version: string;
  license: string;
  url: string;
  note?: string;
  texts: number[];
}

export interface NoticeGroup {
  id: string;
  title: string;
  packages: NoticePackage[];
}

export interface Notices {
  format: 1;
  groups: NoticeGroup[];
  texts: string[];
}

export interface CargoMetadata {
  packages: {
    id: string;
    name: string;
    version: string;
    license?: string | null;
    manifest_path: string;
    source?: string | null;
    repository?: string | null;
  }[];
  workspace_members: string[];
  resolve: {
    root: string;
    nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[];
  };
}

export function detectLicense(text: string): string;

export class TextTable {
  texts: string[];
  add(text: string): number;
  addFile(path: string): number;
  addDir(dir: string): { ids: number[]; license: string };
}

export function packageRoot(id: string): string | null;
export function npmPackages(moduleIds: Iterable<string>, table: TextTable): NoticePackage[];
export function rustPackages(metadata: CargoMetadata, table: TextTable): NoticePackage[];
export function gradleDependencies(gradleText: string): { id: string; version: string }[];
export function unlistedAndroidLibraries(gradleText: string): string[];
export const ANDROID_GRADLE: string;
export function cargoMetadata(triple: string): Promise<CargoMetadata>;
export function buildNotices(input: {
  moduleIds: Iterable<string>;
  rust: CargoMetadata | null;
  platform: string | null;
}): Notices;
