package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
	"github.com/J3vb/OwnCord/Server/telemetry"
)

// Forum posts: a thread under a forum with no starter message; its opening message is the
// thread's first message. CreateForumPost writes thread, message, tags and send receipt in
// one delivery transaction, so neither exists without the other.

// ForumPostParams is one forum_post_create.
type ForumPostParams struct {
	// ClientMessageID is required: a post is a send, and a lost acknowledgement must never leave a second post.
	ClientMessageID string
	ChannelID       int64 // the forum
	UserID          int64
	Username        string
	Name            string // the title
	Content         string // raw opening message
	AttachmentIDs   []string
	TagIDs          []int64
}

// ForumPostResult is a committed (or replayed) post create.
type ForumPostResult struct {
	// Duplicate marks a retry answered from the receipt: nothing is announced.
	Duplicate bool
	MessageID int64
	// Thread is the post. Send is nil for a duplicate.
	Thread *db.ThreadInfo
	// Send is the result the chat_message and mention bookkeeping read; its Channel is the post's thread row.
	Send *SendMessageResult
}

func (p ForumPostParams) fingerprint() (string, error) {
	tags := slices.Clone(p.TagIDs)
	slices.Sort(tags)
	b, err := json.Marshal(struct {
		Domain string
		Name   string
		Tags   []int64
	}{"forum_post", p.Name, tags})
	if err != nil {
		return "", fmt.Errorf("%w: fingerprint forum post: %w", ErrInternal, err)
	}
	return string(b), nil
}

// cleanPostTags validates a post's tag set: ids positive and distinct, at most
// db.MaxPostTags, at least one when the forum requires a tag. Whether an id belongs to the
// forum is the writer transaction's check (db.ErrForumTagUnknown). A nil forum checks shape only.
func cleanPostTags(forum *db.Channel, ids []int64) ([]int64, error) {
	if len(ids) > db.MaxPostTags {
		return nil, fmt.Errorf("%w: a post takes at most %d tags", ErrBadRequest, db.MaxPostTags)
	}
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		if id <= 0 || seen[id] {
			return nil, fmt.Errorf("%w: tag_ids must be distinct positive ids", ErrBadRequest)
		}
		seen[id] = true
	}
	if forum != nil && forum.Forum != nil && forum.Forum.RequireTag && len(forum.Forum.Tags) > 0 && len(ids) == 0 {
		return nil, fmt.Errorf("%w: this forum requires a tag on every post", ErrBadRequest)
	}
	if ids == nil {
		ids = []int64{}
	}
	return ids, nil
}

func forumPostError(err error) error {
	switch {
	case errors.Is(err, db.ErrForumGone):
		return fmt.Errorf("%w: channel not found", ErrNotFound)
	case errors.Is(err, db.ErrForumTagUnknown):
		return fmt.Errorf("%w: unknown tag", ErrBadRequest)
	default:
		return messageDeliveryError(err)
	}
}

