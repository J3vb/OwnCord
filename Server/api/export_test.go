package api

import (
	"context"
	"fmt"
	"image"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/J3vb/OwnCord/Server/safefetch"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/updater"
	"github.com/J3vb/OwnCord/Server/ws"
)

// BroadcastDMOpenForTest exposes broadcastDMOpen for external tests.
func BroadcastDMOpenForTest(ctx context.Context, svc *service.Services, broadcaster DMBroadcaster, channelID int64, targetIDs []int64) {
	broadcastDMOpen(ctx, svc, broadcaster, channelID, targetIDs)
}

// UploadStoreFileForTest exposes uploadStoreFile for external tests, which
// need to drive the MIME-sniffing path directly — e.g. with a reader that
// hands back short reads like a *multipart.Part does — without assembling a
// full HTTP multipart upload.
func UploadStoreFileForTest(ctx context.Context, w http.ResponseWriter, file io.Reader, res *service.StorageReservation, store FileStore) (mimeType string, size int64, width, height *int, ok bool) {
	stored, ok := uploadStoreFile(ctx, w, file, res, store)
	return stored.mime, stored.size, stored.width, stored.height, ok
}

// HandleMetricsForTest exposes handleMetrics for use in external tests.
var HandleMetricsForTest = handleMetrics

// LiveKitHealthHandlerForTest exposes the real handleLiveKitHealth. Prefer it
// over HandleLiveKitHealthForTest, which only re-implements the same shape.
func LiveKitHealthHandlerForTest(hub *ws.Hub) http.HandlerFunc {
	return handleLiveKitHealth(hub)
}

// HandleLiveKitHealthForTest re-implements handleLiveKitHealth against a
// caller-supplied health check.
//
// It does NOT exercise the production handler — the body below is a copy, so
// the two can drift and every test built on this hook would keep passing.
// It survives only because its callers predate LiveKitHealthHandlerForTest;
// new tests should use that instead, and these callers should migrate.
func HandleLiveKitHealthForTest(healthCheck func(context.Context) (bool, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ok, err := healthCheck(r.Context())
		if ok {
			writeJSON(w, http.StatusOK, livekitHealthResponse{
				Status:           "ok",
				LiveKitReachable: true,
			})
			return
		}

		errMsg := "unknown"
		if err != nil {
			errMsg = err.Error()
		}
		writeJSON(w, http.StatusServiceUnavailable, livekitHealthResponse{
			Status:           "degraded",
			LiveKitReachable: false,
			Error:            errMsg,
		})
	}
}

// IsPrivateIPForTest exposes isPrivateIP for use in external tests.
var IsPrivateIPForTest = isPrivateIP

// WebPDimensionsForTest exposes the hand-rolled WebP header reader. It has no
// standard-library counterpart to cross-check it against, so the chunk-flavour
// cases are tested directly rather than only through the upload handler.
var WebPDimensionsForTest = webpDimensions

// BroadcastEmojiSetForTest exposes broadcastEmojiSet for external tests.
func BroadcastEmojiSetForTest(ctx context.Context, svc *service.Services, broadcaster EmojiBroadcaster) {
	broadcastEmojiSet(ctx, svc, broadcaster)
}

// BroadcastStickerSetForTest exposes broadcastStickerSet for external tests.
func BroadcastStickerSetForTest(ctx context.Context, svc *service.Services, broadcaster StickerBroadcaster) {
	broadcastStickerSet(ctx, svc, broadcaster)
}

// SetGIFUpstreamForTest points the GIF proxy at a stub upstream and returns a
// restore func.
//
// The stub is an httptest server on loopback over plain http, and the
// production policy refuses both, so the test fetcher relaxes exactly two
// things — the scheme/port pair and the loopback classification — and keeps
// every ceiling, the redirect budget and the content-type allowlist as
// production has them. Nothing outside a _test.go file may set
// safefetch.Policy.Classify; TestNoProductionOverrideOfSeams enforces that.
func SetGIFUpstreamForTest(baseURL string) (func(), error) {
	u, err := url.Parse(baseURL)
	if err != nil {
		return nil, err
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		return nil, fmt.Errorf("stub upstream %q has no port: %w", baseURL, err)
	}
	policy := safefetch.Policy{
		Schemes:              []string{u.Scheme},
		Ports:                []int{port},
		ContentTypes:         []string{"application/json", "text/plain"},
		MaxRedirects:         0,
		Deadline:             gifUpstreamTimeout,
		MaxBytes:             gifMaxResponseBytes,
		MaxDecompressedBytes: gifMaxResponseBytes,
		MaxConcurrent:        gifMaxConcurrentUpstream,
		Classify: func(addr netip.Addr) error {
			if addr.Unmap().IsLoopback() {
				return nil
			}
			return safefetch.ClassifyAddr(addr)
		},
	}
	stub, err := safefetch.New(policy)
	if err != nil {
		return nil, err
	}
	prevBase, prevFetcher := gifAPIBase, gifFetcher
	gifAPIBase, gifFetcher = baseURL, stub
	return func() { gifAPIBase, gifFetcher = prevBase, prevFetcher }, nil
}

