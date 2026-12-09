package db

import (
	"context"
	"fmt"
)

// ImportedAuthor is who wrote an imported message; the hidden import account owns
// every such message, so a client shows this instead. Color is a Discord role colour
// as exported, not validated here.
type ImportedAuthor struct {
	Name  string  `json:"name"`
	Color *string `json:"color,omitempty"`
}

// ImportedBy marks a message as imported; embedded in message payloads, nil (omitted)
// for ordinary messages.
type ImportedBy struct {
	ImportedAuthor *ImportedAuthor `json:"imported_author,omitempty"`
}

// importedAuthors returns the author of each id that is an imported message,
// in one batched read. Ids that are not are absent.
func (d *DB) importedAuthors(ctx context.Context, ids []int64) (map[int64]*ImportedAuthor, error) {
	out := make(map[int64]*ImportedAuthor)
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := d.q.GetImportAuthorsByMessageIDs(ctx, padIDs(ids))
	if err != nil {
		return nil, fmt.Errorf("imported authors: %w", err)
	}
	for i := range rows {
		out[rows[i].MessageID] = &ImportedAuthor{Name: rows[i].Name, Color: rows[i].Color}
	}
	return out, nil
}

func (d *DB) attachImportedAuthors(ctx context.Context, msgs []MessageAPIResponse) error {
	return overlayMessages(ctx, msgs, d.importedAuthors, func(m *MessageAPIResponse, a *ImportedAuthor) { m.ImportedAuthor = a })
}

func (d *DB) attachSearchImportedAuthors(ctx context.Context, results []MessageSearchResult) ([]MessageSearchResult, error) {
	return overlaySearch(ctx, results, d.importedAuthors, func(m *MessageSearchResult, a *ImportedAuthor) { m.ImportedAuthor = a })
}

func (d *DB) attachReferencedImportedAuthors(ctx context.Context, refs map[int64]*ReferencedMessage) error {
	return overlayRefs(ctx, refs, d.importedAuthors, func(m *ReferencedMessage, a *ImportedAuthor) { m.ImportedAuthor = a })
}

// authorLookup reads one kind of author overlay for a batch of message ids; ids without one are absent.
type authorLookup[A any] func(ctx context.Context, ids []int64) (map[int64]*A, error)

// overlayMessages sets each message's overlay author from one batched lookup.
func overlayMessages[A any](ctx context.Context, msgs []MessageAPIResponse, lookup authorLookup[A], set func(*MessageAPIResponse, *A)) error {
	ids := make([]int64, len(msgs))
	for i := range msgs {
		ids[i] = msgs[i].ID
	}
	authors, err := lookup(ctx, ids)
	if err != nil {
		return err
	}
	for i := range msgs {
		set(&msgs[i], authors[msgs[i].ID])
	}
	return nil
}

// overlaySearch is overlayMessages for search results.
func overlaySearch[A any](ctx context.Context, results []MessageSearchResult, lookup authorLookup[A], set func(*MessageSearchResult, *A)) ([]MessageSearchResult, error) {
	ids := make([]int64, len(results))
	for i := range results {
		ids[i] = results[i].MessageID
	}
	authors, err := lookup(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range results {
		set(&results[i], authors[results[i].MessageID])
	}
	return results, nil
}

// overlayRefs is overlayMessages for referenced (replied-to) messages; a deleted one is not looked up.
func overlayRefs[A any](ctx context.Context, refs map[int64]*ReferencedMessage, lookup authorLookup[A], set func(*ReferencedMessage, *A)) error {
	ids := make([]int64, 0, len(refs))
	for id, r := range refs {
		if !r.Deleted {
			ids = append(ids, id)
		}
	}
	authors, err := lookup(ctx, ids)
	if err != nil {
		return err
	}
	for id, a := range authors {
		set(refs[id], a)
	}
	return nil
}
