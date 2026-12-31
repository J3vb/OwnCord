package api

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/syncutil"
)

// discoveryResponse is GET /api/v1/discovery: what the owner wrote for the public server list. The name, icon
// and protocol epoch are in server-info. ApplyTokenHash lets the list check that an application came from this
// server's owner, who alone sees the code; the code itself is never on this page.
type discoveryResponse struct {
	Description       string   `json:"description"`
	Tags              []string `json:"tags"`
	Languages         []string `json:"languages"`
	Region            string   `json:"region"`
	AcceptsNewMembers bool     `json:"accepts_new_members"`
	ApplyTokenHash    string   `json:"apply_token_hash"`
}

// handleDiscovery answers 404 only when Discovery is known to be off: the list drops a server on that answer,
// so settings that cannot be read are a 500. Answers and failures are cached as server-info's are.
func handleDiscovery(svc *service.Services) http.HandlerFunc {
	var mu syncutil.Mutex
	var cachedAt time.Time
	var cached service.DiscoveryListing
	var cachedErr error
	return func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		if cachedAt.IsZero() || time.Since(cachedAt) >= serverInfoCacheTTL {
			// The answer is shared, so the first caller hanging up must not fail it for the rest.
			ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), serverInfoReadTimeout)
			cached, cachedErr = svc.Settings.Discovery(ctx)
			cancel()
			cachedAt = time.Now()
			if cachedErr != nil {
				slog.Error("failed to read the discovery settings", "error", cachedErr)
			}
		}
		listing, err := cached, cachedErr
		mu.Unlock()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, httperr.CodeInternalError, "internal server error")
			return
		}
		if !listing.Enabled {
			writeErr(w, http.StatusNotFound, httperr.CodeNotFound, "discovery is off")
			return
		}
		writeJSON(w, http.StatusOK, discoveryResponse{
			Description:       listing.Description,
			Tags:              listing.Tags,
			Languages:         listing.Languages,
			Region:            listing.Region,
			AcceptsNewMembers: listing.AcceptsNewMembers,
			ApplyTokenHash:    listing.ApplyTokenHash,
		})
	}
}
