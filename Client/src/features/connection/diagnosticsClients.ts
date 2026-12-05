/** The app's API and socket clients, handed over at boot for the connection
 *  diagnostics, which load with the Settings panel that runs them. */
import type { ApiClient } from "@lib/api";
import type { WsClient } from "@lib/ws";

interface DiagnosticsClients {
  readonly api: ApiClient;
  readonly ws: WsClient;
}

let clients: DiagnosticsClients | null = null;

export function setDiagnosticsClients(api: ApiClient, ws: WsClient): void {
  clients = { api, ws };
}

export function diagnosticsClients(): DiagnosticsClients | null {
  return clients;
}