// SetGIFBaseURLForTest points the GIF proxy at a stub upstream while leaving
// the production Fetcher in place, so a test can show that the real policy
// refuses what the relaxed one reaches.
func SetGIFBaseURLForTest(baseURL string) func() {
	prev := gifAPIBase
	gifAPIBase = baseURL
	return func() { gifAPIBase = prev }
}

// SetGIFResolveForTest swaps only the GIF Fetcher's Resolve seam, keeping
// every ceiling — scheme, port, deadline, byte limits, content types,
// concurrency — identical to production, and gifAPIBase untouched (a request
// whose Resolve fails never dials, so there is no need of a stub upstream
// URL). For tests that want a deterministic resolve failure without touching
// real DNS, which a DNS-impaired runner can retry for several seconds.
// Nothing outside a _test.go file may set safefetch.Policy.Resolve;
// TestProductionPolicyShape (safefetch/seams_test.go) enforces that.
func SetGIFResolveForTest(resolve func(ctx context.Context, host string) ([]netip.Addr, error)) (func(), error) {
	stub, err := safefetch.New(safefetch.Policy{
		Schemes:              []string{"https"},
		Ports:                []int{443},
		ContentTypes:         []string{"application/json", "text/plain"},
		MaxRedirects:         0,
		Deadline:             gifUpstreamTimeout,
		MaxBytes:             gifMaxResponseBytes,
		MaxDecompressedBytes: gifMaxResponseBytes,
		MaxConcurrent:        gifMaxConcurrentUpstream,
		Resolve:              resolve,
	})
	if err != nil {
		return nil, err
	}
	prev := gifFetcher
	gifFetcher = stub
	return func() { gifFetcher = prev }, nil
}

// SecurityHeaders is SecurityHeadersWithTLS with TLS disabled (no HSTS).
// Test-only convenience — production always goes through SecurityHeadersWithTLS.
func SecurityHeaders(next http.Handler) http.Handler {
	return SecurityHeadersWithTLS("")(next)
}

// WarnOnServerConfigForTest exposes warnOnServerConfig so B6-6's node_ip
// warning can be asserted without standing up a whole router.
var WarnOnServerConfigForTest = warnOnServerConfig

// WarnOnBrowserClientForTest exposes warnOnBrowserClient with the bundle's
// presence as a parameter, so both builds can be asserted from one binary.
var WarnOnBrowserClientForTest = warnOnBrowserClient

// SetRouteTablePathForTest points the container bridge-gateway lookup at a
// fixture route table for the duration of the test.
func SetRouteTablePathForTest(t *testing.T, path string) {
	t.Helper()
	prev := routeTablePath
	routeTablePath = path
	t.Cleanup(func() { routeTablePath = prev })
}

// SetMiddlewareClockForTest replaces the clock AuthMiddleware's touch
// throttle reads, restoring it when t ends.
func SetMiddlewareClockForTest(t *testing.T, now func() time.Time) {
	prev := middlewareNow
	middlewareNow = now
	t.Cleanup(func() { middlewareNow = prev })
}

// UploadBodyCapForTest exposes uploadBodyCap for external tests.
func UploadBodyCapForTest(fileCap int64) int64 { return uploadBodyCap(fileCap) }

// UploadMultipartMarginForTest is uploadMultipartMargin for external tests.
const UploadMultipartMarginForTest = uploadMultipartMargin

// SetBackgroundWriteTimeoutForTest shortens the bound on AuthMiddleware's
// background session writes, restoring it when tb ends.
func SetBackgroundWriteTimeoutForTest(tb testing.TB, d time.Duration) {
	old := backgroundWriteTimeout
	backgroundWriteTimeout = d
	tb.Cleanup(func() { backgroundWriteTimeout = old })
}

// HandlePrometheusMetricsForTest exposes handlePrometheusMetrics for external tests.
var HandlePrometheusMetricsForTest = handlePrometheusMetrics

// RequestDeadlineExemptForTest exposes the exempt-table lookup (WP 4.1c).
func RequestDeadlineExemptForTest(method, escapedPath string) bool {
	return requestDeadlineExemptRequest(method, escapedPath)
}

// RequestDeadlineExemption is one exempt-table row, for external tests.
type RequestDeadlineExemption struct {
	Method, Pattern, Reason string
}

