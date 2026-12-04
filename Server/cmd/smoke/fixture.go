package main

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"mime/multipart"
	"net/http"
	"path/filepath"
	"slices"
	"time"
)

// The fixture turns a bare server into an install an owner would recognise (owner, member, messages,
// settings, attachment, backup): the upgrade question is whether what was there is preserved, which a cold
// boot cannot answer. The community half (member, messages, settings, sign-in) is in fixture_community.go.

const (
	// fixtureUser and fixturePassword go through POST /admin/api/setup (auth.ValidatePasswordStrength, 8-72
	// bytes); a throwaway server in a temp directory, not a secret.
	fixtureUser     = "rehearsal-owner"
	fixturePassword = "rehearsal-passphrase" //nolint:gosec // throwaway account on a temp-dir server, deleted with it

	// fixturePayloadSize exceeds one filesystem block, so a truncated copy shows as a digest mismatch.
	fixturePayloadSize = 64 * 1024
	fixtureFilename    = "rehearsal-attachment.bin"

	// fixturePayloadDigest is sha256(fixturePayload()) pinned as a literal: recomputing it would make every
	// assertion agree with whatever fixturePayload returns.
	fixturePayloadDigest = "de3f3404598736bd6abece44ed40b347febf99becf1a476f0d18fdc9a32a6166"

	// fixtureTimeout bounds every call so a server that stopped answering fails the phase instead of hanging.
	fixtureTimeout = 30 * time.Second
)

// credentialFiles are the on-disk secrets beside the database that are not in a backup: losing one is silent
// at boot and surfaces later (TOTP enrolments invalid, push stopped). Slash form.
var credentialFiles = []string{
	"data/totp.key",
	"data/erasure.key",
	"data/push_vapid.key",
}

// The generated certificate carries no SANs (Server/auth/tls.go), so no RootCAs pool can verify it; this
// client only talks to a server this harness launched on loopback.
var fixtureClient = &http.Client{
	Timeout: fixtureTimeout,
	Transport: &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // #nosec G402
	},
}

type fixture struct {
	// token is the pre-upgrade session token, reused after the upgrade so "authenticated downloads still work"
	// is real. It also asserts the database survived: data/chatserver.db is not hashed (WAL churn and forward
	// migrations rewrite it), but this token authenticating after the swap proves the session row, user and
	// schema came from the pre-upgrade database; a recreated one would 401 every captureState call.
	token string
	// attachmentID is the /api/v1/files/{id} segment and the file name under data/uploads (Server/storage saves
	// under the id verbatim).
	attachmentID string
	// backupName is the backup created before the upgrade, so the first capture can be checked for it.
	backupName string
	// memberToken is the member's pre-upgrade session, checked like token.
	memberToken string
	// channelID is the text channel the fixture's messages are in.
	channelID int64
	// messages is what populateCommunity posted, id -> "author: content", so the first capture is anchored to it.
	messages map[string]string
}

func installFixture(baseURL, serverLog string) (fixture, error) {
	token, err := runSetup(baseURL, serverLog)
	if err != nil {
		return fixture{}, err
	}
	id, err := uploadAttachment(baseURL, token)
	if err != nil {
		return fixture{}, err
	}
	// Before the backup, so the backup the rollback recipe relies on holds the community too.
	c, err := populateCommunity(baseURL, token)
	if err != nil {
		return fixture{}, err
	}
	backup, err := createBackup(baseURL, token)
	if err != nil {
		return fixture{}, err
	}
	// Prove the attachment round-trips now, on the version that stored it: compare() is only a delta, so a
	// download already wrong before the upgrade would pass.
	got, err := fetchAttachment(baseURL, token, id)
	if err != nil {
		return fixture{}, err
	}
	if got.digest != fixturePayloadDigest || got.length != fixturePayloadSize {
		return fixture{}, fmt.Errorf(
			"the fixture attachment does not round-trip: downloaded %s (%d bytes), uploaded %s (%d bytes)",
			got.digest, got.length, fixturePayloadDigest, fixturePayloadSize)
	}
	fmt.Printf("fixture: owner %q, member %q, %d messages in channel %d, attachment %s, backup %s\n",
		fixtureUser, fixtureMember, len(c.messages), c.channelID, id, backup)
	return fixture{
		token:        token,
		attachmentID: id,
		backupName:   backup,
		memberToken:  c.memberToken,
		channelID:    c.channelID,
		messages:     c.messages,
	}, nil
}

