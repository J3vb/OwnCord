# After bughunt-fix: proof, leftovers, review

## Proving each commit

Reverse-apply onto the tip, never check out a mid-branch snapshot: stacked
waves pile commits onto shared files, and a snapshot restore corrupts every
later check. Rust commits with in-file `#[cfg(test)]` tests need the split at
the `mod tests` boundary. Race/deadlock-class fixes prove under their detector
(`go test -race ./<pkg>/`); a cross-stack commit (a vitest file pinning a
`src-tauri/` config) proves with the test file's own runner.

While you do this the working tree is not a stable read surface: anything
reading concurrently must read committed objects (`git show HEAD:<path>`).

## Uncommitted leftovers

A blocked or declined cluster can leave its edits and a new failing test
uncommitted. The gate's "N uncommitted modifications at gate time" note is the
list. **Classify before discarding**: a modified TRACKED test file may be a
required companion to a committed fix. Two known mechanisms: the old test
locked the old buggy behaviour, or the fix widened an interface that a fake in
another test file must now implement. The decisive test: `git stash push --
<file>`, then compile/test the committed state alone. If it fails, the
modification is a companion: fold it into the causing commit (fixup +
autosquash) or commit it with attribution. Only then discard true debris. A
reflexive `git add -A` would commit tests that describe unfixed defects into a
public repo.

**Capture before destroying, as separate verified steps.** Copy blocked or
declined edits aside (or `git stash push -u` after confirming it saved
something) BEFORE any rm/checkout, and never chain capture and destroy in one
command (`git diff /dev/null <file>` fails outright on Windows git and has
deleted debris before it was saved). Never blind `git stash pop`: a push on a
clean tree saves nothing, and the pop then grabs whatever foreign stash sits on
top. Pop only a ref you verified your own push created; for comparisons, read
old versions with `git show <ref>:<path>` instead of stashing.

## Audit what got committed

Parallel fix agents share the tree, so a prove agent can commit a sibling
cluster's content from a shared test file or regenerated output. Grep the
committed tests for finding ids outside the run's fixed set, and re-run the
generated-code verifies (sqlc, protocol) after the debris discard: a mismatch
means a commit carries foreign regen content. Anything pinning or describing an
UNFIXED finding must be excised from history (amend + rebase onto the amended
commit), not removed by a follow-up commit.

## Review the branch

Diff against the merge-base, `git diff origin/dev...HEAD` (three dots): a
concurrent merge plus a background fetch can move the base mid-run and turn a
two-dot diff into phantom deletions. If origin moved, confirm zero file overlap
and a clean `git merge-tree --write-tree origin/dev HEAD` before opening the PR
by hand.
