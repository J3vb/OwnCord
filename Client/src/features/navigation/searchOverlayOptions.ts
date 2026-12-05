/** The search overlay's options: how it runs a search and what its results do. */
import type { SearchResultItem, SearchResponse } from "@lib/types";
import type { SearchSort } from "./searchDeckHead";

export interface SearchOverlayOptions {
  /**
   * Run one search page. `before` pages a newest-first result set (the
   * previous page's next_before cursor); omit it for the first page.
   */
  readonly onSearch: (
    query: string,
    channelId?: number,
    signal?: AbortSignal,
    before?: number,
    /** Deck on a desktop only: Newest or Best. Classic passes four arguments. */
    sort?: SearchSort,
  ) => Promise<SearchResponse>;
  readonly onSelectResult: (result: SearchResultItem) => void;
  readonly onClose: () => void;
  /** The channel the overlay opened on; omitted behind the NSFW gate. */
  readonly currentChannelId?: number;
}
