package api

import "strings"

// batchGzipScope says which replies a batch route's reply may share a gzip stream with.
type batchGzipScope int

const (
	// batchGzipServer is a server-wide list every member reads.
	batchGzipServer batchGzipScope = iota + 1
	// batchGzipChannel is one channel's content, keyed by the channel id in the path.
	batchGzipChannel
)

// batchGzipRoutes is the reviewed list of batch routes whose replies may be gzipped together, a subset of
// compressedRESTRoutes. The replies of one batch share one compression stream, so a route goes on this list
// only after it has been reviewed against every other route on it: nothing private to the requester (DM and
// request lists, saved GIFs, settings, sessions, tokens) may share a stream with text other members can
// write. A batch is compressed only when every entry is listed and all entries have one scope: server-wide
// lists only, or one channel only (a DM's history is a channel's history, and never shares a stream with
// another channel's or with a list).
var batchGzipRoutes = map[string]batchGzipScope{
	"/api/v1/emoji/":                                    batchGzipServer,
	"/api/v1/stickers/":                                 batchGzipServer,
	"/api/v1/channels/{id}/messages":                    batchGzipChannel,
	"/api/v1/channels/{id}/messages/around/{messageId}": batchGzipChannel,
	"/api/v1/channels/{id}/pins":                        batchGzipChannel,
	"/api/v1/channels/{id}/threads":                     batchGzipChannel,
}

// batchCompressible reports whether the batch may be gzipped: every entry is on batchGzipRoutes, and all
// entries share one scope. One entry outside the list, refused ones included, keeps the whole reply plain.
func batchCompressible(entries []batchRequestEntry) bool {
	scope := ""
	for _, e := range entries {
		pathPart, _, _ := strings.Cut(e.Path, "?")
		row, ok := batchRow(batchSubPathPrefix + pathPart)
		if !ok {
			return false
		}
		var key string
		switch batchGzipRoutes[row.route] {
		case batchGzipServer:
			key = "server"
		case batchGzipChannel:
			id, _, _ := strings.Cut(strings.TrimPrefix(pathPart, "/channels/"), "/")
			key = "channel " + id
		default:
			return false
		}
		if scope != "" && key != scope {
			return false
		}
		scope = key
	}
	return scope != ""
}
