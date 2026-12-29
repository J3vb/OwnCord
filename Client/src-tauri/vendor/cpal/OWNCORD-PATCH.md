# Vendored cpal 0.18.2 (OwnCord patch)

This is the crates.io package `cpal-0.18.2` (checksum
`6f02e8d0327b42d3e2e4ab2119af397344eb9fc54a34bf0ddeaa1277af8681f1`),
unpacked verbatim except for the one file below. It is wired in by
`[patch.crates-io]` in `Client/src-tauri/Cargo.toml`; the dependency is pinned
to `cpal = "=0.18.2"`, so the patch applies only while the version matches. Its
own `Cargo.toml` is untouched. Only the Linux client uses cpal.

0.18.2 is the newest release. cpal's main branch has fixed the record buffer
and not the sync id.

Patched files digest: `5820d132c33692c7dff55a069fe87512955b5592f25885736fb81be3e8dec462`

`scripts/checks/check-vendor-upstream.mjs` compares this directory with the
package and fails when the digest is out of date; `--print-digest` prints the
value to record.

## Marker index

Every marker in the source reads `OWNCORD-PATCH (tag)`, with one entry here per
tag (`scripts/checks/check-vendor-patches.test.mjs`). Both patches are in
`src/host/pulseaudio/mod.rs`, and
`Client/src-tauri/src/native_voice/pulse_tests.rs` covers them on a real
PulseAudio.

- `OWNCORD-PATCH (sync id)`
  - Where: `NEXT_SYNC_ID`, and `sync_id` in the playback stream's parameters.
  - Why: upstream gives every playback stream sync id 0. PulseAudio plays the
    streams of one connection that share an id as one, on one sink, and refuses
    a new one ("Invalid argument") once the first plays. So an app sound did
    not play during a call or another sound, and a call could not move to
    another output.
  - Test: `app_sounds_play_beside_the_call_and_each_other` and
    `a_call_moves_to_another_output`.
  - Drop when: a cpal release sets an id per stream.
- `OWNCORD-PATCH (record buffer)`
  - Where: `make_record_buffer_attr`.
  - Why: for `BufferSize::Fixed` upstream limits the recording's buffer on the
    server to one period (10 ms for us). PulseAudio drops a piece of sound that
    is larger, so a microphone that sends larger pieces stayed silent.
  - Test: `a_microphone_that_sends_large_pieces_is_heard`.
  - Drop when: the first cpal release after 0.18.2 ("Input streams with
    `BufferSize::Fixed` no longer drop audio").