// createBackup takes the backup the rollback recipe tells owners to take and returns its name; the list is
// read back and must contain it, or a 200 that produced no file would make "every backup survived" hold
// vacuously.
func createBackup(baseURL, token string) (string, error) {
	var created struct {
		Path string `json:"path"`
	}
	if err := request(http.MethodPost, baseURL+"/admin/api/backup", token, "", nil, http.StatusOK, &created); err != nil {
		return "", fmt.Errorf("creating a database backup: %w", err)
	}
	if created.Path == "" {
		return "", errors.New("the backup endpoint returned 200 with no name")
	}
	names, err := listBackups(baseURL, token)
	if err != nil {
		return "", err
	}
	if !slices.Contains(names, created.Path) {
		return "", fmt.Errorf("backup %s was reported as created but is not in the backup list %v", created.Path, names)
	}
	return created.Path, nil
}

func runSetup(baseURL, serverLog string) (string, error) {
	// Wizard fields that live in config.yaml (port, tls_mode, tls_domain, upload_max_size_mb, voice_quality,
	// voice_auto_download) are omitted: setting one restarts the server and rewrites the file whose hash the
	// rehearsal compares.
	body, err := json.Marshal(map[string]any{
		"username":    fixtureUser,
		"password":    fixturePassword,
		"setup_token": setupTokenIn(serverLog),
		"wizard": map[string]any{
			"server_name": fixtureServerName,
			"motd":        fixtureMOTD,
		},
	})
	if err != nil {
		return "", err
	}
	var resp struct {
		Token           string `json:"token"`
		RestartRequired bool   `json:"restart_required"`
	}
	if err := request(http.MethodPost, baseURL+"/admin/api/setup", "", "application/json",
		bytes.NewReader(body), http.StatusCreated, &resp); err != nil {
		return "", fmt.Errorf("creating the owner account: %w", err)
	}
	if resp.RestartRequired {
		return "", errors.New("setup reported restart_required: the fixture must never trigger one, " +
			"because the restart rewrites config.yaml — the file the rehearsal compares — mid-fixture")
	}
	if resp.Token == "" {
		return "", errors.New("setup returned 201 with no session token")
	}
	return resp.Token, nil
}

// multipartUpload builds the fixture attachment body and content type. The drill phases need the same bytes
// as a request whose non-2xx status is the assertion (phase D expects 507), which request() would report as a
// failure; sharing it stops the uploads drifting apart.
func multipartUpload() ([]byte, string, error) {
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, err := mw.CreateFormFile("file", fixtureFilename)
	if err != nil {
		return nil, "", err
	}
	if _, err := part.Write(fixturePayload()); err != nil {
		return nil, "", err
	}
	if err := mw.Close(); err != nil {
		return nil, "", err
	}
	return body.Bytes(), mw.FormDataContentType(), nil
}

func uploadAttachment(baseURL, token string) (string, error) {
	body, contentType, err := multipartUpload()
	if err != nil {
		return "", err
	}
	var resp struct {
		ID string `json:"id"`
	}
	if err := request(http.MethodPost, baseURL+"/api/v1/uploads", token, contentType,
		bytes.NewReader(body), http.StatusCreated, &resp); err != nil {
		return "", fmt.Errorf("uploading the fixture attachment: %w", err)
	}
	if resp.ID == "" {
		return "", errors.New("upload returned 201 with no attachment id")
	}
	return resp.ID, nil
}

// fixturePayload is a fixed pattern, not random bytes, so pre- and post-upgrade
// digests differ only if the upgrade lost or mangled the file.
func fixturePayload() []byte {
	b := make([]byte, fixturePayloadSize)
	for i := range b {
		b[i] = byte(i * 7 % 251)
	}
	return b
}

