package discordimport

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"regexp"
	"strings"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/storage"
	"github.com/J3vb/OwnCord/Server/syncutil"
)

// ErrImportRunning is returned by Start while another import is running; one import runs at a time,
// server-wide.
var ErrImportRunning = db.ErrImportRunning

// ErrNothingToImport means the export held no message the import takes.
var ErrNothingToImport = errors.New("the export holds no messages to import")

// DefaultChunkSize is how many messages go into one writer transaction.
const DefaultChunkSize = 500

const (
	maxChannelNameRunes = 100
	maxTopicRunes       = 1024
	maxAuthorNameRunes  = 64
	maxFilenameBytes    = 255
	maxErrorRunes       = 300
	finishTimeout       = 30 * time.Second
)

// Store is the database surface the import needs.
type Store interface {
	EnsureImportAccount(ctx context.Context) (int64, error)
	StartImport(ctx context.Context, p db.StartImportParams) (channelID, jobID int64, err error)
	ImportChunk(ctx context.Context, p db.ImportChunkParams) (map[string]int64, error)
	PublishImport(ctx context.Context, jobID, channelID, lastMessageID int64, pr db.ImportProgress) error
	AbandonImport(ctx context.Context, jobID, channelID int64, status, reason string, pr db.ImportProgress) error
	CreateAttachment(ctx context.Context, id string, uploaderID int64, filename, storedAs, mimeType string, size int64, width, height *int) error
	GetChannel(ctx context.Context, id int64) (*db.Channel, error)
	GetImportJob(ctx context.Context, id int64) (*db.ImportJob, error)
	GetLatestImportJob(ctx context.Context) (*db.ImportJob, error)
	GetChannelCategory(ctx context.Context, id int64) (*db.ChannelCategory, error)
}

// Files is the storage the media is copied into; api.ReservedStore implements it.
type Files interface {
	SaveReserved(ctx context.Context, res *service.StorageReservation, name string, r io.Reader, allowed ...string) (int64, error)
	Delete(name string) error
}

// Uploads supplies the rules a normal upload follows (file-type policy, per-file cap, free-space floor) but
// not the per-user quota.
type Uploads interface {
	FileTypePolicy(ctx context.Context) (storage.FileTypePolicy, error)
	ReserveHeadroom(ctx context.Context, n int64) (*service.StorageReservation, error)
	MaxUploadBytes() int64
}

// Announcer is told once when the finished channel becomes visible; no other event is sent for an import.
type Announcer interface {
	ChannelCreated(ctx context.Context, ch *db.Channel)
}

// Config wires a Runner.
type Config struct {
	Store     Store
	Files     Files
	Uploads   Uploads
	Announcer Announcer
	// Group runs the import in the background so the lifecycle owner can join it before the database closes; nil
	// runs it unowned, as in tests.
	Group     *syncutil.Group
	ChunkSize int
	// ChunkBytes and ChunkAge flush a chunk early once its copied files pass that size or wait that long, so the
	// orphan sweep (which takes unlinked rows after an hour) cannot reclaim them. Zero takes the defaults.
	ChunkBytes int64
	ChunkAge   time.Duration
	Now        func() time.Time
}

const (
	DefaultChunkBytes = 64 << 20
	DefaultChunkAge   = 10 * time.Minute
)

const abandonAttempts = 4

// Runner runs imports, one at a time server-wide.
type Runner struct {
	cfg Config

	jobsMu syncutil.Mutex
	jobs   map[int64]*Job

	afterChunk func(ctx context.Context, chunk int)
	retryDelay time.Duration
}

// NewRunner returns a Runner.
func NewRunner(cfg Config) *Runner {
	if cfg.ChunkSize <= 0 {
		cfg.ChunkSize = DefaultChunkSize
	}
	if cfg.ChunkBytes == 0 {
		cfg.ChunkBytes = DefaultChunkBytes
	}
	if cfg.ChunkAge == 0 {
		cfg.ChunkAge = DefaultChunkAge
	}
	return &Runner{cfg: cfg, retryDelay: 500 * time.Millisecond, jobs: map[int64]*Job{}}
}

