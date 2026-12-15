// Types for vitest.config.ts and tests/unit/coverage-floors.test.ts.

export type CoverageMetric = "statements" | "branches" | "functions" | "lines";

export type MetricFloors = Record<CoverageMetric, number>;

/** vitest's `coverage.thresholds`: the global floors plus one entry per glob. */
export type CoverageThresholds = MetricFloors & Record<string, number | MetricFloors>;

export const METRICS: readonly CoverageMetric[];

/** Source files (not tests, not .d.ts) a glob names, relative to root. */
export function sourceFilesFor(glob: string, root: string): string[];

/** Checks a parsed floor file and turns it into vitest thresholds. Throws on a
 *  missing or out-of-range floor, an unknown key, or a glob matching no file. */
export function coverageThresholds(floors: unknown, root: string): CoverageThresholds;

/** Reads the floor file at `fileUrl`; globs are relative to its folder. */
export function loadCoverageThresholds(fileUrl: URL): CoverageThresholds;
