// threadbear://plugins?listing=<owner/name> and ?ask=<text>, from the plugins
// page on the website (docs/protocol/plugins.md, "On the website"; what each
// one may say: core's thread_link.rs). A link comes from outside the app, so it
// shows the page and that's all: fetching a plugin, looking for one and having
// one made each wait for a press on the page.
use super::PluginsState;
use crate::app::Threadbear;
use crate::deep_links::LINK_WAIT;
use gpui_kit::*;
use std::time::{Duration, Instant};
use threadbear_core::thread_link::PluginsLink;

const TOO_OLD: &str = "That link is for the Plugins page, and the runner on this computer is too old for it. Update the runner, then open the link again.";
const NOT_IN: &str = "That link is for the Plugins page, which hasn't loaded, as the runner isn't answering. Open the link again once it is.";

impl PluginsState {
    /// The runner's said what it has, and it has what this link is for.
    fn takes(&self, link: &PluginsLink) -> bool {
        self.on && (self.list.find || matches!(link, PluginsLink::Listing(_)))
    }
}

impl Threadbear {
    /// The newest link wins over one that's still waiting, of either kind.
    pub(crate) fn open_plugins_link(&mut self, link: PluginsLink, cx: &mut Context<Self>) {
        self.waiting_link = None;
        self.plugins_page.link = Some((link, Instant::now()));
        cx.spawn(async move |this, cx| {
            // A little over, as `wait_for_link` has it.
            let wait = LINK_WAIT + Duration::from_millis(100);
            cx.background_executor().timer(wait).await;
            this.update(cx, |this, cx| this.try_plugins_link(cx)).ok();
        })
        .detach();
        self.try_plugins_link(cx);
    }

    /// Shows what the link's for, once the runner's said what plugins there are
    /// (macOS hands one over while the app's still starting), or says why not
    /// if it hasn't after a while.
    pub(super) fn try_plugins_link(&mut self, cx: &mut Context<Self>) {
        let state = &mut self.plugins_page;
        let loaded = state.loaded;
        let ready = |(_, since): &mut (_, Instant)| loaded || since.elapsed() >= LINK_WAIT;
        let Some((link, _)) = state.link.take_if(ready) else {
            return;
        };
        if !loaded {
            return self.show_error(NOT_IN.into(), cx);
        }
        if !state.takes(&link) {
            return self.show_error(TOO_OLD.into(), cx);
        }
        let (me, window) = (cx.entity().downgrade(), self.main_window);
        // Not from inside this update: the box needs the window, and the
        // window's update comes back to this entity.
        cx.defer(move |cx| {
            window
                .update(cx, |_, window, cx| {
                    me.update(cx, |this, cx| this.show_plugins_link(link, window, cx))
                        .ok();
                })
                .ok();
        });
    }

    fn show_plugins_link(
        &mut self,
        link: PluginsLink,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.show_plugins_page(cx);
        let state = &mut self.plugins_page;
        state.others.all = false;
        state.home_scroll.set_offset(Point::default());
        match link {
            PluginsLink::Listing(id) => {
                let pick = state.others.directory.linked(&id, &state.list);
                let known = pick.is_some();
                // Not `pick_plugin`, which has the runner fetch it.
                state.pick(pick);
                if !known {
                    self.want_listed(id, cx);
                }
            }
            PluginsLink::Ask(text) => {
                state.pick(None);
                self.put_wish(&text, window, cx);
            }
        }
        cx.notify();
    }
}