// Request is one import.
type Request struct {
	Export     Export
	CategoryID int64
	CreatedBy  int64
	SourceName string
}

// Result is how a job ended.
type Result struct {
	Status             string
	Imported           int64
	Skipped            int64
	SkippedAttachments int64
	Err                error
}

// Job is a started import.
type Job struct {
	ID        int64
	ChannelID int64

	cancel context.CancelFunc
	done   chan struct{}
	result Result
}

// Cancel asks the import to stop: it deletes the channel and ends the job as cancelled; messages already
// inserted go with the channel.
func (j *Job) Cancel() { j.cancel() }

// Done is closed when the job has ended.
func (j *Job) Done() <-chan struct{} { return j.done }

// Wait blocks until the job has ended and returns how.
func (j *Job) Wait() Result {
	<-j.done
	return j.result
}

// ErrShuttingDown is returned by Start once the server is draining.
var ErrShuttingDown = errors.New("the server is shutting down")

// Start creates the hidden channel and its job and runs the import in the background; the job outlives ctx
// and ends on completion, Cancel or Group stop. Returns ErrImportRunning while another import runs.
func (r *Runner) Start(ctx context.Context, req Request) (*Job, error) {
	header, err := readHeader(ctx, req.Export)
	if err != nil {
		return nil, err
	}
	account, err := r.cfg.Store.EnsureImportAccount(ctx)
	if err != nil {
		return nil, fmt.Errorf("import account: %w", err)
	}
	live.startMu.Lock()
	channelID, jobID, err := r.cfg.Store.StartImport(ctx, db.StartImportParams{
		AdoptStale:       true,
		LiveJobIDs:       liveJobIDs(),
		Name:             cleanText(header.Channel.Name, maxChannelNameRunes, "imported-channel"),
		Topic:            cleanText(header.Channel.Topic, maxTopicRunes, ""),
		CategoryID:       req.CategoryID,
		CreatedBy:        req.CreatedBy,
		SourceName:       cleanText(req.SourceName, maxChannelNameRunes, ""),
		DiscordChannelID: header.Channel.ID,
	})
	if err == nil {
		setLive(jobID, true)
	}
	live.startMu.Unlock()
	if err != nil {
		return nil, err
	}

	// stopCtx ends when Cancel is called; the group's own context ends the job at shutdown.
	stopCtx, stop := context.WithCancel(context.WithoutCancel(ctx))
	job := &Job{ID: jobID, ChannelID: channelID, cancel: stop, done: make(chan struct{})}
	r.track(job, true)
	admitted := r.cfg.Group.Go(ctx, func(groupCtx context.Context) {
		defer close(job.done)
		defer r.track(job, false)
		defer setLive(jobID, false)
		defer stop()
		runCtx, cancel := context.WithCancel(groupCtx)
		defer cancel()
		defer context.AfterFunc(stopCtx, cancel)()
		job.result = r.run(runCtx, stopCtx, req.Export, account, channelID, jobID, header.Channel.ID)
	})
	if !admitted {
		stop()
		r.track(job, false)
		setLive(jobID, false)
		halted := make(chan struct{})
		close(halted)
		r.abandon(context.WithoutCancel(ctx), halted, jobID, channelID, db.ImportFailed, ErrShuttingDown.Error(), db.ImportProgress{})
		return nil, ErrShuttingDown
	}
	return job, nil
}

var errHeaderDone = errors.New("header read")

func readHeader(ctx context.Context, ex Export) (Header, error) {
	rc, err := ex.OpenJSON()
	if err != nil {
		return Header{}, fmt.Errorf("opening the export: %w", err)
	}
	defer rc.Close()
	var h Header
	_, err = Decode(ctx, rc, Visitor{Header: func(got Header) error { h = got; return errHeaderDone }})
	if err != nil && !errors.Is(err, errHeaderDone) {
		return Header{}, err
	}
	return h, nil
}