// RequestDeadlineExemptionsForTest lists the exempt table (WP 4.1c).
func RequestDeadlineExemptionsForTest() []RequestDeadlineExemption {
	out := make([]RequestDeadlineExemption, 0, len(requestDeadlineExempt))
	for _, e := range requestDeadlineExempt {
		out = append(out, RequestDeadlineExemption{Method: e.method, Pattern: e.path.String(), Reason: e.reason})
	}
	return out
}

// SetRestRequestDeadlineForTest sets the request deadline for the test and
// restores it afterwards (WP 4.1c). Tests that use it must not run in parallel.
func SetRestRequestDeadlineForTest(t testing.TB, d time.Duration) {
	t.Helper()
	old := restRequestDeadline
	restRequestDeadline = d
	t.Cleanup(func() { restRequestDeadline = old })
}

// ValidateHEICForTest exposes validateHEIC for external tests.
func ValidateHEICForTest(r io.ReaderAt, size int64) (quarterTurn bool, err error) {
	info, err := validateHEIC(r, size)
	return info.quarterTurn, err
}

// ConvertedSizeForTest exposes convertedSize: the upright size and the color
// model a HEIC or TIFF conversion is sized by.
func ConvertedSizeForTest(r io.ReadSeeker, mimeType string) (image.Config, error) {
	return convertedSize(r, mimeType)
}

// HEICItemForTest is an item the HEIC layout check found the decoder reads:
// its extents in the file ({offset, length} each, none for data in idat) and,
// for a coded item, its decoder configuration record.
type HEICItemForTest struct {
	ID      uint32
	Extents [][2]uint64
	HvcC    []byte
}

// HEICPlanForTest runs the layout check and returns the grids and coded items
// it walked, in the order it walked them.
func HEICPlanForTest(r io.ReaderAt, size int64) (grids, coded []HEICItemForTest, err error) {
	_, m, plan, err := checkHEIC(r, size)
	if err != nil {
		return nil, nil, err
	}
	describe := func(ids []uint32) []HEICItemForTest {
		out := make([]HEICItemForTest, 0, len(ids))
		for _, id := range ids {
			it := HEICItemForTest{ID: id}
			if !m.inIdat[id] {
				for _, e := range m.extents[id] {
					it.Extents = append(it.Extents, [2]uint64{e.off, e.length})
				}
			}
			it.HvcC, _ = m.property(id, "hvcC")
			out = append(out, it)
		}
		return out
	}
	return describe(plan.grids), describe(plan.coded), nil
}

// SetFileLinkTTLForTest shortens the minted file-link lifetime and returns the
// restore func.
func SetFileLinkTTLForTest(d time.Duration) func() {
	old := fileLinkTTL
	fileLinkTTL = d
	return func() { fileLinkTTL = old }
}

// FileLinkMaxEntriesForTest is the link map's hard cap.
const FileLinkMaxEntriesForTest = fileLinkMaxEntries

// FileLinksForTest exposes the link store so the cap and sweep can be driven
// without minting thousands of sessions.
type FileLinksForTest struct{ l *fileLinks }

func NewFileLinksForTest(now func() time.Time) *FileLinksForTest {
	l := newFileLinks()
	l.now = now
	return &FileLinksForTest{l: l}
}

func (f *FileLinksForTest) Issue(fileID, hash string) (string, time.Time, error) {
	return f.l.issue(fileID, hash)
}

func (f *FileLinksForTest) Lookup(token, fileID string) (string, bool) {
	return f.l.lookup(token, fileID)
}

func (f *FileLinksForTest) Size() int { return f.l.size() }

// SniffMIMEForTest exposes the upload content sniffer.
func SniffMIMEForTest(header []byte) string { return sniffMIME(header) }

// Link-store limits the tests drive.
const (
	FileLinkMaxPerCredentialForTest   = fileLinkMaxPerCredential
	FileLinkRateLimitPerMinuteForTest = fileLinkRateLimitPerMinute
)

// SetTransferProgressTimeoutForTest shortens the transfer idle rule for the
// test and restores it afterwards. Tests that use it must not run in parallel.
func SetTransferProgressTimeoutForTest(t testing.TB, d time.Duration) {
	t.Helper()
	old := transferProgressTimeout
	transferProgressTimeout = d
	t.Cleanup(func() { transferProgressTimeout = old })
}

// SetLiveKitProxyDialTimeoutForTest shortens the proxy's backend dial bound and
// returns the restore.
func SetLiveKitProxyDialTimeoutForTest(d time.Duration) func() {
	prev := wsProxyDialTimeout.Swap(int64(d))
	return func() { wsProxyDialTimeout.Store(prev) }
}

