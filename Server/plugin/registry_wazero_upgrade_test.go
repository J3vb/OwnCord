//go:build wazero

// Live upgrade and uninstall of a running WASM plugin: the module the old
// version left behind, the slash commands it owned and the enabled flag in the
// store and in memory must all end up where an admin expects.
package plugin

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/tetratelabs/wazero/api"
)

// wasmULEB appends v as unsigned LEB128.
func wasmULEB(out []byte, v uint32) []byte {
	for {
		b := byte(v & 0x7f)
		v >>= 7
		if v == 0 {
			return append(out, b)
		}
		out = append(out, b|0x80)
	}
}

// wasmSLEB appends v as signed LEB128 (the encoding of an i32.const operand).
func wasmSLEB(out []byte, v int32) []byte {
	for {
		b := byte(v & 0x7f)
		v >>= 7
		if (v == 0 && b&0x40 == 0) || (v == -1 && b&0x40 != 0) {
			return append(out, b)
		}
		out = append(out, b|0x80)
	}
}

func wasmSection(out []byte, id byte, body []byte) []byte {
	out = append(out, id)
	out = wasmULEB(out, uint32(len(body)))
	return append(out, body...)
}

func wasmName(out []byte, name string) []byte {
	out = wasmULEB(out, uint32(len(name)))
	return append(out, name...)
}

// wasmConstBody is a function body with no locals that returns the given i32
// constants.
func wasmConstBody(consts ...int32) []byte {
	body := []byte{0x00} // no locals
	for _, c := range consts {
		body = append(body, 0x41)
		body = wasmSLEB(body, c)
	}
	body = append(body, 0x0b)
	framed := wasmULEB(nil, uint32(len(body)))
	return append(framed, body...)
}

// commandWASM builds a module speaking the command ABI whose list_commands
// names exactly cmds and whose command_dispatch always replies with reply:
//
//	(module
//	  (memory (export "memory") 1)
//	  (data (i32.const 0) "<cmds as JSON>")
//	  (data (i32.const 512) "{\"reply\":\"<reply>\"}")
//	  (func (export "list_commands") (result i32 i32) i32.const 0 i32.const <len>)
//	  (func (export "allocate") (param i32) (result i32) i32.const 1024)
//	  (func (export "command_dispatch") (param i32 i32) (result i32 i32)
//	    i32.const 512 i32.const <len>))
func commandWASM(t *testing.T, reply string, cmds ...string) []byte {
	t.Helper()
	const replyOffset = 512
	list, err := json.Marshal(cmds)
	mustDo(t, "marshal command list", err)
	replyJSON, err := json.Marshal(map[string]string{"reply": reply})
	mustDo(t, "marshal reply", err)
	if len(list) >= replyOffset || len(replyJSON) >= 1024-replyOffset {
		t.Fatal("fixture strings overlap the guest memory layout")
	}

	out := []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}
	out = wasmSection(out, 0x01, []byte{
		0x03,
		0x60, 0x00, 0x02, 0x7f, 0x7f, // () -> (i32, i32)
		0x60, 0x01, 0x7f, 0x01, 0x7f, // (i32) -> i32
		0x60, 0x02, 0x7f, 0x7f, 0x02, 0x7f, 0x7f, // (i32, i32) -> (i32, i32)
	})
	out = wasmSection(out, 0x03, []byte{0x03, 0x00, 0x01, 0x02})
	out = wasmSection(out, 0x05, []byte{0x01, 0x00, 0x01})

	exports := []byte{0x04}
	exports = append(wasmName(exports, "memory"), 0x02, 0x00)
	exports = append(wasmName(exports, "list_commands"), 0x00, 0x00)
	exports = append(wasmName(exports, "allocate"), 0x00, 0x01)
	exports = append(wasmName(exports, "command_dispatch"), 0x00, 0x02)
	out = wasmSection(out, 0x07, exports)

	code := []byte{0x03}
	code = append(code, wasmConstBody(0, int32(len(list)))...)
	code = append(code, wasmConstBody(1024)...)
	code = append(code, wasmConstBody(replyOffset, int32(len(replyJSON)))...)
	out = wasmSection(out, 0x0a, code)

	data := []byte{0x02}
	for _, seg := range []struct {
		offset int32
		bytes  []byte
	}{{0, list}, {replyOffset, replyJSON}} {
		data = append(data, 0x00, 0x41)
		data = wasmSLEB(data, seg.offset)
		data = append(data, 0x0b)
		data = wasmULEB(data, uint32(len(seg.bytes)))
		data = append(data, seg.bytes...)
	}
	return wasmSection(out, 0x0b, data)
}