// cleanText sanitizes like any other free text, trims it and cuts it to max runes; an empty result becomes
// fallback, as does text the sanitizer refuses.
func cleanText(s string, maxRunes int, fallback string) string {
	// Cut the raw bytes first, as service.SanitizeImportedContent does, so sanitizing stays bounded.
	if len(s) > maxRunes*4 {
		s = strings.ToValidUTF8(s[:maxRunes*4], "")
	}
	clean, err := service.SanitizeText(s)
	if err != nil {
		return fallback
	}
	s = strings.TrimSpace(clean)
	if r := []rune(s); len(r) > maxRunes {
		s = strings.TrimSpace(string(r[:maxRunes]))
	}
	if s == "" {
		return fallback
	}
	return s
}

type runState struct {
	// stop ends when Cancel is called. Cancel reaches ctx through a callback, so the steps that must not slip
	// past it (a chunk, the publish) also read this directly.
	stop                      context.Context
	account, channelID, jobID int64
	// discordChannel is the export's channel id: a reply only links when it points into this channel.
	discordChannel string
	ids            *knownIDs
	chunk          []db.ImportMessage
	chunks         int
	lastID         int64
	prog           db.ImportProgress
	// chunkBytes is the size of the files copied for the open chunk, chunkSince when the first landed.
	chunkBytes int64
	chunkSince time.Time
	policy     storage.FileTypePolicy
	maxFile    int64
}

func (r *Runner) run(ctx, stop context.Context, ex Export, account, channelID, jobID int64, discordChannel string) Result {
	st := &runState{stop: stop, account: account, channelID: channelID, jobID: jobID, discordChannel: discordChannel, ids: newKnownIDs()}
	err := r.execute(ctx, ex, st)
	if err == nil {
		return Result{Status: db.ImportDone, Imported: st.prog.Imported, Skipped: st.prog.Skipped, SkippedAttachments: st.prog.SkippedAttachments}
	}
	status, reason := db.ImportFailed, cleanText(err.Error(), maxErrorRunes, "import failed")
	switch {
	case st.stop.Err() != nil:
		status, reason = db.ImportCancelled, "cancelled"
	case errors.Is(err, context.Canceled):
		reason = ErrServerStopped.Error()
	}
	// The channel is removed even when ctx is what ended the job. A server shutdown (ctx done, no administrator
	// stop) cuts the clean-up retries short.
	var halt <-chan struct{}
	if st.stop.Err() == nil {
		halt = ctx.Done()
	}
	r.abandon(context.WithoutCancel(ctx), halt, jobID, channelID, status, reason, st.prog)
	if status == db.ImportFailed {
		slog.Warn("discord import failed", "job_id", jobID, "error", err)
	}
	return Result{Status: status, Imported: st.prog.Imported, Skipped: st.prog.Skipped, SkippedAttachments: st.prog.SkippedAttachments, Err: err}
}

func (r *Runner) execute(ctx context.Context, ex Export, st *runState) error {
	var err error
	if st.policy, err = r.cfg.Uploads.FileTypePolicy(ctx); err != nil {
		return fmt.Errorf("reading the file-type policy: %w", err)
	}
	st.maxFile = r.cfg.Uploads.MaxUploadBytes()

	rc, err := ex.OpenJSON()
	if err != nil {
		return fmt.Errorf("opening the export: %w", err)
	}
	defer rc.Close()

	sum, err := Decode(ctx, rc, Visitor{Message: func(m Message) error { return r.addMessage(ctx, ex, st, &m) }})
	if err != nil {
		return err
	}
	if err := r.flush(ctx, st); err != nil {
		return err
	}
	if st.prog.Imported == 0 {
		return ErrNothingToImport
	}
	st.prog.Total = int64(max(sum.MessageCount, sum.Seen))
	if err := st.interrupted(ctx); err != nil {
		return err
	}
	if err := r.cfg.Store.PublishImport(ctx, st.jobID, st.channelID, st.lastID, st.prog); err != nil {
		return err
	}
	r.announce(ctx, st.channelID)
	return nil
}

