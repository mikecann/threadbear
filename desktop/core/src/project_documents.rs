// A project's Documents page: the Markdown files in its folders, read off
// this computer's disk a folder at a time. The page itself is the app's
// project_documents.rs; this is what it lists and where it may go.
//
// A place is a project folder (the root) and the names of the folders under
// it, so going up drops a name and can never pass the root. Links are
// followed before anything is listed, and whatever leads out of the root is
// left out.
use crate::folders::{FolderEntry, FolderSort};
use crate::highlights::is_markdown;
use crate::open_policy::{local_metadata, local_read_dir, real_path};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// Why a folder's documents can't be listed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unread {
    /// The project's folder itself isn't on this computer.
    NotHere,
    /// A folder inside it has been moved or deleted since, or now leads out.
    Gone,
    /// It's there, and can't be read.
    Unreadable,
}

impl Unread {
    pub fn words(self) -> &'static str {
        match self {
            Unread::NotHere => "This folder isn't on this computer.",
            Unread::Gone => "This folder isn't there any more.",
            Unread::Unreadable => "Couldn't read this folder.",
        }
    }
}

/// The path of a place, as this computer writes one.
pub fn path_of(root: &str, inside: &[String]) -> String {
    let mut path = PathBuf::from(root);
    path.extend(inside);
    path.to_string_lossy().into_owned()
}

/// A place's folders, then its Markdown files, each by name.
pub fn list_documents(root: &str, inside: &[String]) -> Result<Vec<FolderEntry>, Unread> {
    // Another system's path (a Mac's `/Users/...` on Windows, `C:\...` on a
    // Mac) has no meaning here, and would be looked up from wherever the app
    // runs, or refused as if it were here.
    if !Path::new(root).is_absolute() {
        return Err(Unread::NotHere);
    }
    let real_root = real_path(Path::new(root)).map_err(|e| unread(&e, Unread::NotHere))?;
    let folder = path_of(root, inside);
    let real_folder = real_path(Path::new(&folder)).map_err(|e| unread(&e, Unread::Gone))?;
    // By whole names, so `app-private` isn't taken for part of `app`.
    if !real_folder.starts_with(&real_root) {
        return Err(Unread::Gone);
    }
    let found = local_read_dir(&real_folder).map_err(|e| unread(&e, Unread::Gone))?;
    let mut rows = Vec::new();
    for entry in found.into_iter().flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        // Looked up in the folder that was read, as a link on the way to it can
        // be moved to another one meanwhile.
        let real_entry = real_folder.join(&name);
        // Follows a link, and fails on one that leads nowhere.
        let Ok(meta) = local_metadata(&real_entry) else {
            continue;
        };
        let wanted = meta.is_dir() || (meta.is_file() && is_markdown(&name));
        if !wanted || !real_path(&real_entry).is_ok_and(|real| real.starts_with(&real_root)) {
            continue;
        }
        let path = Path::new(&folder).join(&name);
        rows.push(FolderEntry {
            path: path.to_string_lossy().into_owned(),
            is_folder: meta.is_dir(),
            name,
            ..Default::default()
        });
    }
    Ok(FolderSort::default().apply(&rows))
}

fn unread(error: &std::io::Error, missing: Unread) -> Unread {
    if error.kind() == ErrorKind::NotFound {
        missing
    } else {
        Unread::Unreadable
    }
}