// pluginZip builds an install archive holding plugin.json and hello.wasm.
func pluginZip(t *testing.T, manifest string, wasm []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range map[string][]byte{"plugin.json": []byte(manifest), "hello.wasm": wasm} {
		w, err := zw.Create(name)
		mustDo(t, "zip Create "+name, err)
		_, err = w.Write(content)
		mustDo(t, "zip Write "+name, err)
	}
	mustDo(t, "zip Close", zw.Close())
	return buf.Bytes()
}

const (
	liveV1Manifest = `{"name":"live","version":"1.0.0","entrypoint":"hello.wasm","permissions":["commands"],"commands":[{"name":"one"}]}`
	liveV2Manifest = `{"name":"live","version":"2.0.0","entrypoint":"hello.wasm","permissions":["commands"],"commands":[{"name":"two"}]}`
)

// liveModule returns inst's running module under the registry lock.
func liveModule(t *testing.T, reg *Registry, inst *Instance) api.Module {
	t.Helper()
	reg.mu.RLock()
	defer reg.mu.RUnlock()
	mod, ok := inst.module.(api.Module)
	if !ok || mod == nil {
		t.Fatal("plugin has no running module")
	}
	return mod
}

// boundCommands lists every bound command name under the registry lock.
func boundCommands(reg *Registry) []string {
	reg.mu.RLock()
	defer reg.mu.RUnlock()
	out := make([]string, 0, len(reg.commands))
	for cmd := range reg.commands {
		out = append(out, cmd)
	}
	return out
}

// enabledLiveV1 installs and enables v1 of the "live" plugin and checks that
// /one dispatches to it.
func enabledLiveV1(t *testing.T) (*Registry, PluginStore, string, *Instance) {
	t.Helper()
	reg, mem, rows := enabledWazeroPlugin(t, "live", liveV1Manifest, commandWASM(t, "from v1", "one"))
	result, ok := reg.DispatchCommand(context.Background(), 1, 2, "one", nil)
	if !ok || result == nil || result.Reply != "from v1" {
		t.Fatalf("pre-condition: /one should reach v1, got ok=%v result=%+v", ok, result)
	}
	return reg, mem, reg.cfg.Directory, reg.instance(rows[0].ID)
}

func TestWazeroInstallFromZip_UpgradeOfEnabledPluginSwapsLiveModule(t *testing.T) {
	ctx := context.Background()
	reg, mem, _, oldInst := enabledLiveV1(t)
	oldMod := liveModule(t, reg, oldInst)

	name, err := reg.InstallFromZip(ctx, pluginZip(t, liveV2Manifest, commandWASM(t, "from v2", "two")))
	mustDo(t, "InstallFromZip", err)
	if name != "live" {
		t.Fatalf("InstallFromZip name = %q, want live", name)
	}

	if !oldMod.IsClosed() {
		t.Error("the v1 module is still open after the upgrade")
	}
	if result, ok := reg.DispatchCommand(ctx, 1, 2, "one", nil); ok {
		t.Errorf("/one is still bound after the upgrade dropped it: %+v", result)
	}
	result, ok := reg.DispatchCommand(ctx, 1, 2, "two", nil)
	if !ok || result == nil || result.Reply != "from v2" {
		t.Fatalf("/two should reach v2, got ok=%v result=%+v", ok, result)
	}

	row, err := mem.GetPluginByName(ctx, "live")
	mustDo(t, "GetPluginByName", err)
	if !row.Enabled || row.Version != "2.0.0" {
		t.Errorf("store row = enabled %v version %q, want enabled at 2.0.0", row.Enabled, row.Version)
	}
	newInst := reg.instance(row.ID)
	if newInst == nil || newInst == oldInst {
		t.Fatal("the upgrade did not register a fresh instance")
	}
	reg.mu.RLock()
	enabled := newInst.Enabled
	reg.mu.RUnlock()
	if !enabled {
		t.Error("the upgraded instance is disabled in memory while the store says enabled")
	}
}

