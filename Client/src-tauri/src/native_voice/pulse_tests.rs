//! Voice and app sounds against a real PulseAudio that each test starts for
//! itself, with two outputs and a microphone that hands over its sound in
//! bursts two seconds apart.
//!
//! A process finds its sound server through the environment it starts with, so
//! each test runs its body in a second copy of the test binary.

use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::app_sound::{play, AppSounds, ToneNote};
use super::capture::{Apm, Capture, Sink};
use super::playout::{Mixer, Playout};
use super::session::AudioOptions;
use super::{capture, playout, session};

/// Set in the copy of the test binary that has a PulseAudio of its own.
const INSIDE: &str = "OWNCORD_TEST_INSIDE_PULSEAUDIO";

/// Kills PulseAudio and removes its folder, also when the test panics.
struct Server {
    process: Child,
    home: PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

fn wait_for(what: &str, ready: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ready() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn start_server(home: &Path) -> (Server, String) {
    std::fs::create_dir_all(home).unwrap();
    let socket = home.join("native");
    let native = format!(
        "module-native-protocol-unix auth-anonymous=1 socket={}",
        socket.display()
    );
    let process = Command::new("pulseaudio")
        .args(["-n", "--daemonize=no", "--use-pid-file=no"])
        .args(["--exit-idle-time=-1", "--disable-shm=yes"])
        .args(["-L", &native])
        .args(["-L", "module-null-sink sink_name=speakers"])
        .args(["-L", "module-null-sink sink_name=headset"])
        .args(["-L", "module-sine-source source_name=mic frequency=440"])
        .env("HOME", home)
        .env("XDG_RUNTIME_DIR", home)
        .spawn()
        .expect("pulseaudio is installed");
    let server = Server {
        process,
        home: home.to_path_buf(),
    };
    wait_for("PulseAudio", || UnixStream::connect(&socket).is_ok());
    let address = format!("unix:{}", socket.display());
    for set in [
        ["set-default-sink", "speakers"],
        ["set-default-source", "mic"],
    ] {
        wait_for(set[0], || {
            Command::new("pactl")
                .args(set)
                .env("PULSE_SERVER", &address)
                .stderr(Stdio::null())
                .status()
                .expect("pactl is installed")
                .success()
        });
    }
    (server, address)
}

/// Runs `body` in a copy of this test that has a PulseAudio of its own.
fn with_pulseaudio(test: &str, body: impl FnOnce()) {
    if std::env::var_os(INSIDE).is_some() {
        return body();
    }
    let home = std::env::temp_dir().join(format!("oc-pulse-{}-{test}", std::process::id()));
    let (server, address) = start_server(&home);
    let inner = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "--ignored", "--nocapture"])
        .arg(format!("native_voice::pulse_tests::{test}"))
        .env("PULSE_SERVER", &address)
        .env(INSIDE, "1")
        .stderr(Stdio::inherit())
        .output()
        .unwrap();
    drop(server);
    let said = String::from_utf8_lossy(&inner.stdout);
    // A name that matches no test succeeds too, having run nothing.
    let ran = said.contains("test result: ok. 1 passed");
    assert!(inner.status.success() && ran, "{said}");
}

/// The name of the output each playing stream is on.
fn playing_on() -> Vec<String> {
    let list = |what: &str| {
        let out = Command::new("pactl")
            .args(["list", "short", what])
            .output()
            .unwrap();
        String::from_utf8(out.stdout).unwrap()
    };
    let column = |line: &str, n: usize| line.split('\t').nth(n).unwrap_or_default().to_string();
    let sinks = list("sinks");
    let name = |id: String| {
        let line = sinks.lines().find(|l| column(l, 0) == id);
        line.map(|l| column(l, 1)).unwrap_or(id)
    };
    list("sink-inputs")
        .lines()
        .map(|l| name(column(l, 1)))
        .collect()
}

/// An output or input id of the listed device whose id holds `name`.
fn id_of(name: &str, listed: Vec<session::DeviceInfo>) -> String {
    let found = listed.iter().find(|d| d.id.contains(name));
    found
        .unwrap_or_else(|| panic!("{name} is listed"))
        .id
        .clone()
}

fn long_tone() -> Vec<ToneNote> {
    vec![ToneNote {
        at: 0.0,
        duration: 1.9,
        gain: 0.2,
        end_gain: 0.2,
        freqs: vec![(0.0, 440.0)],
        attack: 0.0,
        release: 0.0,
        glide: false,
    }]
}

#[test]
#[ignore = "needs pulseaudio and pactl"]
fn app_sounds_play_beside_the_call_and_each_other() {
    with_pulseaudio("app_sounds_play_beside_the_call_and_each_other", || {
        let mut call = Playout::default();
        call.set_device("").unwrap();
        wait_for("the call", || playing_on() == ["speakers"]);
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let sounds = AppSounds::default();
        for _ in 0..3 {
            let sound = play(&sounds, long_tone(), String::new(), 1.0);
            runtime.block_on(sound).expect("the sound plays");
        }
        // The sounds end by themselves, the call does not.
        wait_for("the call alone", || playing_on() == ["speakers"]);
    });
}

#[test]
#[ignore = "needs pulseaudio and pactl"]
fn a_call_moves_to_another_output() {
    with_pulseaudio("a_call_moves_to_another_output", || {
        let mut call = Playout::default();
        call.set_device("").unwrap();
        wait_for("the call", || playing_on() == ["speakers"]);
        call.set_device(&id_of("headset", playout::list_outputs()))
            .expect("the other output opens");
        wait_for("the call on the headset", || playing_on() == ["headset"]);
    });
}

#[test]
#[ignore = "needs pulseaudio and pactl"]
fn a_microphone_that_sends_large_pieces_is_heard() {
    with_pulseaudio("a_microphone_that_sends_large_pieces_is_heard", || {
        let apm = Apm::new(&AudioOptions {
            echo_cancellation: false,
            noise_suppression: false,
            auto_gain_control: false,
            enhanced_noise_suppression: false,
        });
        let heard = Arc::new(Mixer::default());
        heard.add_loopback();
        let mut microphone = Capture::default();
        microphone.configure(apm, false, Arc::new(|_| {}), Arc::new(|_, _| {}));
        microphone
            .set_device(&id_of("mic", capture::list_inputs()))
            .unwrap();
        microphone
            .start(Sink::Loopback(heard.clone()))
            .expect("the microphone opens");
        wait_for("its sound", || {
            let mut out = [0.0f32; 480];
            heard.mix(&mut out, 1);
            out.iter().any(|s| s.abs() > 0.01)
        });
    });
}
