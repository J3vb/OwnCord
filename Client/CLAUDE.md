# OwnCord Client (Tauri v2)

TypeScript frontend (Vite, vanilla TS — no React/Vue) plus a deliberately thin
Rust backend in `src-tauri/` for native APIs only. LiveKit handles voice/video.

## Layout

- `src/` layers, highest first: `main.ts` and `app/`, then `pages/`, then
  `features/`, then `stores/`, then `lib/`, `platform/` and `i18n/`, then
  `styles/` and `assets/`. There is no `components/`.
  - `app/` is the composition layer above `pages/` and the only code besides
    `main.ts` that may import `pages/`: modules export functions or types with
    no top-level side effects, and `main.ts` calls their `install*`/`create*`
    functions at its boot-order position. Relative imports, no `@app` alias.
  - `pages/` is wiring only. Screens and feature logic live in `features/`
    (new or extracted code goes there, with relative imports); shared UI lives
    in `lib/ui/`.
  - `stores/` holds observable stores. `messages.store`'s reducers live in
    `features/messaging/`: import its mutators from `@stores/messages.store`,
    never from the reducer modules. A store or `lib/` module split by concern
    keeps its pieces in its own layer, so no split adds an upward import.
- `features/voice/livekitSession.ts` and `livekitE2EE.ts` are facades over the
  modules beside them (the `e2ee*.ts` files are `E2EEManager`'s).
- `features/navigation/destinations.ts` is the destination map: a feature
  plugs in by adding its entry there, never by editing MainPage/SidebarArea.
  `uiStore.activeView` has one writer there.
- `styles/app.css` is an `@import` manifest over `styles/app/*.css`; its import
  order is the cascade, so add rules to the owning fragment and never reorder
  imports or move rules between fragments in a visual PR. Unit tests that pin
  CSS rules assert on the Lightning CSS parse through
  `tests/helpers/app-css.ts`, never on its source text.
- UI text lives in the `src/i18n/` English catalogs (rules in `format.ts`'s
  header); `tests/unit/ui-strings.test.ts` fails on new text outside one,
  against the shrink-only `scripts/ui-strings-baseline.json`. Native
  user-visible text lives only in `src-tauri/src/text.rs`.
- `platform/contracts/` holds the type-only desktop/browser seam interfaces and
  `platform/desktop/` implements them. It is the only place under `src/` a
  `@tauri-apps` import may appear (eslint, static and dynamic imports). Feature
  code reaches native APIs through the `desktop` registry
  (`platform/desktop/index.ts`); keep a native module that is lazy today a
  dynamic `import()` inside its desktop method, or it lands in the startup
  chunk. Map and rules:
  [docs/architecture/platform-contracts.md](../docs/architecture/platform-contracts.md).
- Tests: `tests/unit`, `tests/integration`, `tests/contract` (vitest, jsdom),
  `tests/e2e`, `tests/e2e/admin`, `tests/e2e/native` (Playwright),
  `tests/browser` (vitest browser mode). A test whose assertions read, import
  or execute a **`Server/`-owned** artifact belongs in `tests/contract`;
  reading `src-tauri/` is an ordinary unit test
  ([docs/contributing.md](../docs/contributing.md#testing)).

## Guardrails (frontend and Tauri)

- **`any` is banned.** Use the precise type, a generated protocol type, or
  `unknown` plus a narrowing check. `@typescript-eslint/no-explicit-any` is an
  error in `eslint.config.js`, and `src/` has no use left — never add an
  `eslint-disable` for this rule.
- **Every Tauri `invoke()` is wrapped in `try/catch`** where it is called, in
  `src/platform/desktop/`, and the `catch` yields a typed result or a
  user-visible error, never an unhandled or `void`ed rejection. Use
  `nativeInvoke.ts` (`tryInvoke`, or `invokeOrThrow` with a `NativeCallError`);
  `local/invoke-needs-try-catch` fails a bare `invoke`.
- **WebSocket state stays isolated per connection attempt.** `src/lib/ws.ts`
  tags each `connect()` with a generation counter so a stale socket's events
  cannot touch the live connection. A handler checks it still owns the attempt
  before acting, and reconnect cleanup touches only its own attempt's
  resources.
- **Server events reach stores only through `src/app/dispatcher.ts`.** Its
  `ws.on(...)` subscriptions call the plain handler functions in
  `src/features/*/wsHandlers.ts`, which only `dispatcher.ts` imports
  (`src/features/dispatcherDoor.test.ts`). Other modules may register
  `ws.on(...)` for page-local UI that only _reads_ store state;
  `local/no-store-write-in-ws-on` catches the common write, not every one.
  Every custom lint rule has a canary in `tests/unit/eslint-rules-canary.test.ts`.

## Gotchas

- **Layers import downward or sideways only** (`local/layer-direction`, an
  error on `src/**/*.ts` except tests; `import type` does not count). Three
  upward edges are sanctioned: `messages.store` over its reducer modules,
  `lib/api.ts` reading the NSFW consent gate
  (`features/content-consent/nsfw.ts`, `channels.store`) so every
  channel-content call passes it, and `platform/desktop/pushToTalkService.ts`
  reading `voice.store` for its key-edge checks. Older ones sit in the
  shrink-only `scripts/layer-baseline.json` (lower the cap in
  `tests/unit/layer-baseline.test.ts` when you remove one); `src/pages/` has a
  shrink-only line cap (`tests/unit/pages-size-ratchet.test.ts`). Rank list and
  aliases: [docs/code-style.md](../docs/code-style.md).
- **No function over complexity 15 or nesting depth 4** (errors, no baseline):
  split with named helpers, lookup tables and early returns.
- **No import cycles** (`npm run lint:cycles` at `--max-warnings=0`). Invert
  the edge instead of importing upward: a lower module exposes a register hook
  (`registerSessionReset` in `lib/net/sessionRegistry.ts` for per-server
  resets; `lib/voice/voiceSessionLoader.ts` is the only way from `auth.store`
  or push-to-talk to the voice facade). `features/messaging/content/attachments.ts`
  is the leaf every renderer imports: it never imports a sibling renderer.
- Voice sessions are superseded, not cancelled. `LiveKitSession` re-entry
  points check whether a newer attempt owns the shared state before tearing
  anything down, so cleanup in an aborted path must be scoped to that attempt's
  own room — a global `leaveVoice()` there kills the live session.
- Voice E2EE is key-holder based with TOFU identity pinning. Anything touching
  `livekitE2EE.ts`, its `features/voice/e2ee*.ts` modules or
  `features/connection/identity.ts` must preserve the epoch/keypair staleness
  guards and must never report an unverified peer as verified.
- **Linux voice/video runs in the Rust backend** (`src-tauri/src/native_voice/`,
  LiveKit's Rust SDK; WebKitGTK has no WebRTC) behind the `livekitSession`
  facade. `isLinuxDesktop()` (`lib/hostOs.ts`) is the only switch; keep
  `joinOrchestration`/`mediaControl` platform-blind and choose by capability
  (`inPlaceSourceChange`, `globalShortcuts.status().backend`), never a new
  `isLinuxDesktop()` branch. A Linux Rust build needs clang >= 21 and a
  prebuilt libwebrtc: `eval "$(Client/scripts/linux-webrtc-toolchain.sh)"` in
  each shell before `cargo` (the ci-check verify script does it). Read
  [docs/architecture/linux-native-voice.md](../docs/architecture/linux-native-voice.md)
  before touching native voice, camera, screen share, codecs or global keys.
- **Lifecycle ownership is enforced.** `Disposable` (`src/lib/disposable.ts`)
  owns component, overlay and render lifetimes; `SessionScope`
  (`src/lib/net/sessionScope.ts`) owns session-bound async work.
  `tests/unit/lifecycle-ownership.test.ts` (rules R1-R4: listeners take a
  `signal`, timers keep a handle or use `setOwnedTimeout` from `src/lib/dom.ts`,
  `new AbortController` only in the primitives)
  and `tests/helpers/lifecycle.ts` (no listener or interval left alive by a
  test) fail on new unowned sites; both baselines only shrink. Soak bars and
  the native-voice IPC rules:
  [docs/architecture/client.md](../docs/architecture/client.md#lifecycle-ownership).
- The unit suite runs in vitest's `vmForks` pool with a 2 s budget per test:
  wait on fake timers, never on the real clock. A file that needs Node's realm
  (its own JSDOM, Playwright, `window.location` redefined, `instanceof` against
  a value from Node) goes on the shrink-only `NODE_PROCESS_FILES` list in
  `vitest.config.ts`.
  The nightly mutation run has no VM workers: there a jsdom `DOMException` is
  not `instanceof Error`, so a test that counts on it passes here and stops
  the nightly. Reproduce with `npx vitest run --pool=forks <file>`.
- Node's Web Storage shadows jsdom's: `vitest.config.ts` appends
  `--no-experimental-webstorage` to `NODE_OPTIONS` and `tests/setup.ts` throws
  if it did not arrive. If storage tests fail en masse, check that block first
  (`poolOptions.forks.execArgv` does not work — vitest replaces it).
- A new Tauri `invoke` command, Android-only ones included, needs a stub in
  `tests/e2e/helpers.ts`, or the parity e2e fails with "Unexpected IPC
  command". No unit test catches it.
- Do not run `npm run tauri build` locally; the desktop build is CI-only.