// CreateForumPost creates a post and its opening message as the caller. The send gates
// apply unchanged (READ and SEND, not timed out, not archived, ATTACH_FILES, slow mode) on
// top of the thread_create budget: one bucket stops alternating between the two.
// Order: chat rate gate and receipt lookup (a retry is answered first), create budget,
// forum and send gates, validation, slow mode, then one transaction. Callers emit events
// from the result.
func (s *MessageService) CreateForumPost(ctx context.Context, p ForumPostParams) (*ForumPostResult, error) {
	ctx, done := traceCall(ctx, "service/message", "MessageService.CreateForumPost",
		telemetry.Int64("user_id", p.UserID),
		telemetry.Int64("channel_id", p.ChannelID),
	)
	defer done()

	if s.threads == nil {
		return nil, fmt.Errorf("%w: forums are not available", ErrInternal)
	}
	if p.ClientMessageID == "" {
		return nil, fmt.Errorf("%w: client_message_id is required", ErrBadRequest)
	}
	fp, err := p.fingerprint()
	if err != nil {
		return nil, err
	}
	sp := SendMessageParams{
		ClientMessageID: p.ClientMessageID, ChannelID: p.ChannelID, UserID: p.UserID, Username: p.Username,
		Content: p.Content, AttachmentIDs: p.AttachmentIDs, ForumPost: fp,
	}
	delivery, retry, err := s.answerSendRetry(ctx, sp)
	if err != nil {
		return nil, err
	}
	if retry != nil {
		return s.forumPostReplay(ctx, p.UserID, retry.MessageID)
	}
	// Shape checks cost no token: a malformed request never spends the budget, as in
	// ThreadService.Create. Forum-dependent checks follow the gates.
	if _, err := cleanThreadName(p.Name); err != nil {
		return nil, err
	}
	if _, err := cleanPostTags(nil, p.TagIDs); err != nil {
		return nil, err
	}
	if s.limiter != nil && !s.limiter.Allow(auth.Key("thread_create", p.UserID), threadCreateLimit, threadCreateWindow) {
		return nil, ErrRateLimited
	}
	forum, in, content, err := s.forumPostGates(ctx, p)
	if err != nil {
		return nil, err
	}
	refundSlow, err := s.checkMessageSlowMode(ctx, sp, forum)
	if err != nil {
		return nil, err
	}
	mentions := s.resolveMentions(ctx, content, p.UserID, p.ChannelID, false).withReplyPing(0)
	mentions = s.loadRoleHolders(ctx, mentions, p.ChannelID)
	refundMentions, err := s.mentionBudget.charge(ctx, p.UserID, mentions)
	if err != nil {
		refundSlow()
		return nil, err
	}
	refundSlow = bothRefunds(refundSlow, refundMentions)
	delivery.Content, delivery.ForumPost = content, in
	delivery.MentionedUserIDs, delivery.MentionsEveryone = mentions.UserIDs, mentions.Everyone
	delivery.MentionedRoleIDs = mentions.RoleIDs
	saved, err := s.st.CreateMessageDelivery(ctx, *delivery)
	if err != nil {
		refundSlow()
		return nil, forumPostError(err)
	}
	if saved.Duplicate {
		refundSlow()
		return s.forumPostReplay(ctx, p.UserID, saved.Message.ID)
	}
	return s.forumPostResult(ctx, sp, saved, content, mentions), nil
}

// forumPostGates is every refusal that writes nothing: the channel is a forum the caller
// may send in, title and tags are valid, text is sanitised, uploads need ATTACH_FILES.
// Returns the forum, the post to write and the sanitised text.
func (s *MessageService) forumPostGates(ctx context.Context, p ForumPostParams) (*db.Channel, *db.ForumPostInput, string, error) {
	forum, err := s.st.GetChannel(ctx, p.ChannelID)
	if err != nil {
		return nil, nil, "", fmt.Errorf("%w: load forum: %w", ErrInternal, err)
	}
	if forum == nil || forum.Type == "dm" {
		return nil, nil, "", fmt.Errorf("%w: channel not found", ErrNotFound)
	}
	if err := s.checkSendVerdict(ctx, p.UserID, forum); err != nil {
		return nil, nil, "", err
	}
	if forum.Type != db.ForumTypeName {
		return nil, nil, "", fmt.Errorf("%w: posts are created in forum channels", ErrBadRequest)
	}
	name, err := cleanThreadName(p.Name)
	if err != nil {
		return nil, nil, "", err
	}
	tags, err := cleanPostTags(forum, p.TagIDs)
	if err != nil {
		return nil, nil, "", err
	}
	content, err := sanitizeContent(p.Content, len(p.AttachmentIDs) > 0)
	if err != nil {
		return nil, nil, "", err
	}
	if len(p.AttachmentIDs) > 0 && !s.perms.HasChannelPerm(ctx, p.UserID, p.ChannelID, permissions.AttachFiles) {
		return nil, nil, "", fmt.Errorf("%w: missing ATTACH_FILES permission", ErrForbidden)
	}
	minutes := DefaultForumAutoArchiveMinutes
	if forum.Forum != nil && forum.Forum.DefaultAutoArchiveMinutes != 0 {
		minutes = forum.Forum.DefaultAutoArchiveMinutes
	}
	return forum, &db.ForumPostInput{Name: name, AutoArchiveMinutes: minutes, TagIDs: tags}, content, nil
}

// DefaultForumAutoArchiveMinutes is the idle period of a post in a forum whose settings name none (the column
// default).
const DefaultForumAutoArchiveMinutes = 4320