var (
	TruncateCloseReasonForTest = truncateCloseReason
	SendableCloseCodeForTest   = sendableCloseCode
)

// UseThumbSlotsForTest makes the thumbnail handlers built after it share n
// slots and wait at most wait for one. hold takes every slot and returns
// their release; restore puts production sizing back.
func UseThumbSlotsForTest(n int, wait time.Duration) (hold func() (release func()), restore func()) {
	slots := makeThumbSlots(n, wait)
	prev := newThumbSlots
	newThumbSlots = func() *thumbSlots { return slots }
	resetSharedThumbSlots()
	hold = func() func() {
		if err := slots.sem.Acquire(context.Background(), slots.size); err != nil {
			panic(err)
		}
		return func() { slots.sem.Release(slots.size) }
	}
	return hold, func() { newThumbSlots = prev; resetSharedThumbSlots() }
}

// IssuedCredentialForTest is the credential AdmitAllVoiceSessionsForTest hands the proxy.
const IssuedCredentialForTest = "issued-credential-for-test"

// AdmitAllVoiceSessionsForTest is a VoiceSessionGate that admits every request,
// for proxy tests about transport rather than admission.
func AdmitAllVoiceSessionsForTest(context.Context, string) (ws.VoiceSessionTicket, error) {
	return ws.VoiceSessionTicket{
		Token:   IssuedCredentialForTest,
		Confirm: func(context.Context) error { return nil },
	}, nil
}

// Group creation limits, for tests that fill the daily budget without waiting out the minute one.
const (
	DMGroupCreatePerMinute = dmGroupCreatePerMinute
	DMGroupCreatePerDay    = dmGroupCreatePerDay
	DMGroupCreateMinuteKey = dmGroupCreateMinuteKey
	DMGroupCreateDayKey    = dmGroupCreateDayKey
)

// CompressJSONForTest is the REST compression middleware, for identifying it
// in a chi.Walk.
var CompressJSONForTest = compressJSON

// CompressedRESTRoutesForTest returns the reviewed REST compression allow-list.
func CompressedRESTRoutesForTest() map[string]string { return compressedRESTRoutes }

// MediaSuffixForMIMEForTest exposes mediaSuffixForMIME for external tests.
func MediaSuffixForMIMEForTest(mime string) string { return mediaSuffixForMIME(mime) }

// HandleBatchForTest exposes handleBatch, with root as the router its sub-requests re-enter.
func HandleBatchForTest(root http.Handler) http.HandlerFunc { return handleBatch(root) }

// BatchAllowedForTest lists the batch allow-list as chi route patterns and sample paths.
func BatchAllowedForTest() (routes, samples []string) {
	for _, a := range batchAllowed {
		routes = append(routes, a.route)
		samples = append(samples, a.sample)
	}
	return routes, samples
}

// BatchPathAllowedForTest exposes batchPathAllowed.
func BatchPathAllowedForTest(escapedPath string) bool { return batchPathAllowed(escapedPath) }

// signedEpochReleases is the real updater with its signed-manifest epoch replaced: the api tests cannot
// sign a manifest with the release key, and the verification itself is covered in package updater.
type signedEpochReleases struct {
	*updater.Updater
	epoch int
}

func (s signedEpochReleases) ReleaseProtocolEpoch(context.Context, updater.UpdateInfo) (int, error) {
	return s.epoch, nil
}

// MountClientUpdateRouteWithSignedEpochForTest mounts the client-update endpoint as if every release's
// manifest verified and declared epoch.
func MountClientUpdateRouteWithSignedEpochForTest(r chi.Router, u *updater.Updater, epoch int) {
	mountClientUpdateRoute(r, signedEpochReleases{Updater: u, epoch: epoch})
}

// ClientEpochOfferedForTest exposes clientEpochOffered.
func ClientEpochOfferedForTest(epoch int) bool { return clientEpochOffered(epoch) }

// BatchGzipRoutesForTest lists the routes on batchGzipRoutes.
func BatchGzipRoutesForTest() []string {
	out := make([]string, 0, len(batchGzipRoutes))
	for route := range batchGzipRoutes {
		out = append(out, route)
	}
	return out
}

// BatchCompressibleForTest reports whether a batch of these paths would be gzipped.
func BatchCompressibleForTest(paths ...string) bool {
	entries := make([]batchRequestEntry, len(paths))
	for i, p := range paths {
		entries[i] = batchRequestEntry{ID: strconv.Itoa(i), Path: p}
	}
	return batchCompressible(entries)
}

// UserActionPerMinute is the per-account budget of perUserActionLimit.
const UserActionPerMinute = userActionRateLimitPerMinute
