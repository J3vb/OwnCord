package main

import (
	"flag"
	"fmt"
	"os"
)

// parseRestoreArgs reads restore's flags and its one argument; a non-zero code is the exit status.
func parseRestoreArgs(args []string) (source string, force, withConfig bool, code int) {
	fs := flag.NewFlagSet("restore", flag.ContinueOnError)
	forceFlag := fs.Bool("force", false, "replace the live database with the backup (a pre-restore safety copy is still taken)")
	configFlag := fs.Bool("with-config", false, "with a full archive (.zip), also replace config.yaml with the archive's")
	if err := fs.Parse(args); err != nil {
		return "", false, false, 2
	}
	rest := fs.Args()
	if len(rest) != 1 {
		fmt.Fprintln(os.Stderr, "error: restore takes exactly one backup file")
		restoreUsage()
		return "", false, false, 2
	}
	if *configFlag && !isFullArchive(rest[0]) {
		fmt.Fprintln(os.Stderr, "error: --with-config applies to a full archive (.zip) only")
		return "", false, false, 2
	}
	return rest[0], *forceFlag, *configFlag, 0
}

func restoreUsage() {
	fmt.Fprint(os.Stderr, `usage: chatserver restore [--force] <backup.db>
       chatserver restore [--force] [--with-config] <archive.zip>

Put a backup back on a server that will not boot, without the admin panel.
Stop the server first — it holds the database's process lock. Without --force
the command checks what it can and makes no change.

A database backup (.db) must be one this server wrote. --force replaces the
live database after taking a pre-restore safety copy, using the same staged
swap as the admin panel (the previous database is kept if the restored one
fails its check). It refuses while another restore is staged or unfinished:
start the server to finish it, or delete the marker file
(<database>.restore-pending.json) to cancel it.

A full archive (.zip, from Download full archive or Everything backups)
replaces the data folder: uploads, key files and settings too. --force checks
the archive and its database first, keeps a pre_restore_<time>.zip of the
current files in the backup folder, keeps erasures and retention sweeps
recorded since the archive was taken, then swaps the folder. The backup
folder stays. config.yaml stays as it is unless --with-config is given
(leave it off when config.yaml is mounted read-only, as in Docker).
`)
}
