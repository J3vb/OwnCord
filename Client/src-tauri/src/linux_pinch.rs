//! Linux-only: a touchpad pinch must not magnify the whole WebKitGTK page.
//!
//! WebKitGTK turns a touchpad pinch into page magnification (its own zoom
//! gesture, not page zoom), so pinching over the image viewer or a video tile
//! scaled the whole interface, which `Ctrl+0` does not undo. WebView2 hands
//! the same pinch to the page, and the image viewer and video tiles zoom
//! themselves with `Ctrl` + wheel.
//!
//! The gesture is a bubble-phase controller on the view, and GTK 3 runs those
//! for a touchpad event only when the widget's `event` signal leaves it
//! unhandled. Handling the pinch there stops the magnification and nothing
//! else: a touch screen pinch and every other event pass through.

use gtk::gdk;
use tauri::{Runtime, WebviewWindow};

/// Whether `event` is one this hook keeps from the view's zoom gesture.
fn is_touchpad_pinch(event: gdk::EventType) -> bool {
    event == gdk::EventType::TouchpadPinch
}

/// Keep a touchpad pinch on this window's webview from magnifying the page.
pub fn stop_page_magnification<R: Runtime>(window: &WebviewWindow<R>) {
    let result = window.with_webview(|webview| {
        use gtk::prelude::WidgetExt;

        webview.inner().connect_event(|_, event| {
            if is_touchpad_pinch(event.event_type()) {
                gtk::glib::Propagation::Stop
            } else {
                gtk::glib::Propagation::Proceed
            }
        });
    });
    if let Err(e) = result {
        log::warn!("linux_pinch: a touchpad pinch will magnify the page: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_touchpad_pinch_is_kept_from_the_zoom_gesture() {
        assert!(is_touchpad_pinch(gdk::EventType::TouchpadPinch));
        for other in [
            gdk::EventType::TouchpadSwipe,
            gdk::EventType::Scroll,
            gdk::EventType::TouchBegin,
            gdk::EventType::TouchUpdate,
            gdk::EventType::ButtonPress,
        ] {
            assert!(!is_touchpad_pinch(other), "{other:?}");
        }
    }
}
