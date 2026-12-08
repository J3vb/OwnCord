import type { GifApi, GifFavoritesApi } from "@lib/media/gifProvider";

export interface GifPickerOptions {
  /** GIF endpoints on the user's own server. */
  readonly api: GifApi & GifFavoritesApi;
  /** `previewUrl` is the small thumbnail the grid showed, for a preview of the pick. */
  readonly onSelect: (gifUrl: string, previewUrl: string) => void;
  readonly onClose: () => void;
  /**
   * Called when the server reports GIFs are not configured (503 GIF_DISABLED).
   * The caller uses this to disable its GIF affordance so the user is not
   * offered a feature this server does not have.
   */
  readonly onUnavailable?: (reason: string) => void;
}
