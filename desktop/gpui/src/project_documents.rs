//! A project's Documents page: the Markdown files in its folders, a folder at
//! a time. A click opens one in the side pane's file view (files.rs), beside
//! the list. What's listed, and staying inside the project's folder, is
//! threadbear_core::project_documents.
use crate::app::Threadbear;
use crate::highlights::{tipped, tipped_as};
use crate::project_page::{icon_button, subview_header};
use crate::projects::ProjectSubView;
use crate::spinner::Spinner;
use crate::style::{self, px};
use crate::{files, icons};
use gpui_kit::component::{h_flex, v_flex, ActiveTheme as _, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use threadbear_core::folders::FolderEntry;
use threadbear_core::highlights::file_panel_on;
use threadbear_core::inbox::{folder_name, ThreadSummary};
use threadbear_core::new_thread::abbreviate_home;
use threadbear_core::project_documents::{find_docs_folder, list_documents, path_of, Unread};
use threadbear_core::projects::Project;

const ROW_HEIGHT: f32 = 30.;

/// Where a project's Documents page is, and what's there.
pub(crate) struct Documents {
    /// Which of the project's folders.
    folder: String,
    /// The folders under it on the way to the one listed. None until the
    /// first read has looked for a `docs` to start in.
    inside: Option<Vec<String>>,
    /// None while a folder is read for the first time.
    found: Option<Result<Vec<FolderEntry>, Unread>>,
    /// The read on its way. A newer one takes its place, which stops it.
    reading: Option<Task<()>>,
    scroll: UniformListScrollHandle,
}

impl Documents {
    fn inside(&self) -> &[String] {
        self.inside.as_deref().unwrap_or_default()
    }

    /// What the page says for itself, over the folders when there are some.
    fn note(&self) -> Option<&'static str> {
        match self.found.as_ref()? {
            Err(why) => Some(why.words()),
            Ok(rows) if rows.iter().all(|e| e.is_folder) => Some("No Markdown files here."),
            Ok(_) => None,
        }
    }
}

const NO_FOLDERS: &str =
    "This project has no folders yet. Add one on the project's page to see its documents here.";

impl Threadbear {
    /// Reads the folder the project's Documents page is on, again if it's
    /// been read before: what's there stays up until the answer comes.
    pub(crate) fn read_documents(&mut self, project_id: &str, cx: &mut Context<Self>) {
        let Some(project) = self.project(project_id) else {
            return;
        };
        let shown = self.projects.documents.get(project_id);
        match shown.filter(|d| project.folders.contains(&d.folder)) {
            Some(shown) => {
                let (folder, inside) = (shown.folder.clone(), shown.inside.clone());
                self.start_reading_documents(project_id, folder, inside, cx);
            }
            None => {
                if let Some(first) = project.folders.first().cloned() {
                    self.show_documents(project_id, first, None, cx);
                }
            }
        }
    }

    /// The Documents page on screen read again, as the window comes back to
    /// the front: an agent or another app may have written since.
    pub(crate) fn refresh_open_documents(&mut self, cx: &mut Context<Self>) {
        if self.projects.subview != ProjectSubView::Documents {
            return;
        }
        if let Some(open) = self.projects.open.clone() {
            self.read_documents(&open, cx);
        }
    }

    /// Moves the page to another folder, which shows at once as loading.
    fn show_documents(
        &mut self,
        project_id: &str,
        folder: String,
        inside: Option<Vec<String>>,
        cx: &mut Context<Self>,
    ) {
        self.projects.documents.insert(
            project_id.to_owned(),
            Documents {
                folder: folder.clone(),
                inside: inside.clone(),
                found: None,
                reading: None,
                scroll: UniformListScrollHandle::new(),
            },
        );
        self.start_reading_documents(project_id, folder, inside, cx);
        cx.notify();
    }

    fn start_reading_documents(
        &mut self,
        project_id: &str,
        folder: String,
        inside: Option<Vec<String>>,
        cx: &mut Context<Self>,
    ) {
        let id = project_id.to_owned();
        let reading = cx.spawn(async move |this, cx| {
            let (inside, found) = cx
                .background_executor()
                .spawn(async move {
                    let inside =
                        inside.unwrap_or_else(|| find_docs_folder(&folder).into_iter().collect());
                    let found = list_documents(&folder, &inside);
                    (inside, found)
                })
                .await;
            this.update(cx, |this, cx| {
                if let Some(shown) = this.projects.documents.get_mut(&id) {
                    shown.inside = Some(inside);
                    shown.found = Some(found);
                    shown.reading = None;
                    cx.notify();
                }
            })
            .ok();
        });
        if let Some(shown) = self.projects.documents.get_mut(project_id) {
            shown.reading = Some(reading);
        }
    }