// forumPostReplay answers a retry of a committed post: the receipt names the opening
// message, whose channel is the post. The thread is read as it is now, but only for a
// caller who can still see the forum; one who lost it gets the bare acknowledgement.
func (s *MessageService) forumPostReplay(ctx context.Context, userID, messageID int64) (*ForumPostResult, error) {
	msg, err := s.st.GetMessage(ctx, messageID)
	if err != nil {
		return nil, fmt.Errorf("%w: read forum post: %w", ErrInternal, err)
	}
	if msg == nil || msg.Deleted {
		return nil, ErrDeletedMessage
	}
	t, err := s.threads.GetThread(ctx, msg.ChannelID)
	if err != nil {
		return nil, fmt.Errorf("%w: read forum post: %w", ErrInternal, err)
	}
	if t == nil {
		return nil, ErrDeletedMessage
	}
	if !s.canViewForum(ctx, userID, t.ParentID) {
		return &ForumPostResult{Duplicate: true, MessageID: messageID}, nil
	}
	return &ForumPostResult{Duplicate: true, MessageID: messageID, Thread: t}, nil
}

func (s *MessageService) canViewForum(ctx context.Context, userID, forumID int64) bool {
	return canReadMessageChannel(ctx, s.st, s.perms, userID, forumID)
}

func (s *MessageService) forumPostResult(ctx context.Context, sp SendMessageParams, saved *db.MessageDelivery, content string, mentions mentionSet) *ForumPostResult {
	bgCtx := context.WithoutCancel(ctx)
	msg, thread := saved.Message, saved.Thread
	var attachments []db.AttachmentInfo
	if len(sp.AttachmentIDs) > 0 {
		m, err := s.st.GetAttachmentsByMessageIDs(bgCtx, []int64{msg.ID})
		if err != nil {
			slog.Error("forum post attachments lookup", "err", err, "msg_id", msg.ID)
		}
		attachments = m[msg.ID]
	}
	postCh, err := s.st.GetChannel(bgCtx, thread.ID)
	if err != nil || postCh == nil {
		slog.Error("forum post channel lookup", "err", err, "thread_id", thread.ID)
		postCh = &db.Channel{ID: thread.ID, Type: "thread", Thread: db.ChannelThread{ParentID: thread.ParentID}}
	}
	send := &SendMessageResult{
		MessageID: msg.ID, Timestamp: msg.Timestamp, Content: content, Channel: postCh,
		Attachments: attachments, SkippedAttachmentIDs: skippedAttachmentIDs(sp.AttachmentIDs, saved.LinkedAttachmentIDs),
		LinkJob: newLinkJob(msg.ID, thread.ID, sp.UserID, content, msg.Timestamp, false),
	}
	mentions.fill(send)
	threadID, authorID := thread.ID, sp.UserID
	if mentions.pings() {
		s.dispatchMentionBadges(bgCtx, mentionJob{
			enqueueAt: time.Now(), channelID: threadID, msgID: msg.ID,
			apply: func(ctx context.Context) []db.MentionBatchEntry {
				return s.mentionEntries(ctx, threadID, msg.ID, authorID, mentions, false, nil)
			},
		})
	}
	if s.pushNotifier != nil {
		candidates := mentions.reachIDs()
		s.runBackground(bgCtx, "push dispatch", func(ctx context.Context) {
			ctx, cancel := context.WithTimeout(ctx, backgroundJobTimeout)
			defer cancel()
			s.pushNotifier.Notify(ctx, threadID, authorID, candidates)
		})
	}
	slog.Debug("forum post created", "user", sp.Username, "forum_id", sp.ChannelID, "thread_id", threadID, "msg_id", msg.ID)
	return &ForumPostResult{MessageID: msg.ID, Thread: thread, Send: send}
}

// isPostOpening reports whether msgID is the opening message of forum post ch: an edit of
// it changes the forum list's preview, so viewers hear a thread_changed. A read failure
// answers false; the edit is committed and the list catches up on the next change.
func (s *MessageService) isPostOpening(ctx context.Context, ch *db.Channel, msgID int64) bool {
	if s.threads == nil || !ch.IsThread() {
		return false
	}
	// Only a forum's posts have an opening message: a parent-type read is cheaper than the
	// thread read with its post block, and most edits are not in a thread.
	parent, err := s.st.GetChannel(ctx, ch.Thread.ParentID)
	if err != nil || parent == nil || parent.Type != db.ForumTypeName {
		return false
	}
	t, err := s.threads.GetThread(ctx, ch.ID)
	return err == nil && t != nil && t.Post != nil && t.Post.FirstMessage != nil && t.Post.FirstMessage.ID == msgID
}
