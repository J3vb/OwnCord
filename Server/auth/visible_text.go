package auth

import (
	"errors"
	"fmt"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// maxCombiningRun is the most combining marks accepted in a row. Two covers
// every real script (a base letter plus a vowel sign and a tone mark) while
// stopping "Zalgo" text, whose stacked marks spill over neighbouring rows.
const maxCombiningRun = 2

// reservedUsernames are the names a registration may not take: the mention
// keywords, which would otherwise let an account impersonate an @everyone or
// @here ping target. Compared case-insensitively.
var reservedUsernames = []string{"everyone", "here"}

// ErrVisibleText is matched (errors.Is) by every ValidateVisibleText failure.
var ErrVisibleText = errors.New("invalid text")

// visibleTextError carries a predicate-style message ("must not contain ...")
// that a caller can prefix with its field name, while still matching
// ErrVisibleText.
type visibleTextError string

func (e visibleTextError) Error() string        { return string(e) }
func (e visibleTextError) Is(target error) bool { return target == ErrVisibleText }

// zwj is U+200D ZERO WIDTH JOINER, the one Cf character emoji sequences need.
const zwj = '\u200d'

// isVariationSelector reports U+FE0E / U+FE0F, which trail an emoji base.
func isVariationSelector(r rune) bool { return r == '\ufe0e' || r == '\ufe0f' }

func isSymbol(r rune) bool { return unicode.In(r, unicode.So, unicode.Sk) }

// isVariationBase reports the runes an emoji or text variation selector may
// follow: any symbol or punctuation, which covers every standardized emoji
// variation base that is not a keycap digit (e.g. U+2194 is Sm, U+203C is Po).
func isVariationBase(r rune) bool { return unicode.In(r, unicode.S, unicode.P) }

// isBlankFiller reports the default-ignorable characters that render as
// nothing (or as a blank letter) yet are not Cc/Cf: they would let a name or
// status look empty or impersonate another. U+FE00-FE0F are handled apart
// because emoji need FE0E/FE0F.
func isBlankFiller(r rune) bool {
	switch {
	case r == '\u034f', r == '\u115f', r == '\u1160', r == '\u3164', r == '\uffa0':
		return true
	case r >= '\u180b' && r <= '\u180f':
		return true
	case r >= 0xe0100 && r <= 0xe01ef:
		return true
	}
	return false
}

func isAnyVariationSelector(r rune) bool { return r >= '\ufe00' && r <= '\ufe0f' }

// isKeycapSelector reports whether runes[i] is the U+FE0F of a keycap emoji:
// a digit, '#' or '*', then U+FE0F, then U+20E3 COMBINING ENCLOSING KEYCAP.
func isKeycapSelector(runes []rune, i int) bool {
	if runes[i] != '\ufe0f' || i == 0 || i+1 >= len(runes) || runes[i+1] != '\u20e3' {
		return false
	}
	base := runes[i-1]
	return (base >= '0' && base <= '9') || base == '#' || base == '*'
}

// zwjJoinsSymbols reports whether the ZWJ at runes[i] sits between two
// symbols (So/Sk). Variation selectors after the left-hand symbol are skipped
// so that sequences such as heart + FE0F + ZWJ + fire still count.
func zwjJoinsSymbols(runes []rune, i int) bool {
	j := i - 1
	for j >= 0 && isVariationSelector(runes[j]) {
		j--
	}
	if j < 0 || i+1 >= len(runes) {
		return false
	}
	return isSymbol(runes[j]) && isSymbol(runes[i+1])
}

// ValidateVisibleText checks free text that is shown to other people on one
// line (display name, custom status, group DM name). It rejects:
//   - control characters (Cc), which covers line breaks and tabs;
//   - invisible format characters (Cf: zero-width, bidi overrides), except a
//     ZWJ directly between two symbols so emoji sequences survive;
//   - line and paragraph separators (U+2028, U+2029), which render as breaks;
//   - blank fillers (see isBlankFiller) and variation selectors, except
//     U+FE0E/U+FE0F straight after a symbol or punctuation so emoji keep working,
//     and the U+FE0F of a keycap (digit, '#' or '*', U+FE0F, U+20E3);
//   - more than two combining marks (Mn/Me) in a row.
//
// It does not trim, collapse or length-check: run CollapseSpaces first and the
// rune cap after. The returned error matches ErrVisibleText and reads as a
// predicate, so a caller prefixes its field name.
func ValidateVisibleText(s string) error {
	runes := []rune(s)
	run := 0
	for i, r := range runes {
		switch {
		case unicode.IsControl(r), unicode.In(r, unicode.Zl, unicode.Zp):
			return visibleTextError("must not contain control characters or line breaks")
		case isBlankFiller(r):
			return visibleTextError("must not contain invisible characters")
		case isAnyVariationSelector(r):
			if isVariationSelector(r) && i > 0 && isVariationBase(runes[i-1]) {
				continue
			}
			if isKeycapSelector(runes, i) {
				continue
			}
			return visibleTextError("must not contain invisible characters")
		case unicode.In(r, unicode.Cf):
			if r == zwj && zwjJoinsSymbols(runes, i) {
				run = 0
				continue
			}
			return visibleTextError("must not contain invisible characters")
		}
		if unicode.In(r, unicode.Mn, unicode.Me) {
			run++
			if run > maxCombiningRun {
				return visibleTextError(fmt.Sprintf("must not stack more than %d combining marks", maxCombiningRun))
			}
		} else {
			run = 0
		}
	}
	return nil
}

// CollapseSpaces replaces every run of Unicode space separators (Zs: space,
// no-break space, em space, ...) with one ASCII space and trims the ends.
// Line breaks and tabs are not Zs, so they are left for ValidateVisibleText to
// refuse rather than being silently turned into spaces.
func CollapseSpaces(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	pendingSpace := false
	for _, r := range s {
		if unicode.Is(unicode.Zs, r) {
			pendingSpace = b.Len() > 0
			continue
		}
		if pendingSpace {
			b.WriteByte(' ')
			pendingSpace = false
		}
		b.WriteRune(r)
	}
	return b.String()
}

// VisibleNameKey is the form two names are compared in for "already taken":
// control characters, line breaks, blank fillers and the format characters and
// variation selectors that change nothing on screen are dropped, and spaces are
// collapsed as CollapseSpaces does. A name that differs from another only by
// characters nobody can see, or only by how the same letters are encoded
// (precomposed or with a combining mark, compared in NFC), then compares equal
// (with strings.EqualFold).
// What does change the rendering stays: a ZWJ joining two symbols into one
// emoji, FE0E/FE0F after a variation base or in a keycap (the same positions
// ValidateVisibleText accepts), and a ZWNJ or ZWJ between two letters of a
// script that shapes with them (Persian, Devanagari and the like).
func VisibleNameKey(s string) string {
	runes := []rune(norm.NFC.String(s))
	var b strings.Builder
	b.Grow(len(s))
	for i, r := range runes {
		if !visibleInName(runes, i) {
			continue
		}
		b.WriteRune(r)
	}
	return CollapseSpaces(b.String())
}

// visibleInName reports whether runes[i] counts toward VisibleNameKey.
func visibleInName(runes []rune, i int) bool {
	r := runes[i]
	switch {
	case unicode.IsControl(r), unicode.In(r, unicode.Zl, unicode.Zp), isBlankFiller(r):
		return false
	case isAnyVariationSelector(r):
		return (isVariationSelector(r) && i > 0 && isVariationBase(runes[i-1])) || isKeycapSelector(runes, i)
	case unicode.In(r, unicode.Cf):
		if r == zwj && zwjJoinsSymbols(runes, i) {
			return true
		}
		return (r == zwj || r == zwnj) && joinerShapesScript(runes, i)
	}
	return true
}

const zwnj = '\u200c'

// joinerShapesScript reports whether the ZWNJ or ZWJ at runes[i] sits between two letters or marks of a
// script other than Latin or Common, where it changes how the letters join. Inherited combining marks
// before it are skipped back to their base letter.
func joinerShapesScript(runes []rune, i int) bool {
	j := i - 1
	for j >= 0 && unicode.Is(unicode.Inherited, runes[j]) {
		j--
	}
	if j < 0 || i+1 >= len(runes) {
		return false
	}
	return isShapedScriptLetter(runes[j]) && isShapedScriptLetter(runes[i+1])
}

func isShapedScriptLetter(r rune) bool {
	return unicode.In(r, unicode.L, unicode.M) && !unicode.In(r, unicode.Latin, unicode.Common, unicode.Inherited)
}

// ValidateNewUsername is the strict check for a name being chosen: register,
// first-run setup and rename. It runs ValidateUsername (the loose check kept
// for login and recovery, so accounts that predate these rules still work) and
// then requires the name to be made of letters, decimal digits, '_', '.' and
// '-', plus combining marks (Mn/Mc) that follow a letter or another mark (at
// most two in a row). The first rune must be a letter or digit, so there are
// no spaces, and "everyone" and "here" are reserved.
func ValidateNewUsername(username string) error {
	if err := ValidateUsername(username); err != nil {
		return err
	}
	username = strings.TrimSpace(username)
	if isReservedUsername(username) {
		return fmt.Errorf("username is reserved")
	}
	var prev rune
	run := 0
	for i, r := range username {
		if isBlankFiller(r) || isAnyVariationSelector(r) {
			return fmt.Errorf("username must not contain invisible characters")
		}
		isMark := unicode.In(r, unicode.Mn, unicode.Mc)
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r):
			run = 0
		case r == '_' || r == '.' || r == '-':
			if i == 0 {
				return fmt.Errorf("username must start with a letter or digit")
			}
			run = 0
		case isMark:
			if i == 0 || (!unicode.IsLetter(prev) && !unicode.In(prev, unicode.Mn, unicode.Mc)) {
				return fmt.Errorf("username has a combining mark that does not follow a letter")
			}
			run++
			if run > maxCombiningRun {
				return fmt.Errorf("username must not stack more than %d combining marks", maxCombiningRun)
			}
		default:
			return fmt.Errorf("username may only contain letters, digits, '_', '.' and '-'")
		}
		if i == 0 && !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			return fmt.Errorf("username must start with a letter or digit")
		}
		prev = r
	}
	return nil
}

// isReservedUsername reports whether name is a reserved mention keyword.
func isReservedUsername(name string) bool {
	for _, reserved := range reservedUsernames {
		if strings.EqualFold(name, reserved) {
			return true
		}
	}
	return false
}