    /// Opens a document beside the list. It belongs to the project, not to a
    /// thread, so the file view gets a blank one: on this computer, with no id.
    fn open_document(&mut self, path: &str, cx: &mut Context<Self>) {
        self.show_preview_panel(path, None, None, false, None, &ThreadSummary::default(), cx);
    }

    pub(crate) fn render_project_documents_view(
        &mut self,
        project: &Project,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        // Back and Forward come here too, and the folder it was on may have
        // left the project.
        let shown = self.projects.documents.get(&project.id);
        if !shown.is_some_and(|d| project.folders.contains(&d.folder)) {
            self.read_documents(&project.id, cx);
        }
        let shown = self.projects.documents.get(&project.id);
        let Some(shown) = shown.filter(|d| project.folders.contains(&d.folder)) else {
            return documents_column(project, cx)
                .child(documents_note(NO_FOLDERS, cx))
                .into_any_element();
        };
        let mut column = documents_column(project, cx)
            .when(project.folders.len() > 1, |el| {
                el.child(self.render_documents_picker(project, shown, cx))
            })
            .child(self.render_documents_place(&project.id, shown, cx));
        if let Some(note) = shown.note() {
            column = column.child(documents_note(note, cx));
        }
        match &shown.found {
            None => column = column.child(documents_loading(cx)),
            Some(Ok(rows)) if !rows.is_empty() => {
                column = column.child(self.render_documents_rows(&project.id, shown, rows, cx));
            }
            Some(_) => {}
        }
        column.into_any_element()
    }

