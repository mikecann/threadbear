// Other people's plugins on the Plugins page (the rules and the words: core's
// plugins_listed.rs): the newest under the box, all of them behind See all,
// and fetching one so its page can be turned on from. There only once the
// runner has a list to show.
use super::{look, quiet_link};
use crate::app::Threadbear;
use crate::call;
use crate::push_button::PushButton;
use crate::sidebar::{icon, tipped};
use crate::spinner::Spinner;
use crate::style::{self, px};
use gpui_kit::component::{h_flex, v_flex, Sizable as _, StyledExt as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::json;
use threadbear_core::plugins_find;
use threadbear_core::plugins_listed::{self as rules, Card, Directory};
use threadbear_core::plugins_page::{Pick, Shared, Tile};

const ALL_TIP: &str = "See every plugin other people share, newest first";
const BACK_TIP: &str = "Go back to where you found it";
const OWNER_TIP: &str = "See who they are on GitHub";
const FILES_TIP: &str = "See its files and read about it on GitHub";

/// What it holds (`PluginsState::others`).
#[derive(Default)]
pub(super) struct Others {
    pub(super) directory: Directory,
    /// See all is what's up while no plugin's picked.
    pub(super) all: bool,
    /// One a link named that the list as last heard hasn't got.
    pub(super) wanted: Option<Wanted>,
    /// Turn on was pressed on one that hadn't been fetched, so its sheet comes
    /// up once it has.
    pub(super) asks: Option<String>,
    /// Counts the asks, so an older answer never replaces a newer one.
    asked: u64,
}

/// The page while it's asked for, and then why there isn't one.
pub(super) struct Wanted {
    pub(super) id: String,
    pub(super) missing: Option<String>,
}

impl Threadbear {
    /// On opening the page, and once one of them's been added or removed.
    pub(super) fn load_directory(&mut self, cx: &mut Context<Self>) {
        let others = &mut self.plugins_page.others;
        others.asked += 1;
        let asked = others.asked;
        // So the runner asks for the list again if it isn't in the one it has.
        let params = match &others.wanted {
            Some(w) => json!({ "want": w.id }),
            None => json!({}),
        };
        let client = self.client.clone();
        cx.spawn(async move |this, cx| {
            let answer = call(client, "plugins.directory", params).await;
            this.update(cx, |this, cx| {
                let others = &mut this.plugins_page.others;
                if others.asked != asked {
                    return;
                }
                // An older runner has none, and with no connection what's shown stays.
                if let Ok(answer) = &answer {
                    others.directory.set(answer);
                }
                this.settle_wanted(answer.err().map(|e| e.message), cx);
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// One a link named: the page says it's being looked for till the runner
    /// has asked for the list again.
    pub(super) fn want_listed(&mut self, id: String, cx: &mut Context<Self>) {
        self.plugins_page.others.wanted = Some(Wanted { id, missing: None });
        self.load_directory(cx);
    }

    /// The list's here, or why it isn't: the page of the one a link named, or
    /// why there's none.
    fn settle_wanted(&mut self, failed: Option<String>, cx: &mut Context<Self>) {
        let state = &mut self.plugins_page;
        let directory = &state.others.directory;
        let Some(wanted) = &mut state.others.wanted else {
            return;
        };
        if let Some(pick) = directory.linked(&wanted.id, &state.list) {
            state.pick(Some(pick));
        } else {
            wanted.missing = Some(match failed {
                Some(why) => rules::cant_look(&wanted.id, &why),
                None => directory.missing(&wanted.id),
            });
        }
        cx.notify();
    }

    /// Has the runner fetch one, which runs nothing, to say what's in its files.
    pub(super) fn look_at_listed(&mut self, id: &str, cx: &mut Context<Self>) {
        if !self.plugins_page.others.directory.look(id) {
            return;
        }
        cx.notify();
        let (client, id) = (self.client.clone(), id.to_owned());
        cx.spawn(async move |this, cx| {
            let answer = call(client, "plugins.look", json!({ "listing": id })).await;
            this.update(cx, |this, cx| {
                let answer = answer.as_ref().map_err(|e| e.message.clone());
                this.plugins_page.others.directory.looked(&id, answer);
                this.ask_for_fetched(&id, cx);
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Turn on was pressed before this one was fetched, and it's here: its
    /// sheet, if its page is still what's up. One that couldn't be had says so
    /// on its page.
    fn ask_for_fetched(&mut self, id: &str, cx: &mut Context<Self>) {
        let state = &mut self.plugins_page;
        let pressed = state.others.asks.take_if(|asks| asks == id).is_some();
        let pick = Pick::Listed(id.to_owned());
        let can = state.others.directory.request(id).is_ok();
        if !pressed || !can || state.picked.as_ref() != Some(&pick) || !self.plugins_page_showing()
        {
            return;
        }
        let (me, window) = (cx.entity().downgrade(), self.main_window);
        // Not from inside this update: the window's comes back to this entity.
        cx.defer(move |cx| {
            window
                .update(cx, |_, window, cx| {
                    me.update(cx, |this, cx| this.press_plugin_button(pick, window, cx))
                        .ok();
                })
                .ok();
        });
    }

    pub(super) fn show_all_listed(&mut self, all: bool, cx: &mut Context<Self>) {
        self.plugins_page.others.all = all;
        self.pick_plugin(None, cx);
        self.plugins_page.home_scroll.set_offset(Point::default());
    }

    #[cfg(feature = "automation")]
    pub(super) fn others_dump(&self) -> serde_json::Value {
        let others = &self.plugins_page.others;
        let of = |c: &Card| json!({ "name": c.name, "line": c.line, "kind": c.kind, "by": c.by });
        let cards = |most: usize| {
            (others.directory.cards(most).iter())
                .map(of)
                .collect::<Vec<_>>()
        };
        json!({
            "newest": cards(rules::NEWEST),
            "all": (others.all && self.plugins_page.picked.is_none()).then(|| cards(rules::LISTED)),
            "problem": others.directory.problem(),
            "wanted": others.wanted.as_ref().map(|w| json!({ "id": w.id, "missing": w.missing })),
        })
    }

    // --------------------------------------------------------- the drawing

    /// Under the box and what it found. `said`: that they're yours to check is
    /// up already, over the ones it found.
    pub(super) fn render_newest(&self, said: bool, cx: &mut Context<Self>) -> Option<AnyElement> {
        let directory = &self.plugins_page.others.directory;
        if let Some(why) = directory.problem() {
            let line = look::quiet(cx).child(why.to_owned());
            return Some(line.into_any_element());
        }
        let cards = directory.cards(rules::NEWEST);
        if cards.is_empty() {
            return None;
        }
        let all = (directory.count() > cards.len()).then(|| {
            PushButton::new("plugins-listed-all", "See all", ALL_TIP)
                .small()
                .render(
                    cx,
                    cx.listener(|this, _: &ClickEvent, _, cx| this.show_all_listed(true, cx)),
                )
        });
        let heading = v_flex()
            .w_full()
            .pt(px(14.))
            .gap(px(2.))
            .child(
                h_flex()
                    .w_full()
                    .gap(px(10.))
                    .items_center()
                    .child(look::heading(rules::NEW).flex_1().min_w_0().pb(px(0.)))
                    .children(all),
            )
            .when(!said, |s| s.child(look::quiet(cx).child(rules::UNCHECKED)));
        Some(
            v_flex()
                .w_full()
                .gap(px(10.))
                .child(heading)
                .child(
                    div()
                        .w_full()
                        .flex()
                        .flex_wrap()
                        .items_stretch()
                        .gap(px(14.))
                        .children(cards.into_iter().map(|c| render_card(c, cx))),
                )
                .into_any_element(),
        )
    }

    /// All of them, a row each, newest first.
    pub(super) fn render_all_listed(&self, cx: &mut Context<Self>) -> AnyElement {
        let directory = &self.plugins_page.others.directory;
        let cards = directory.cards(rules::LISTED).into_iter();
        let rows: Vec<AnyElement> = cards
            .map(|c| found_row(c.pick, &c.tile, c.name, Some(c.by), c.line, c.kind, cx))
            .collect();
        v_flex()
            .w_full()
            .gap(px(8.))
            .child(self.render_back(plugins_find::ROW, cx))
            .child(super::centred(super::page_title(rules::ALL.to_owned())))
            .child(super::centred(
                look::quiet(cx)
                    .pb(px(14.))
                    .text_center()
                    .child(rules::UNCHECKED),
            ))
            .children(rows)
            .children(rules::more(directory.count()).map(|s| look::quiet(cx).child(s)))
            .into_any_element()
    }

    /// While one a link named is being looked for, and if it isn't there.
    pub(super) fn render_wanted(&self, cx: &mut Context<Self>) -> AnyElement {
        let Some(wanted) = &self.plugins_page.others.wanted else {
            return div().into_any_element();
        };
        let said = match &wanted.missing {
            Some(why) => look::problem_line(why, cx),
            None => h_flex()
                .gap(px(8.))
                .items_center()
                .child(
                    Spinner::new()
                        .color(style::secondary_text(cx))
                        .with_size(px(14.)),
                )
                .child(look::quiet(cx).child(format!("Looking for {} on the list", wanted.id)))
                .into_any_element(),
        };
        v_flex()
            .w_full()
            .gap(px(40.))
            .child(self.render_back(plugins_find::ROW, cx))
            .child(super::centred(said))
            .into_any_element()
    }

    /// At the top of a page that isn't in the list on the left.
    pub(super) fn render_back(&self, to: &'static str, cx: &mut Context<Self>) -> AnyElement {
        // From one of them, to whichever of the two it was opened from.
        let all = self.plugins_page.others.all && self.plugins_page.picked.is_some();
        let (ink, fg) = (style::secondary_text(cx), style::label_text(cx));
        h_flex()
            .w_full()
            .child(
                tipped!(
                    h_flex()
                        .flex_none()
                        .gap(px(5.))
                        .items_center()
                        .text_size(px(style::size::LABEL))
                        .line_height(px(18.))
                        .text_color(ink)
                        .hover(move |s| s.text_color(fg)),
                    "plugins-back",
                    BACK_TIP
                )
                .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.show_all_listed(all, cx);
                }))
                .child(icon("chevron.left", 11., ink))
                .child(if all { rules::ALL } else { to }),
            )
            .into_any_element()
    }
}

/// "Shared by northwind-labs", under what one's for.
pub(super) fn render_owner(shared: &Shared, cx: &App) -> AnyElement {
    let url = shared.owner_url.clone();
    h_flex()
        .pt(px(4.))
        .gap(px(4.))
        .text_size(px(style::size::LABEL))
        .line_height(px(18.))
        .text_color(style::secondary_text(cx))
        .child("Shared by")
        .child(
            quiet_link("plugin-owner", OWNER_TIP, false, cx)
                .on_click(move |_, _, cx| crate::open_gate::open_web_page(&url, cx))
                .flex_shrink(1.)
                .min_w_0()
                .child(div().min_w_0().child(shared.by.clone())),
        )
        .into_any_element()
}

/// "From github.com/northwind-labs/page-weight", at the foot. The repo is always
/// all there, over as many lines as it takes: a title can copy somebody else's,
/// and it can't.
pub(super) fn render_source(shared: &Shared, version: Option<&String>, cx: &App) -> AnyElement {
    let url = shared.url.clone();
    h_flex()
        .w_full()
        .min_w_0()
        .gap(px(4.))
        .items_start()
        .child(div().flex_none().child("From"))
        .child(
            quiet_link("plugin-files", FILES_TIP, false, cx)
                .on_click(move |_, _, cx| crate::open_gate::open_web_page(&url, cx))
                .flex_shrink(1.)
                .min_w_0()
                .child(div().min_w_0().child(shared.at.clone())),
        )
        .children(version.map(|v| div().flex_none().child(format!("\u{00B7} {v}"))))
        .into_any_element()
}

/// One you can open, in a box of its own. `by` is who shares one that isn't
/// yours, and `end` is what's said at the end of it.
pub(super) fn found_row(
    pick: Pick,
    tile: &Tile,
    name: String,
    by: Option<String>,
    line: String,
    end: &'static str,
    cx: &mut Context<Threadbear>,
) -> AnyElement {
    let hover = style::secondary_text(cx).opacity(0.5);
    tipped!(
        h_flex()
            .w_full()
            .px(px(14.))
            .py(px(12.))
            .gap(px(14.))
            .items_center()
            .rounded(px(12.))
            .bg(style::card_background(cx))
            .border_1()
            .border_color(style::card_border(cx))
            .hover(move |s| s.border_color(hover)),
        SharedString::from(format!("plugins-found-{pick:?}")),
        format!("See what {name} does")
    )
    .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
        this.pick_plugin(Some(pick.clone()), cx);
    }))
    .child(look::tile(tile, 40.))
    .child(
        v_flex()
            .flex_1()
            .min_w_0()
            .child(
                // Who it's by goes under a long name, as that can copy
                // somebody else's.
                h_flex()
                    .w_full()
                    .flex_wrap()
                    .gap_x(px(5.))
                    .items_baseline()
                    .child(
                        div()
                            .min_w_0()
                            .max_w_full()
                            .truncate()
                            .text_size(px(14.))
                            .line_height(px(20.))
                            .font_semibold()
                            .child(name),
                    )
                    .children(by.map(|by| look::quiet(cx).max_w_full().child(format!("by {by}")))),
            )
            .child(look::quiet(cx).truncate().child(line)),
    )
    .child(look::quiet(cx).flex_none().child(end))
    .child(icon("chevron.right", 12., style::secondary_text(cx)))
    .into_any_element()
}

/// One of the newest: a bit of what it looks like, then what it is.
fn render_card(card: Card, cx: &mut Context<Threadbear>) -> AnyElement {
    let ink = style::secondary_text(cx);
    let hover = ink.opacity(0.5);
    let pick = card.pick;
    let name = format!("plugins-card-{}", pick_id(&pick));
    tipped!(
        v_flex()
            // Three to a line, and fewer on a narrow page.
            .w(relative(0.317))
            .min_w(px(176.))
            .rounded(px(12.))
            .overflow_hidden()
            .bg(style::card_background(cx))
            .border_1()
            .border_color(style::card_border(cx))
            .hover(move |s| s.border_color(hover)),
        SharedString::from(name),
        format!("See what {} does", card.name)
    )
    .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
        this.pick_plugin(Some(pick.clone()), cx);
    }))
    .child(look::peek(card.sketch.as_ref(), &card.tile, cx))
    .child(
        h_flex()
            .w_full()
            .flex_1()
            .items_start()
            .gap(px(11.))
            .px(px(12.))
            .pt(px(12.))
            .pb(px(13.))
            .child(look::tile(&card.tile, 30.))
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .child(
                        div()
                            .truncate()
                            .text_size(px(14.))
                            .line_height(px(19.))
                            .font_semibold()
                            .child(card.name),
                    )
                    .child(
                        (look::quiet(cx)
                            .min_w_0()
                            .line_clamp(2)
                            .overflow_hidden()
                            .text_ellipsis())
                        .child(card.line),
                    )
                    .child(
                        h_flex()
                            .pt(px(6.))
                            .gap(px(6.))
                            .items_start()
                            .text_size(px(style::size::SMALL))
                            .line_height(px(15.))
                            .text_color(ink)
                            .child(
                                div()
                                    .flex_none()
                                    .pt(px(2.))
                                    .child(icon(card.icon, 11., ink)),
                            )
                            // All of it, however long the owner's name is.
                            .child(
                                div()
                                    .min_w_0()
                                    .child(format!("{} \u{00B7} {}", card.kind, card.by)),
                            ),
                    ),
            ),
    )
    .into_any_element()
}

fn pick_id(pick: &Pick) -> &str {
    match pick {
        Pick::Listed(id) | Pick::Installed(id) | Pick::Suggested(id) => id,
    }
}
