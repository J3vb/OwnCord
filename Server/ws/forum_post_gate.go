package ws

import (
	"context"
	"log/slog"

	"github.com/J3vb/OwnCord/Server/db"
)

// Forum posts: a post is a thread whose parent is a forum, told apart by the
// parent's type. Its unread hints stay forum-wide (channel_activity) and its
// follow updates are sent per post (thread_coalescer).

type channelGetter interface {
	GetChannel(ctx context.Context, id int64) (*db.Channel, error)
}

// isForumPost reports whether ch is a post. An unreadable parent counts as a
// forum, so the post's unread hint stays the forum-wide one.
func isForumPost(ctx context.Context, g channelGetter, ch *db.Channel) bool {
	if ch == nil || !ch.IsThread() {
		return false
	}
	parent, err := g.GetChannel(ctx, ch.Thread.ParentID)
	if err != nil {
		slog.Warn("ws: forum post check could not read the parent, withholding", "thread_id", ch.ID, "err", err)
		return true
	}
	return parent == nil || parent.Type == channelTypeForum
}

// isForumScoped reports whether ch is a forum or one of its posts, decided once
// per channel.
func isForumScoped(ctx context.Context, g channelGetter, ch *db.Channel) bool {
	return ch != nil && (ch.Type == channelTypeForum || isForumPost(ctx, g, ch))
}