// announce sends the one channel-created event; the import is already committed, so a cancelled ctx must not
// swallow it.
func (r *Runner) announce(ctx context.Context, channelID int64) {
	if r.cfg.Announcer == nil {
		return
	}
	tail := context.WithoutCancel(ctx)
	ch, err := r.cfg.Store.GetChannel(tail, channelID)
	if err != nil || ch == nil {
		slog.Error("discord import: reading the finished channel failed", "channel_id", channelID, "error", err)
		return
	}
	r.cfg.Announcer.ChannelCreated(tail, ch)
}

func parseTime(s string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339Nano, s)
	return t.UTC(), err == nil
}

var colorRe = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

func (r *Runner) addMessage(ctx context.Context, ex Export, st *runState, m *Message) error {
	if !m.Importable() {
		st.prog.Skipped++
		return nil
	}
	ts, ok := parseTime(m.Timestamp)
	if !ok {
		st.prog.Skipped++
		return nil
	}
	im := db.ImportMessage{
		Key:           m.ID,
		Content:       service.SanitizeImportedContent(m.Content),
		Timestamp:     ts.UTC(),
		Pinned:        m.IsPinned,
		DiscordUserID: cleanText(m.Author.ID, 32, "0"),
		AuthorName:    cleanText(m.Author.DisplayName(), maxAuthorNameRunes, "Unknown"),
	}
	if colorRe.MatchString(m.Author.Color) {
		im.AuthorColor = m.Author.Color
	}
	if m.TimestampEdited != nil {
		if et, ok := parseTime(*m.TimestampEdited); ok {
			im.EditedAt = et
		}
	}
	if ref := m.Reference; ref != nil && ref.MessageID != "" && (ref.ChannelID == "" || ref.ChannelID == st.discordChannel) {
		im.ReplyKey = ref.MessageID
	}
	for i := range m.Attachments {
		id, err := r.copyAttachment(ctx, ex, st, &m.Attachments[i])
		if err != nil {
			return err
		}
		if id == "" {
			st.prog.SkippedAttachments++
			continue
		}
		im.AttachmentIDs = append(im.AttachmentIDs, id)
	}
	if im.Content == "" && len(im.AttachmentIDs) == 0 {
		st.prog.Skipped++
		return nil
	}
	st.chunk = append(st.chunk, im)
	if len(st.chunk) >= r.cfg.ChunkSize || r.chunkOverdue(st) {
		return r.flush(ctx, st)
	}
	return nil
}

func (st *runState) interrupted(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("import stopped: %w", err)
	}
	if err := st.stop.Err(); err != nil {
		return fmt.Errorf("import stopped: %w", err)
	}
	return nil
}

func (r *Runner) flush(ctx context.Context, st *runState) error {
	if len(st.chunk) == 0 {
		return nil
	}
	if err := st.interrupted(ctx); err != nil {
		return err
	}
	pr := st.prog
	pr.Imported += int64(len(st.chunk))
	ids, err := r.cfg.Store.ImportChunk(ctx, db.ImportChunkParams{
		JobID: st.jobID, ChannelID: st.channelID, AuthorID: st.account,
		Messages: st.chunk, KnownIDs: st.ids.forReplies(st.chunk), Progress: pr,
	})
	if err != nil {
		return err
	}
	for k, v := range ids {
		st.ids.put(k, v)
		st.lastID = max(st.lastID, v)
	}
	st.prog = pr
	st.chunk = st.chunk[:0]
	st.chunkBytes, st.chunkSince = 0, time.Time{}
	st.chunks++
	if r.afterChunk != nil {
		r.afterChunk(ctx, st.chunks)
	}
	return nil
}
