package admin

import (
	"archive/zip"
	"fmt"
	"io"
	"os"
)

func addDir(zw *zip.Writer, name string, info os.FileInfo) error {
	hdr, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	hdr.Name = name + "/"
	_, err = zw.CreateHeader(hdr)
	return err
}

// addFile copies src into the zip carrying info's mode and mtime so an extracted key file keeps its 0600.
func addFile(zw *zip.Writer, name, src string, info os.FileInfo, method uint16) error {
	in, err := os.Open(src) //nolint:gosec // G304: path from our own walk
	if err != nil {
		return err
	}
	defer in.Close() //nolint:errcheck
	hdr, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	hdr.Name = name
	hdr.Method = method
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	if _, err := io.Copy(w, in); err != nil {
		return fmt.Errorf("archiving %s: %w", name, err)
	}
	return nil
}

// addConfig adds config.yaml when it exists; absence is not a failure, since the archive is the recovery
// path.
func addConfig(zw *zip.Writer, configPath string) error {
	if configPath == "" {
		return nil
	}
	info, err := os.Stat(configPath)
	if err == nil {
		return addFile(zw, "config.yaml", configPath, info, zip.Deflate)
	}
	return nil
}
