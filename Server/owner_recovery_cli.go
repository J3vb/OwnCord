package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"time"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/service"
)

// runOwnerRecoveryCLI implements `chatserver owner-recovery [--user <name>]`: an owner locked out of their
// account, with a shell on the server's host, gets a single-use recovery credential instead of wiping the
// server back to setup.
//
// Offline, like `restore` and `config reset-overrides`: it takes the database's process lock, so it refuses
// while a server runs, and it never calls config.Load. The credential goes to stdout once and nowhere else;
// the database keeps only its argon2id verifier and an audit row. Exit: 0 issued, 1 refused or failed, 2 usage.
func runOwnerRecoveryCLI(cfgPath string, args []string) int {
	return ownerRecoveryCLI(os.Stdout, os.Stderr, cfgPath, args)
}

func ownerRecoveryCLI(stdout, stderr io.Writer, cfgPath string, args []string) int {
	// Nothing below logs the credential; this keeps the config and db packages' INFO lines off the terminal.
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelWarn})))
	defer slog.SetDefault(prev)

	fs := flag.NewFlagSet("owner-recovery", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { ownerRecoveryUsage(stderr) }
	username := fs.String("user", "", "the owner account to recover (default: the highest-ranked account)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() > 0 {
		sayln(stderr, "error: owner-recovery takes no arguments, only --user <name>")
		ownerRecoveryUsage(stderr)
		return 2
	}

	svc, dbPath, closeAll, ok := openOwnerRecovery(stderr, cfgPath)
	if !ok {
		return 1
	}
	defer closeAll()

	issue, err := svc.Issue(context.Background(), *username)
	if err != nil {
		return reportOwnerRecoveryRefusal(stderr, *username, err)
	}
	return printOwnerRecovery(stdout, stderr, issue, dbPath)
}

// printOwnerRecovery shows the committed credential: instructions to stderr, the credential alone to stdout,
// so `... 2>/dev/null` captures exactly it. A failed stdout write leaves a credential nobody saw, so it exits 1.
func printOwnerRecovery(stdout, stderr io.Writer, issue *service.RecoveryAssistIssue, dbPath string) int {
	expires, _ := time.Parse(time.RFC3339, issue.ExpiresAt)
	sayf(stderr, "Wrote to the database %s.\n", dbPath)
	sayf(stderr, "Recovery credential for %q. It works once and expires at %s UTC. It is shown only now:\n",
		issue.Username, expires.UTC().Format("2006-01-02 15:04"))
	if _, err := fmt.Fprintln(stdout, issue.Credential); err != nil {
		sayf(stderr, "error: could not print the credential (%v). Run this command again for a new one.\n", err)
		return 1
	}
	say(stderr, `
Next:
  1. Start the server.
  2. In the OwnCord app, on the sign-in screen, choose
     "Lost your password or 2FA device? Recover your account".
  3. Enter the username, this credential and a new password.

It signs you in without two-factor sign-in, signs out every device and revokes
every API token. Lost your authenticator app? Turn two-factor sign-in off and
on again in Settings (if the server requires two-factor sign-in for everyone,
turn that off first). Running this command again replaces the credential.
`)
	return 0
}

// openOwnerRecovery finds the database the next start will open, takes the process lock at every path a
// running server may hold and opens it. closeAll closes the handle, then releases the locks.
func openOwnerRecovery(stderr io.Writer, cfgPath string) (svc *service.OwnerRecoveryService, dbPath string, closeAll func(), ok bool) {
	base, err := config.BaseConfig(cfgPath)
	if err != nil {
		sayf(stderr, "error: load config: %v\n", err)
		return nil, "", nil, false
	}
	overridesPath := config.OverridesPath(base.Server.DataDir)
	// The next start reads the panel's saved settings too, and they can move database.path.
	effective, err := config.Preview(cfgPath, overridesPath, nil)
	if err != nil {
		sayf(stderr, "error: the settings saved from the admin panel cannot be read, so the server would not start: %v\n"+
			"Run \"chatserver config reset-overrides --all\" first, then run this again.\n", err)
		return nil, "", nil, false
	}
	dbPath = lockTarget(effective.Database.Path)
	if _, err := os.Stat(dbPath); err != nil {
		sayf(stderr, "error: no database at %s (%v). Run this from the server's folder; a server that was never set up has no owner to recover.\n", dbPath, err)
		return nil, "", nil, false
	}

	release, locked := lockServerPaths(stderr, cfgPath, overridesPath, base.Database.Path)
	if !locked {
		return nil, "", nil, false
	}
	svc, closeDB, err := service.OpenOwnerRecovery(dbPath)
	switch {
	case errors.Is(err, service.ErrOwnerRecoveryRestorePending):
		sayf(stderr, "error: %v. Start the server once so it finishes the restore, stop it, then run this again.\n", err)
	case errors.Is(err, service.ErrOwnerRecoveryMigrationsPending):
		sayf(stderr, "error: %v. Start the server once so it backs up and updates the database, stop it, then run this again.\n", err)
	case err != nil:
		sayf(stderr, "error: %v\n", err)
	}
	if err != nil {
		release()
		return nil, "", nil, false
	}
	return svc, dbPath, func() {
		closeDB()
		release()
	}, true
}

func reportOwnerRecoveryRefusal(stderr io.Writer, username string, err error) int {
	switch {
	case errors.Is(err, service.ErrOwnerRecoveryNoOwner):
		sayln(stderr, "error: this server has no owner account yet. Open the server in a browser and finish setup instead.")
	case errors.Is(err, service.ErrNotFound):
		sayf(stderr, "error: no account named %q\n", username)
	case errors.Is(err, service.ErrOwnerRecoveryNoUsableOwner):
		sayf(stderr, "error: %v. Name the owner account with --user to see why it cannot be recovered.\n", err)
	case errors.Is(err, service.ErrOwnerRecoveryNotOwner), errors.Is(err, service.ErrOwnerRecoveryUnusable):
		sayf(stderr, "error: %v. Only an account with the Owner role can be recovered here; the owner can help other members from the app.\n", err)
	default:
		sayf(stderr, "error: %v\n", err)
	}
	return 1
}

func ownerRecoveryUsage(w io.Writer) {
	say(w, `usage: chatserver owner-recovery [--user <name>]

Give a locked-out owner a one-time recovery credential, so they can sign in
and set a new password without running setup again. Run it on the server's
host with the server stopped; it refuses while one is running.

  --user <name>  the owner account to recover. Without it, the highest-ranked
                 account is used.

The credential is printed once, works once and expires after an hour. Only its
hash is stored, and the issue is recorded in the audit log.
`)
}
