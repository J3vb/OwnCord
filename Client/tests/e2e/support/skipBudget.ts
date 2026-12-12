/**
 * Reporter that fails a run when more tests skipped than its budget allows.
 * A skip never fails a run by itself, so a broken fixture or a helper that
 * skips when its precondition is missing could turn a suite into skips and
 * leave the job green. Raise a budget only together with the reason for the
 * new skip.
 */
import type { Reporter, TestCase } from "@playwright/test/reporter";

export interface SkipBudgetOptions {
  /** The most tests that may end skipped. */
  readonly max: number;
  /** Skips of tests with this tag are not counted: another run executes them. */
  readonly exemptTag?: string;
}

export default class SkipBudgetReporter implements Reporter {
  private readonly max: number;
  private readonly exemptTag: string | undefined;
  private readonly skipped = new Set<TestCase>();

  constructor(options: SkipBudgetOptions) {
    this.max = options.max;
    this.exemptTag = options.exemptTag;
  }

  onTestEnd(test: TestCase): void {
    const exempt = this.exemptTag !== undefined && test.tags.includes(this.exemptTag);
    if (test.outcome() === "skipped" && !exempt) this.skipped.add(test);
    else this.skipped.delete(test);
  }

  // Throws rather than returning a failed status: `playwright merge-reports`,
  // which applies this budget to a sharded run, ignores the status a reporter
  // returns and fails only on a reporter error. A plain run fails on either.
  onEnd(): void {
    if (this.skipped.size <= this.max) return;
    const titles = [...this.skipped].map((t) => `  ${t.titlePath().filter(Boolean).join(" › ")}`);
    const message = `${this.skipped.size} tests skipped; this run allows ${this.max}.`;
    console.error(
      `\n${message} ` +
        "Find what made them skip, or raise the budget in the config with the reason:\n" +
        titles.join("\n"),
    );
    throw new Error(message);
  }
}