    /// Which of the project's folders, when it has more than one.
    fn render_documents_picker(
        &self,
        project: &Project,
        shown: &Documents,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let (fg, secondary) = (cx.theme().foreground, style::secondary_text(cx));
        let (hover, selected) = (style::hover_fill(cx), style::primary_opacity(cx, 0.14));
        let home = files::home_dir();
        let mut pills = h_flex().w_full().flex_wrap().gap(px(6.));
        for (n, folder) in project.folders.iter().enumerate() {
            let on = *folder == shown.folder;
            let (id, target) = (project.id.clone(), folder.clone());
            pills = pills.child(
                tipped(
                    h_flex()
                        .id(("documents-folder", n))
                        .h(px(26.))
                        .px(px(10.))
                        .rounded(px(6.))
                        .border_1()
                        .border_color(style::hairline(cx))
                        .cursor_pointer()
                        .text_size(px(style::size::DETAIL))
                        .text_color(if on { fg } else { secondary })
                        .when(on, |el| el.bg(selected))
                        .when(!on, |el| el.hover(move |s| s.bg(hover)))
                        .child(folder_name(folder)),
                    format!(
                        "Show {}'s documents\n{}",
                        folder_name(folder),
                        abbreviate_home(folder, &home)
                    ),
                )
                .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.show_documents(&id, target.clone(), None, cx);
                })),
            );
        }
        pills.into_any_element()
    }

    /// The folder listed, with the way up to the one it's in. None at the
    /// project's own folder, which is as far up as it goes.
    fn render_documents_place(
        &self,
        project_id: &str,
        shown: &Documents,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let inside = shown.inside();
        let path = abbreviate_home(&path_of(&shown.folder, inside), &files::home_dir());
        let up = inside.split_last().map(|(_, above)| {
            let name = above
                .last()
                .cloned()
                .unwrap_or_else(|| folder_name(&shown.folder));
            let (id, folder, above) = (project_id.to_owned(), shown.folder.clone(), above.to_vec());
            icon_button(
                "documents-up",
                "arrow.up",
                &format!("Up to {name}"),
                cx,
                cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.show_documents(&id, folder.clone(), Some(above.clone()), cx);
                }),
            )
        });
        h_flex()
            .w_full()
            .h(px(20.))
            .gap(px(6.))
            .children(up)
            .child(
                tipped_as(
                    div()
                        .id("documents-path")
                        .min_w_0()
                        .truncate()
                        .text_size(px(style::size::DETAIL))
                        .text_color(style::secondary_text(cx)),
                    path.clone(),
                    Role::GenericContainer,
                )
                .child(path),
            )
            .into_any_element()
    }

    /// The folders and files, only those on screen drawn: a vault of notes
    /// holds thousands.
    fn render_documents_rows(
        &self,
        project_id: &str,
        shown: &Documents,
        rows: &[FolderEntry],
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let id = project_id.to_owned();
        let list = uniform_list(
            "documents-rows",
            rows.len(),
            cx.processor(move |this, range: std::ops::Range<usize>, _, cx| {
                let shown = this.projects.documents.get(&id);
                let Some((shown, Ok(rows))) = shown.and_then(|d| Some((d, d.found.as_ref()?)))
                else {
                    return Vec::new();
                };
                range
                    .filter_map(|n| rows.get(n).map(|entry| (n, entry)))
                    .map(|(n, entry)| this.render_document_row(&id, shown, n, entry, cx))
                    .collect()
            }),
        )
        .track_scroll(&shown.scroll)
        .size_full();
        div()
            .w_full()
            .flex_1()
            .min_h_0()
            .child(list)
            .into_any_element()
    }

    fn render_document_row(
        &self,
        project_id: &str,
        shown: &Documents,
        index: usize,
        entry: &FolderEntry,
        cx: &Context<Self>,
    ) -> AnyElement {
        let (hover, selected) = (style::hover_fill(cx), style::primary_opacity(cx, 0.14));
        let showing = !entry.is_folder
            && self
                .dock
                .read(cx)
                .is_showing(&file_panel_on(&entry.path, None));
        // Where a folder's row goes is settled as it's drawn, so a press before
        // the page draws again can't add its name to the place it opened.
        let (id, target) = (project_id.to_owned(), entry.clone());
        let (folder, mut inside) = (shown.folder.clone(), shown.inside().to_vec());
        inside.push(entry.name.clone());
        tipped(
            h_flex()
                .id(("document-row", index))
                .w_full()
                .h(px(ROW_HEIGHT))
                .px(px(10.))
                .gap(px(9.))
                .rounded(px(6.))
                .cursor_pointer()
                .when(showing, |el| el.bg(selected))
                .when(!showing, |el| el.hover(move |s| s.bg(hover)))
                .child(
                    icons::symbol(if entry.is_folder {
                        "folder"
                    } else {
                        "doc.text"
                    })
                    .with_size(px(13.))
                    .flex_none()
                    .text_color(style::secondary_text(cx)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(px(style::size::LABEL))
                        .child(entry.name.clone()),
                )
                .when(entry.is_folder, |el| {
                    el.child(
                        icons::symbol("chevron.right")
                            .with_size(px(11.))
                            .flex_none()
                            .text_color(style::faint_text(cx)),
                    )
                }),
            format!("Open {}", entry.name),
        )
        .on_click(cx.listener(move |this, ev: &ClickEvent, _, cx| {
            // A double-click's second press lands on whichever row the folder
            // it opened has there.
            if ev.click_count() > 1 {
                return;
            }
            if target.is_folder {
                this.show_documents(&id, folder.clone(), Some(inside.clone()), cx);
            } else {
                this.open_document(&target.path, cx);
            }
        }))
        .into_any_element()
    }

    /// The Documents page in the dump, for the specs.
    #[cfg(feature = "automation")]
    pub(crate) fn project_documents_dump(&self, project: &Project) -> serde_json::Value {
        let Some(shown) = self.projects.documents.get(&project.id) else {
            return serde_json::json!({
                "note": project.folders.is_empty().then_some(NO_FOLDERS),
            });
        };
        let rows = shown.found.iter().flatten().flatten();
        serde_json::json!({
            "folder": shown.folder,
            "path": path_of(&shown.folder, shown.inside()),
            "rows": rows
                .map(|e| if e.is_folder { format!("{}/", e.name) } else { e.name.clone() })
                .collect::<Vec<_>>(),
            "note": shown.note(),
            "reading": shown.reading.is_some(),
        })
    }
}

/// The page's column and heading, which everything else goes under.
fn documents_column(project: &Project, cx: &App) -> Div {
    v_flex()
        .size_full()
        .max_w(px(1040.))
        .mx_auto()
        .px(px(28.))
        .pt(px(22.))
        .gap(px(14.))
        .child(subview_header(project, "Documents", cx))
}

fn documents_note(words: &'static str, cx: &App) -> Div {
    div()
        .text_size(px(style::size::LABEL))
        .text_color(style::faint_text(cx))
        .child(words)
}

fn documents_loading(cx: &App) -> Div {
    let secondary = style::secondary_text(cx);
    h_flex()
        .gap(px(8.))
        .text_size(px(style::size::LABEL))
        .text_color(secondary)
        .child(
            Spinner::new()
                .icon(gpui_kit::assets::IconName::LoaderCircle)
                .color(secondary)
                .with_size(px(14.)),
        )
        .child("Loading documents…")
}