/// The project folder's `docs`, where the page starts when there is one.
pub fn find_docs_folder(root: &str) -> Option<String> {
    list_documents(root, &[])
        .ok()?
        .into_iter()
        .find(|e| e.is_folder && e.name.eq_ignore_ascii_case("docs"))
        .map(|e| e.name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A project folder of its own with a folder beside it, gone when the
    /// test ends.
    struct Demo(PathBuf);

    impl Demo {
        fn new(name: &str) -> Demo {
            let top =
                std::env::temp_dir().join(format!("tb-documents-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&top);
            fs::create_dir_all(top.join("app")).unwrap();
            fs::create_dir_all(top.join("app-private")).unwrap();
            fs::write(top.join("app-private/secret.md"), "secret").unwrap();
            Demo(top)
        }

        fn root(&self) -> String {
            self.0.join("app").to_string_lossy().into_owned()
        }

        fn folder(&self, path: &str) {
            fs::create_dir_all(self.0.join("app").join(path)).unwrap();
        }

        fn file(&self, path: &str) {
            fs::write(self.0.join("app").join(path), "words").unwrap();
        }

        fn names(&self, inside: &[&str]) -> Vec<String> {
            list_documents(&self.root(), &place(inside))
                .unwrap()
                .into_iter()
                .map(|e| e.name)
                .collect()
        }
    }

    impl Drop for Demo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn place(inside: &[&str]) -> Vec<String> {
        inside.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn folders_come_first_then_markdown_files_by_name() {
        let demo = Demo::new("order");
        demo.folder("guide");
        demo.folder("Archive");
        for file in ["part 10.md", "part 2.md", "README.markdown", "page.mdx"] {
            demo.file(file);
        }
        demo.file("main.rs");
        demo.file("notes.txt");
        assert_eq!(
            demo.names(&[]),
            [
                "Archive",
                "guide",
                "page.mdx",
                "part 2.md",
                "part 10.md",
                "README.markdown"
            ]
        );
    }

    #[test]
    fn hidden_entries_and_node_modules_are_left_out() {
        let demo = Demo::new("hidden");
        demo.folder(".git");
        demo.folder("node_modules");
        demo.file(".draft.md");
        demo.file("README.md");
        assert_eq!(demo.names(&[]), ["README.md"]);
    }

    #[test]
    fn a_folder_inside_lists_its_own_files_with_whole_paths() {
        let demo = Demo::new("inside");
        demo.folder("docs/guide");
        demo.file("docs/guide/setup.md");
        let rows = list_documents(&demo.root(), &place(&["docs", "guide"])).unwrap();
        assert_eq!(rows.len(), 1);
        assert!(!rows[0].is_folder);
        assert_eq!(
            rows[0].path,
            path_of(&demo.root(), &place(&["docs", "guide", "setup.md"]))
        );
        assert!(Path::new(&rows[0].path).is_file());
    }

    #[test]
    fn a_folder_with_nothing_to_show_is_an_empty_list() {
        let demo = Demo::new("empty");
        demo.file("main.rs");
        assert_eq!(demo.names(&[]), Vec::<String>::new());
    }

    #[test]
    fn what_is_missing_says_which() {
        let demo = Demo::new("missing");
        let gone = format!("{}-gone", demo.root());
        assert_eq!(list_documents(&gone, &[]), Err(Unread::NotHere));
        assert_eq!(
            list_documents(&gone, &place(&["docs"])),
            Err(Unread::NotHere)
        );
        assert_eq!(
            list_documents(&demo.root(), &place(&["docs"])),
            Err(Unread::Gone)
        );
    }

    #[test]
    fn another_systems_folder_is_not_on_this_computer() {
        let theirs = if cfg!(windows) {
            "/Users/alex/dev/walkies"
        } else {
            r"C:\Users\alex\walkies"
        };
        assert_eq!(list_documents(theirs, &[]), Err(Unread::NotHere));
        // Nor is one that would be found from the app's own folder.
        assert_eq!(list_documents("src", &[]), Err(Unread::NotHere));
    }

    #[test]
    fn a_file_where_the_folder_should_be_is_unreadable() {
        let demo = Demo::new("file");
        demo.file("README.md");
        let file = path_of(&demo.root(), &place(&["README.md"]));
        assert_eq!(list_documents(&file, &[]), Err(Unread::Unreadable));
    }

    /// `app-private` starts with the same letters as `app`, and isn't in it.
    #[test]
    fn dots_cannot_climb_out_of_the_project_folder() {
        let demo = Demo::new("climb");
        for out in [&[".."][..], &["..", "app-private"][..]] {
            assert_eq!(
                list_documents(&demo.root(), &place(out)),
                Err(Unread::Gone),
                "{out:?}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_shows_only_when_it_stays_inside() {
        use std::os::unix::fs::symlink;
        let demo = Demo::new("links");
        demo.folder("docs");
        demo.file("docs/setup.md");
        let app = demo.0.join("app");
        let outside = demo.0.join("app-private");
        symlink(&outside, app.join("out")).unwrap();
        symlink(outside.join("secret.md"), app.join("out.md")).unwrap();
        symlink(app.join("nowhere.md"), app.join("broken.md")).unwrap();
        symlink(app.join("docs"), app.join("same")).unwrap();
        symlink(app.join("docs/setup.md"), app.join("start.md")).unwrap();
        assert_eq!(demo.names(&[]), ["docs", "same", "start.md"]);
        assert_eq!(demo.names(&["same"]), ["setup.md"]);
        // Nor by asking for it by name.
        assert_eq!(
            list_documents(&demo.root(), &place(&["out"])),
            Err(Unread::Gone)
        );
    }

    /// A link moved to another folder while it's read gives one folder's list
    /// or the other's, never one's names looked up in the other. A read may
    /// come back an error instead, which mixes nothing: one did on GitHub's
    /// macOS 26 (2 Jan 2027), though never in 300,000 tries on macOS 27.
    #[cfg(unix)]
    #[test]
    fn a_link_moved_while_it_is_read_never_mixes_two_folders() {
        use std::os::unix::fs::symlink;
        use std::sync::atomic::{AtomicBool, Ordering};
        let demo = Demo::new("moved-link");
        let app = demo.0.join("app");
        let names = |letter: &str| -> Vec<String> {
            (100..300).map(|n| format!("{letter}{n}.md")).collect()
        };
        for folder in ["one", "two"] {
            demo.folder(folder);
            for file in names(folder) {
                demo.file(&format!("{folder}/{file}"));
            }
        }
        symlink(app.join("one"), app.join("docs")).unwrap();
        let done = AtomicBool::new(false);
        let lists = std::thread::scope(|scope| {
            scope.spawn(|| {
                while !done.load(Ordering::Relaxed) {
                    for folder in ["two", "one"] {
                        symlink(app.join(folder), app.join("next")).unwrap();
                        fs::rename(app.join("next"), app.join("docs")).unwrap();
                    }
                }
            });
            let lists: Vec<_> = (0..200)
                .map(|_| list_documents(&demo.root(), &place(&["docs"])))
                .collect();
            done.store(true, Ordering::Relaxed);
            lists
        });
        let (read, failed): (Vec<_>, Vec<_>) = lists.into_iter().partition(Result::is_ok);
        assert!(failed.len() < 100, "{} of 200 reads failed", failed.len());
        for why in failed {
            assert_eq!(why, Err(Unread::Unreadable));
        }
        for list in read.into_iter().flatten() {
            let list: Vec<_> = list.into_iter().map(|e| e.name).collect();
            assert!(
                list == names("one") || list == names("two"),
                "{} of 200 names",
                list.len()
            );
        }
    }

    /// The project's own folder may be a link: what it leads to is the root.
    #[cfg(unix)]
    #[test]
    fn a_project_folder_that_is_a_link_lists_what_it_leads_to() {
        let demo = Demo::new("linked-root");
        demo.folder("docs");
        demo.file("README.md");
        let link = demo.0.join("link");
        std::os::unix::fs::symlink(demo.0.join("app"), &link).unwrap();
        let rows = list_documents(&link.to_string_lossy(), &[]).unwrap();
        let names: Vec<_> = rows.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["docs", "README.md"]);
    }

    #[test]
    fn it_starts_in_docs_whatever_its_case() {
        let demo = Demo::new("start");
        assert_eq!(find_docs_folder(&demo.root()), None);
        demo.folder("Docs");
        assert_eq!(find_docs_folder(&demo.root()).as_deref(), Some("Docs"));
    }

    #[test]
    fn a_file_called_docs_is_no_place_to_start() {
        let demo = Demo::new("start-file");
        demo.file("docs");
        assert_eq!(find_docs_folder(&demo.root()), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_docs_link_that_leads_out_is_no_place_to_start() {
        let demo = Demo::new("start-link");
        std::os::unix::fs::symlink(demo.0.join("app-private"), demo.0.join("app/docs")).unwrap();
        assert_eq!(find_docs_folder(&demo.root()), None);
    }
}
