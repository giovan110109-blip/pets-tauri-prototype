use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior as Behavior};
use objc2_foundation::NSProcessInfo;
use tauri::WebviewWindow;

fn pet_collection_behavior(mut current: Behavior, modern: bool) -> Behavior {
    current.remove(Behavior::MoveToActiveSpace | Behavior::FullScreenPrimary | Behavior::FullScreenNone);
    current.insert(Behavior::CanJoinAllSpaces | Behavior::FullScreenAuxiliary);
    if modern {
        current.remove(Behavior::Primary | Behavior::Auxiliary);
        current.insert(Behavior::CanJoinAllApplications);
    }
    current
}

pub fn configure_pet(window: &WebviewWindow) {
    // Only called on AppKit's main thread while the window owns the handle.
    let Ok(raw) = window.ns_window() else { return };
    let Some(native) = (unsafe { raw.cast::<NSWindow>().as_ref() }) else { return };
    let modern = NSProcessInfo::processInfo().operatingSystemVersion().majorVersion >= 13;
    native.setCollectionBehavior(pet_collection_behavior(native.collectionBehavior(), modern));
}

pub fn configure_overlay(window: &WebviewWindow) {
    let handle = window.clone();
    let _ = window.run_on_main_thread(move || configure_pet(&handle));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_spaces_without_moving_the_focused_workspace_or_overriding_other_flags() {
        let old = Behavior::MoveToActiveSpace | Behavior::FullScreenPrimary | Behavior::IgnoresCycle;
        let flags = pet_collection_behavior(old, false);
        assert!(flags.contains(Behavior::CanJoinAllSpaces | Behavior::FullScreenAuxiliary | Behavior::IgnoresCycle));
        assert!(!flags.intersects(Behavior::MoveToActiveSpace | Behavior::FullScreenPrimary | Behavior::CanJoinAllApplications));
    }

    #[test]
    fn modern_fullscreen_join_replaces_mutually_exclusive_membership() {
        let old = Behavior::Auxiliary | Behavior::FullScreenNone;
        let flags = pet_collection_behavior(old, true);
        assert!(flags.contains(Behavior::CanJoinAllApplications | Behavior::FullScreenAuxiliary | Behavior::CanJoinAllSpaces));
        assert!(!flags.intersects(Behavior::Primary | Behavior::Auxiliary | Behavior::FullScreenNone));
    }
}