// request issues one call and decodes JSON into out (nil to discard); a non-2xx is reported with the server's
// error body instead of surfacing later as a decode failure.
func request(method, url, token, contentType string, body io.Reader, wantStatus int, out any) error {
	req, err := http.NewRequest(method, url, body) //nolint:noctx // the client's own Timeout bounds every call
	if err != nil {
		return err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := fixtureClient.Do(req)
	if err != nil {
		return fmt.Errorf("%s %s: %w", method, url, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != wantStatus {
		// Cap the echoed body so an HTML error page does not bury the CI
		// annotation.
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("%s %s: got %s, want %d: %s", method, url, resp.Status, wantStatus, bytes.TrimSpace(detail))
	}
	if out == nil {
		return nil
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return fmt.Errorf("%s %s: decoding the response: %w", method, url, err)
	}
	return nil
}

// download is the attachment fetched back through the API: a file that
// survived on disk but can no longer be served is still a broken install.
type download struct {
	id     string
	digest string
	length int
}

// state is one capture of everything the upgrade promises to preserve (data, attachments, configuration,
// credentials, backups, the download proving the old session works). Digests, so a failure prints a name and
// two hashes.
type state struct {
	config string // SHA-256 of config.yaml
	// keys maps a credentialFiles entry to its SHA-256. A missing file has no entry: "was there and is gone" and
	// "never there" mean opposite things about an upgrade (see compare).
	keys map[string]string
	// uploads maps a path relative to data/uploads to its SHA-256, so a lost file is named, not counted.
	uploads  map[string]string
	backups  []string // names only: size and date do not survive a copy unchanged
	download download
	version  string // as reported by the running server
	// messages maps a message id in the fixture's channel to "author: content".
	messages map[string]string
	// settings holds the fixtureSettings rows the server reports.
	settings map[string]string
}

// captureState reads the install at dir and interrogates the server serving it with the fixture's
// pre-upgrade owner session. The attachment id and channel come from the fixture on the old version, so the
// question is whether what was made before is still there, not whether something is.
func captureState(dir, baseURL string, f fixture) (state, error) {
	token := f.token
	s := state{keys: map[string]string{}, uploads: map[string]string{}}

	var err error
	if s.config, err = hashFile(filepath.Join(dir, "config.yaml")); err != nil {
		return state{}, fmt.Errorf("hashing config.yaml: %w", err)
	}
	for _, name := range credentialFiles {
		digest, hashErr := hashFile(filepath.Join(dir, filepath.FromSlash(name)))
		switch {
		case errors.Is(hashErr, fs.ErrNotExist):
			continue // recorded as absent by having no entry
		case hashErr != nil:
			return state{}, fmt.Errorf("hashing %s: %w", name, hashErr)
		}
		s.keys[name] = digest
	}
	if s.uploads, err = hashUploads(filepath.Join(dir, "data", "uploads")); err != nil {
		return state{}, err
	}
	if s.backups, err = listBackups(baseURL, token); err != nil {
		return state{}, err
	}
	if s.download, err = fetchAttachment(baseURL, token, f.attachmentID); err != nil {
		return state{}, err
	}
	if s.messages, err = captureMessages(baseURL, token, f.channelID); err != nil {
		return state{}, err
	}
	if s.settings, err = captureSettings(baseURL, token); err != nil {
		return state{}, err
	}
	if s.version, err = reportedVersion(baseURL, token); err != nil {
		return state{}, err
	}
	return s, nil
}

// anchor checks the first capture against what installFixture created: compare() is only a delta, so two
// equally wrong captures (empty backup list, uploads read from the wrong directory, a broken download) would
// make "nothing was lost" true over nothing.
func (f fixture) anchor(s state) error {
	problems := make([]error, 0, 6)
	// The credential branch of compare() can go vacuous: it iterates before.keys, so an empty map compares
	// nothing. Reachable: OWNCORD_TOTP_KEY on a runner makes loadOrGenerateKeyFile (Server/auth/totp_encrypt.go)
	// take the env branch and never write data/totp.key, and start() hands the server the harness's environment.
	if len(s.keys) == 0 {
		problems = append(problems, fmt.Errorf(
			"the pre-upgrade capture found none of %v: the credential assertion would hold over nothing",
			credentialFiles))
	}
	if !slices.Contains(s.backups, f.backupName) {
		problems = append(problems, fmt.Errorf(
			"the pre-upgrade capture does not list backup %s, only %v", f.backupName, s.backups))
	}
	switch digest, ok := s.uploads[f.attachmentID]; {
	case !ok:
		// Server/storage saves under the attachment id verbatim, so a miss means captureState was pointed somewhere
		// that is not the install.
		problems = append(problems, fmt.Errorf(
			"the pre-upgrade capture has no data/uploads/%s (it found %d file(s)): is it reading the install directory?",
			f.attachmentID, len(s.uploads)))
	case digest != fixturePayloadDigest:
		problems = append(problems, fmt.Errorf(
			"data/uploads/%s is %s on disk, want the uploaded %s", f.attachmentID, digest, fixturePayloadDigest))
	}
	if s.download.digest != fixturePayloadDigest || s.download.length != fixturePayloadSize {
		problems = append(problems, fmt.Errorf(
			"the pre-upgrade download of %s is %s (%d bytes), want %s (%d bytes)",
			f.attachmentID, s.download.digest, s.download.length, fixturePayloadDigest, fixturePayloadSize))
	}
	// compare() iterates before.messages and before.settings, so a capture that read the wrong channel or
	// an empty settings answer would make both branches hold over nothing.
	if len(f.messages) == 0 {
		problems = append(problems, errors.New("the fixture posted no messages: the message assertion would hold over nothing"))
	}
	for _, id := range slices.Sorted(maps.Keys(f.messages)) {
		if got, ok := s.messages[id]; !ok || got != f.messages[id] {
			problems = append(problems, fmt.Errorf(
				"the pre-upgrade capture has message %s as %q, want the posted %q", id, got, f.messages[id]))
		}
	}
	for _, key := range slices.Sorted(maps.Keys(fixtureSettings)) {
		if got, ok := s.settings[key]; !ok || got != fixtureSettings[key] {
			problems = append(problems, fmt.Errorf(
				"the pre-upgrade capture has setting %s as %q, want the wizard's %q", key, got, fixtureSettings[key]))
		}
	}
	return errors.Join(problems...)
}

// hashUploads digests every file under root keyed by relative path; a missing directory yields an empty map
// so compare names each missing upload instead of failing opaquely.
func hashUploads(root string) (map[string]string, error) {
	out := map[string]string{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return nil
		case err != nil:
			return err
		case d.IsDir():
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		digest, err := hashFile(path)
		if err != nil {
			return err
		}
		out[filepath.ToSlash(rel)] = digest
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("hashing data/uploads: %w", err)
	}
	return out, nil
}

func listBackups(baseURL, token string) ([]string, error) {
	var entries []struct {
		Name string `json:"name"`
	}
	if err := request(http.MethodGet, baseURL+"/admin/api/backups", token, "", nil, http.StatusOK, &entries); err != nil {
		return nil, fmt.Errorf("listing backups: %w", err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name)
	}
	slices.Sort(names)
	return names, nil
}

// fetchAttachment re-downloads the attachment with the caller's token; hashed, not kept, since a digest plus
// a length names every way it could come back wrong.
func fetchAttachment(baseURL, token, id string) (download, error) {
	req, err := http.NewRequest(http.MethodGet, baseURL+"/api/v1/files/"+id, nil) //nolint:noctx // bounded by the client Timeout
	if err != nil {
		return download{}, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := fixtureClient.Do(req)
	if err != nil {
		return download{}, fmt.Errorf("downloading attachment %s: %w", id, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return download{}, fmt.Errorf("downloading attachment %s: got %s, want 200: %s", id, resp.Status, bytes.TrimSpace(detail))
	}
	// Bounded one byte over the payload so an over-long body still reads as a
	// length mismatch without buffering whatever a wrong endpoint streams.
	data, err := io.ReadAll(io.LimitReader(resp.Body, fixturePayloadSize+1))
	if err != nil {
		return download{}, fmt.Errorf("downloading attachment %s: %w", id, err)
	}
	return download{id: id, digest: fmt.Sprintf("%x", sha256.Sum256(data)), length: len(data)}, nil
}

// reportedVersion asks the only endpoint that reports the running version on
// both alpha.4 and HEAD, so "the upgrade happened" is an assertion.
func reportedVersion(baseURL, token string) (string, error) {
	var diag struct {
		Server struct {
			Version string `json:"version"`
		} `json:"server"`
	}
	if err := request(http.MethodGet, baseURL+"/api/v1/diagnostics/connectivity", token, "", nil, http.StatusOK, &diag); err != nil {
		return "", fmt.Errorf("reading the reported version: %w", err)
	}
	if diag.Server.Version == "" {
		return "", errors.New("the connectivity diagnostics reported an empty server version")
	}
	return diag.Server.Version, nil
}

func getClient(path string) (status int, contentType, body string, err error) {
	req, err := http.NewRequest(http.MethodGet, defaultBaseURL+path, nil) //nolint:noctx // bounded by the client Timeout
	if err != nil {
		return 0, "", "", err
	}
	resp, err := fixtureClient.Do(req)
	if err != nil {
		return 0, "", "", fmt.Errorf("GET %s: %w", path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxClientBody))
	if err != nil {
		return 0, "", "", fmt.Errorf("reading GET %s: %w", path, err)
	}
	return resp.StatusCode, resp.Header.Get("Content-Type"), string(data), nil
}
