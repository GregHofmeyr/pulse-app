//! Files the user chose this session (#574): picked in a file dialog (`pick_attachment_files`,
//! `pick_clip_file`), dragged onto or dropped on a window (the drag-drop events), or offered by Clip
//! drop (a recording it spotted). The commands that read a local file the page names by path
//! (`stage_attachment_paths`, `zip_attachment_folder`, `read_quote_image`, `open_clip`) take only
//! these, so a script that got into the page can't stage, send or open any other file; like
//! `reveal_path` takes only what a download saved (`Downloads::was_saved`).
//!
//! A path is matched exactly as it was handed to the page (no canonicalising): the page passes
//! back the string it was given. A dropped folder is one path; files inside it are not chosen
//! (the folder is zipped whole).

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

/// What a command says for a path nobody chose.
pub const NOT_CHOSEN: &str = "Pulse can only use files you picked or dropped.";

/// The chosen paths. Clones share them.
#[derive(Clone, Default)]
pub struct Chosen(Arc<Mutex<HashSet<PathBuf>>>);

impl Chosen {
    /// The user chose `paths`.
    pub fn allow<I, P>(&self, paths: I)
    where
        I: IntoIterator<Item = P>,
        P: Into<PathBuf>,
    {
        let mut set = self.0.lock().unwrap_or_else(|e| e.into_inner());
        set.extend(paths.into_iter().map(Into::into));
    }

    /// Whether the user chose `path` this session.
    pub fn has(&self, path: &Path) -> bool {
        let set = self.0.lock().unwrap_or_else(|e| e.into_inner());
        set.contains(path)
    }

    /// `Err(NOT_CHOSEN)` unless the user chose `path`.
    pub fn check(&self, path: &Path) -> Result<(), String> {
        if self.has(path) {
            Ok(())
        } else {
            Err(NOT_CHOSEN.to_owned())
        }
    }
}

/// Files dragged onto or dropped on a window are chosen. Tauri runs this right after it hands the
/// page the drop, before the page can call back with the paths; the drag's start (`Enter`) names
/// them too, well before that.
pub fn dragged(chosen: &Chosen, event: &tauri::DragDropEvent) {
    match event {
        tauri::DragDropEvent::Enter { paths, .. } | tauri::DragDropEvent::Drop { paths, .. } => {
            chosen.allow(paths.iter().cloned())
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_chosen_paths_pass() {
        let c = Chosen::default();
        assert!(!c.has(Path::new("/home/alex/a.png")));
        c.allow(["/home/alex/a.png"]);
        assert!(c.has(Path::new("/home/alex/a.png")));
        assert_eq!(c.check(Path::new("/home/alex/a.png")), Ok(()));
        assert_eq!(
            c.check(Path::new("/home/alex/.ssh/id_ed25519")),
            Err(NOT_CHOSEN.to_owned())
        );
    }

    #[test]
    fn a_chosen_folder_does_not_choose_what_is_inside_it() {
        let c = Chosen::default();
        c.allow([PathBuf::from("/home/alex/project")]);
        assert!(c.has(Path::new("/home/alex/project")));
        assert!(!c.has(Path::new("/home/alex/project/secret.txt")));
        assert!(!c.has(Path::new("/home/alex/project/../.ssh/id_ed25519")));
    }

    #[test]
    fn dragged_and_dropped_files_are_chosen() {
        let c = Chosen::default();
        let at = tauri::PhysicalPosition::new(0.0, 0.0);
        dragged(
            &c,
            &tauri::DragDropEvent::Enter {
                paths: vec!["/a.png".into()],
                position: at,
            },
        );
        dragged(
            &c,
            &tauri::DragDropEvent::Drop {
                paths: vec!["/b.mp4".into()],
                position: at,
            },
        );
        dragged(&c, &tauri::DragDropEvent::Over { position: at });
        dragged(&c, &tauri::DragDropEvent::Leave);
        assert!(c.has(Path::new("/a.png")));
        assert!(c.has(Path::new("/b.mp4")));
    }

    #[test]
    fn clones_share_what_was_chosen() {
        let c = Chosen::default();
        let d = c.clone();
        d.allow(["/tmp/x.mp4"]);
        assert!(c.has(Path::new("/tmp/x.mp4")));
    }
}
