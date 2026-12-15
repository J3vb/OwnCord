/**
 * Since 2.9 the http plugin's `fetch` sends the request body as the raw IPC
 * payload (a Uint8Array) and its config in a `client-config` header. The
 * mocks and spec wrappers read `args.clientConfig` with `data` as a byte
 * array or null, the shape the plugin sent before. This rewrites the new
 * shape back to it in front of whatever `invoke` is installed now or later,
 * so a spec that wraps `invoke` sees the same arguments as the mock under it.
 *
 * Runs in the page and is serialised with `toString()`: it must stay
 * self-contained, with no imports and no module-level names.
 */
export function installHttpFetchArgs(): void {
  type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>;
  const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
    .__TAURI_INTERNALS__;
  const legacyArgs = (cmd: string, args: unknown, options: unknown): unknown => {
    if (cmd !== "plugin:http|fetch" || !(args instanceof Uint8Array)) return args;
    const header = (options as { headers?: Record<string, string> } | undefined)?.headers?.[
      "client-config"
    ];
    const config = header ? (JSON.parse(decodeURIComponent(header)) as object) : {};
    return { clientConfig: { ...config, data: args.length > 0 ? Array.from(args) : null } };
  };
  const normalize =
    (fn: Invoke): Invoke =>
    (cmd, args, options) =>
      fn(cmd, legacyArgs(cmd, args, options), options);
  let current = normalize(internals.invoke);
  Object.defineProperty(internals, "invoke", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (fn: Invoke) => {
      current = normalize(fn);
    },
  });
}
