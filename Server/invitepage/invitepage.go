// Package invitepage embeds the page an https invite link opens:
// GET /invite/<code> answers it for any well-formed code, and the page itself
// builds the owncord:// link that opens the desktop or Android app.
package invitepage

import (
	"embed"
	"io/fs"
)

//go:embed static
var static embed.FS

// Page, Script and Style are the three files, read once at mount.
const (
	Page   = "static/invite.html"
	Script = "static/invite.js"
	Style  = "static/invite.css"
)

// Files is the embedded tree the names above live in.
func Files() fs.FS { return static }