func TestWazeroInstallFromZip_UpgradeThatFailsToActivateRollsBackEnabled(t *testing.T) {
	ctx := context.Background()
	reg, mem, _, oldInst := enabledLiveV1(t)
	oldMod := liveModule(t, reg, oldInst)

	// The upgrade itself is accepted: the archive is well-formed and only the
	// reactivation afterwards fails, which is logged rather than returned.
	_, err := reg.InstallFromZip(ctx, pluginZip(t, liveV2Manifest, []byte("not a wasm module")))
	mustDo(t, "InstallFromZip", err)

	if !oldMod.IsClosed() {
		t.Error("the v1 module is still open after the upgrade replaced it")
	}
	row, err := mem.GetPluginByName(ctx, "live")
	mustDo(t, "GetPluginByName", err)
	if row.Enabled {
		t.Error("store row still enabled after the upgraded plugin failed to activate")
	}
	newInst := reg.instance(row.ID)
	if newInst == nil {
		t.Fatal("upgraded instance not registered")
	}
	reg.mu.RLock()
	enabled, module := newInst.Enabled, newInst.module
	reg.mu.RUnlock()
	if enabled {
		t.Error("in-memory instance still enabled after the upgraded plugin failed to activate")
	}
	if module != nil {
		t.Error("a module is installed for a plugin that failed to activate")
	}
	if cmds := boundCommands(reg); len(cmds) != 0 {
		t.Errorf("commands left bound after a failed upgrade: %v", cmds)
	}
	if result, ok := reg.DispatchCommand(ctx, 1, 2, "one", nil); ok {
		t.Errorf("/one still dispatches after a failed upgrade: %+v", result)
	}
}

func TestWazeroUninstallPlugin_LivePluginLeavesNothingBehind(t *testing.T) {
	ctx := context.Background()
	reg, mem, dir, inst := enabledLiveV1(t)
	mod := liveModule(t, reg, inst)
	pluginDir := filepath.Join(dir, "live")

	mustDo(t, "UninstallPlugin", reg.UninstallPlugin(ctx, inst.ID))

	if !mod.IsClosed() {
		t.Error("the module is still open after uninstall")
	}
	if cmds := boundCommands(reg); len(cmds) != 0 {
		t.Errorf("commands left bound after uninstall: %v", cmds)
	}
	if result, ok := reg.DispatchCommand(ctx, 1, 2, "one", nil); ok {
		t.Errorf("/one still dispatches after uninstall: %+v", result)
	}
	if got := reg.List(); len(got) != 0 {
		t.Errorf("registry still lists %d plugins after uninstall", len(got))
	}
	rows, err := mem.ListPlugins(ctx)
	mustDo(t, "ListPlugins", err)
	if len(rows) != 0 {
		t.Errorf("store still holds %d plugin rows after uninstall", len(rows))
	}
	if _, statErr := os.Stat(pluginDir); !errors.Is(statErr, os.ErrNotExist) {
		t.Errorf("plugin directory still on disk after uninstall (stat err = %v)", statErr)
	}

	// A restart over the same directory and database must not bring it back.
	fresh, err := NewRegistry(Config{Directory: dir, MaxMemoryMB: 16, CPUBudgetMs: 100, Store: mem})
	mustDo(t, "NewRegistry", err)
	t.Cleanup(func() { _ = fresh.Close(context.Background()) })
	mustDo(t, "LoadAll", fresh.LoadAll(ctx))
	if got := fresh.List(); len(got) != 0 {
		t.Errorf("a fresh LoadAll found %d plugins after uninstall", len(got))
	}
	rows, err = mem.ListPlugins(ctx)
	mustDo(t, "ListPlugins after LoadAll", err)
	if len(rows) != 0 {
		t.Errorf("a fresh LoadAll recreated %d plugin rows after uninstall", len(rows))
	}
	if cmds := boundCommands(fresh); len(cmds) != 0 {
		t.Errorf("a fresh LoadAll bound commands after uninstall: %v", cmds)
	}
}
