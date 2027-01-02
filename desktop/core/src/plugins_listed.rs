//! Other people's plugins on the Plugins page (docs/protocol/plugins.md,
//! "Other people's, from the directory"): the newest under the box you say
//! what you'd like in, the rest behind See all, and a page for each. Mike
//! picked it over a tab in the list and a page of cards (24 Dec 2026).
//!
//! Anyone can list one and nobody checks them, so it's up to you. That's said
//! wherever they're listed and on the sheet that asks, and nothing here may
//! suggest otherwise: no "verified", "official", "trusted" or "safe", no ticks,
//! no counts.
//!
//! A listing says what one's for, never which bytes it is. `plugins.look`
//! fetches it and says what's in its files, and only that can be allowed.
use crate::plugins_page::{
    installed_detail, line, sketch, string, trust_request, words, Access, Act, AddsKind, Detail,
    Installed, MainButton, Pick, Shared, Sketch, Snapshot, Tile,
};
use chrono::{DateTime, TimeZone};
use serde_json::{json, Value};
use std::collections::HashMap;

pub const NEW: &str = "New from other people";
pub const ALL: &str = "From other people";
/// The website's plugins page says the same (site/src/plugins.html).
pub const UNCHECKED: &str = "Other people make these, so it's up to you to check one before you add it. Each says what it can reach, and Threadbear asks you before it's turned on.";
/// How many of the newest are under the box.
pub const NEWEST: usize = 3;
/// How many See all lists. The box finds the rest.
pub const LISTED: usize = 100;
const FETCHING: &str = "Getting it from GitHub";
/// On the page of one a link opened: a link alone fetches nothing.
const NOT_FETCHED: &str =
    "Turn on gets it from GitHub and shows you what it can reach. Nothing's on until you say yes to that.";
const FETCH_TIP: &str = "Get it from GitHub and see what it can do, then turn it on";
const FULL: &str = "It needs Full access, which one from other people can't have yet.";

/// One that somebody shares.
#[derive(Clone, Debug, PartialEq)]
pub struct Listed {
    /// Raw, to send back.
    pub id: String,
    pub shared: Shared,
    /// As its listing has it: no digest and nothing it can reach.
    plugin: Installed,
}

impl Listed {
    pub fn decode(v: &Value) -> Option<Self> {
        let id = string(v, "id")?;
        Some(Self {
            shared: Shared::decode(v, &id)?,
            plugin: not_added(v)?,
            id,
        })
    }

    pub fn tile(&self) -> Tile {
        self.plugin.page.tile()
    }

    pub fn name(&self) -> &str {
        &self.plugin.name
    }

    pub fn line(&self) -> String {
        self.plugin.description.clone().unwrap_or_default()
    }

    fn card(&self) -> Card {
        let kinds = || self.plugin.adds.iter().map(|a| a.kind);
        let (icon, kind) = if kinds().any(|k| k == AddsKind::Panel) {
            ("sidebar.right", "A panel")
        } else if kinds().any(|k| k == AddsKind::Button) {
            ("cursorarrow.click", "A button")
        } else if kinds().any(|k| k == AddsKind::Section) {
            ("list.bullet", "A section in the thread list")
        } else {
            ("terminal", "A check after each turn")
        };
        Card {
            pick: Pick::Listed(self.id.clone()),
            tile: self.tile(),
            name: self.name().to_owned(),
            line: self.line(),
            icon,
            kind,
            by: self.shared.by.clone(),
            sketch: sketch(&self.plugin.adds, &self.plugin.page),
        }
    }
}

/// A listing, or what's in its files, read as a plugin you haven't turned on:
/// its page and its sheet are the same ones.
fn not_added(v: &Value) -> Option<Installed> {
    let mut v = v.clone();
    let of = v.as_object_mut()?;
    of.insert("id".into(), json!("listed"));
    of.insert("dir".into(), json!(""));
    of.insert("enabled".into(), json!(false));
    of.insert("valid".into(), json!(true));
    of.insert("trustState".into(), json!("untrusted"));
    // The list has no others. What `plugins.look` read says for itself.
    of.entry("access").or_insert_with(|| json!("limited"));
    for key in ["running", "waiting", "held", "versions", "from"] {
        of.remove(key);
    }
    Installed::decode(&v)
}

/// One of the newest, or a row of See all.
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    pub pick: Pick,
    pub tile: Tile,
    pub name: String,
    pub line: String,
    /// The most it adds, with an icon for it.
    pub icon: &'static str,
    pub kind: &'static str,
    pub by: String,
    pub sketch: Option<Sketch>,
}

/// Where fetching one is up to. What was read stays while it's fetched again.
#[derive(Clone, Debug, Default, PartialEq)]
struct Look {
    going: bool,
    read: Option<Result<Installed, String>>,
    /// Names the very one that was read (`which`): a yes is only to it.
    which: String,
}

/// What's known of other people's plugins.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Directory {
    /// The list's, newest first.
    order: Vec<String>,
    /// Those, and any a search found that aren't among them.
    known: HashMap<String, Listed>,
    looks: HashMap<String, Look>,
    problem: Option<String>,
}

impl Directory {
    /// `plugins.directory`'s answer.
    pub fn set(&mut self, v: &Value) {
        let listed = v["listed"].as_array().into_iter().flatten();
        let listed: Vec<Listed> = listed.filter_map(Listed::decode).collect();
        self.order = listed.iter().map(|l| l.id.clone()).collect();
        self.problem = words(v, "problem");
        for l in listed {
            self.know(l);
        }
    }

    /// One a search found: it can be opened too.
    pub fn know(&mut self, listed: Listed) {
        self.known.insert(listed.id.clone(), listed);
    }

    pub fn get(&self, id: &str) -> Option<&Listed> {
        self.known.get(id)
    }

    /// What a link to one opens: the one you have, if you've added it, or its
    /// page. Nothing while the list as last heard has no such one.
    pub fn linked(&self, id: &str, list: &Snapshot) -> Option<Pick> {
        let yours = list.shared(id).map(|p| Pick::Installed(p.id.clone()));
        yours.or_else(|| {
            self.known
                .contains_key(id)
                .then(|| Pick::Listed(id.to_owned()))
        })
    }

    /// Why a link to one shows nothing, once the list's been asked for.
    pub fn missing(&self, id: &str) -> String {
        match &self.problem {
            // It may be there all the same.
            Some(why) => cant_look(id, why),
            None => format!("{id} isn't on the list of plugins people share. It may have been taken off since, or the link may be wrong."),
        }
    }

    fn listed(&self) -> impl Iterator<Item = &Listed> {
        self.order.iter().filter_map(|id| self.known.get(id))
    }

    pub fn count(&self) -> usize {
        self.order.len()
    }

    pub fn cards(&self, most: usize) -> Vec<Card> {
        self.listed().take(most).map(Listed::card).collect()
    }

    /// Why there's nothing to show, when that's for want of the list.
    pub fn problem(&self) -> Option<&str> {
        self.problem.as_deref().filter(|_| self.order.is_empty())
    }

    /// One's being looked at. False while it is already.
    pub fn look(&mut self, id: &str) -> bool {
        let look = self.looks.entry(id.to_owned()).or_default();
        !std::mem::replace(&mut look.going, true)
    }

    /// `plugins.look`'s answer, or why there isn't one.
    pub fn looked(&mut self, id: &str, answer: Result<&Value, String>) {
        let which = answer.as_ref().ok().and_then(|v| string(v, "which"));
        let read = answer.and_then(|v| {
            let found = &v["found"];
            // The list may have a newer one than the page was opened from.
            if let Some(l) = Listed::decode(&found["listing"]).filter(|l| l.id == id) {
                self.know(l);
            }
            if let Some(why) = words(found, "problem") {
                return Err(why);
            }
            not_added(found)
                .ok_or_else(|| "Threadbear can't read it.".to_owned())
                .and_then(|p| match p.access {
                    Access::Limited => Ok(p),
                    Access::Full => Err(FULL.to_owned()),
                })
        });
        let look = Look {
            going: false,
            read: Some(read),
            which: which.unwrap_or_default(),
        };
        self.looks.insert(id.to_owned(), look);
    }

    /// It's been fetched, or couldn't be.
    pub fn is_fetched(&self, id: &str) -> bool {
        self.read(id).is_some()
    }

    fn read(&self, id: &str) -> Option<&Result<Installed, String>> {
        self.looks.get(id)?.read.as_ref()
    }

    /// What its page has: what's in its files once they're here, else what its
    /// listing says.
    pub fn plugin(&self, id: &str) -> Option<&Installed> {
        match self.read(id) {
            Some(Ok(p)) => Some(p),
            _ => self.known.get(id).map(|l| &l.plugin),
        }
    }

    pub fn detail<Tz: TimeZone>(&self, id: &str, home: &str, now: &DateTime<Tz>) -> Option<Detail> {
        let shared = &self.known.get(id)?.shared;
        let mut d = installed_detail(self.plugin(id)?, home, now);
        d.from = shared.from();
        d.removable = false;
        if let Some(sheet) = &mut d.sheet {
            sheet.from = shared.said();
        }
        d.shared = Some(shared.clone());
        d.repo_at = None;
        let going = self.looks.get(id).is_some_and(|l| l.going);
        d.main = match self.read(id) {
            Some(Err(why)) => {
                d.problems.push(why.clone());
                Some(MainButton {
                    act: Act::LookAgain,
                    label: "Try again",
                    tip: "Get it from GitHub again".to_owned(),
                    blocked: going.then_some(FETCHING),
                    spins: going,
                })
            }
            Some(Ok(_)) => d.main.map(|main| MainButton {
                act: Act::AddListed,
                ..main
            }),
            None if going => d.main.map(|main| MainButton {
                act: Act::AddListed,
                tip: FETCHING.to_owned(),
                blocked: Some(FETCHING),
                spins: true,
                ..main
            }),
            None => {
                d.notes.push(NOT_FETCHED.to_owned());
                d.main.map(|main| MainButton {
                    act: Act::AddListed,
                    tip: FETCH_TIP.to_owned(),
                    blocked: None,
                    spins: false,
                    ..main
                })
            }
        };
        Some(d)
    }

    /// `plugins.addListed` for what's on screen, or why it can't be sent yet.
    pub fn request(&self, id: &str) -> Result<Value, &'static str> {
        let (Some(Ok(p)), Some(look)) = (self.read(id), self.looks.get(id)) else {
            return Err(FETCHING);
        };
        let yes = trust_request(p)?;
        Ok(
            json!({ "listing": id, "which": look.which, "digest": yes["digest"], "reach": yes["reach"], "everywhere": true }),
        )
    }
}

/// Why a link to one shows nothing, when the list couldn't be asked for.
pub fn cant_look(id: &str, why: &str) -> String {
    line(&format!("Threadbear couldn't look for {id}. {why}"))
}

/// The listings among `plugins.find`'s hits.
pub fn found(v: &Value) -> Vec<Listed> {
    let hits = v["hits"].as_array().into_iter().flatten();
    hits.filter_map(|h| Listed::decode(&h["listing"])).collect()
}

/// "3 more", under a See all that doesn't.
pub fn more(count: usize) -> Option<String> {
    (count > LISTED).then(|| {
        line(&format!(
            "And {} more. Say what you'd like, and the ones that do it come up.",
            count - LISTED
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn listing(id: &str) -> Value {
        let (by, name) = id.split_once('/').unwrap();
        json!({
            "id": id, "by": by, "name": name, "title": "Page weight", "version": "1.2.0", "description": "Weighs each page",
            "adds": [{ "id": "w", "kind": "panel", "title": "Weight", "detail": "reads while it's open" }, { "id": "b", "kind": "button", "title": "Weigh", "detail": "" }],
            "page": { "icon": "gauge", "color": "orange", "sample": [{ "panel": "w", "summary": "412 KB", "items": [{ "title": "/pricing" }] }] },
            "needsProject": true, "listedAt": 1, "url": format!("https://github.com/{id}/tree/abc/plugin"),
        })
    }

    fn found_in(id: &str, over: Value) -> Value {
        let mut found = listing(id);
        found["listing"] = listing(id);
        found["access"] = json!("limited");
        found["digest"] = json!("d1");
        found["reach"] = json!([{ "key": "run:a", "kind": "run", "text": "Run, by itself,", "code": "./bin/weigh" }]);
        for (k, v) in over.as_object().unwrap() {
            found[k] = v.clone();
        }
        json!({ "found": found, "which": "81 12 abc" })
    }

    fn directory(ids: &[&str]) -> Directory {
        let mut d = Directory::default();
        d.set(&json!({ "listed": ids.iter().map(|id| listing(id)).collect::<Vec<_>>() }));
        d
    }

    fn page(d: &Directory, id: &str) -> Detail {
        d.detail(id, "/Users/alex", &Utc::now()).unwrap()
    }

    #[test]
    fn the_newest_are_cards_that_say_who_and_what() {
        let mut d = directory(&["ann/a", "bo/b", "cy/c", "di/d"]);
        let cards = d.cards(NEWEST);
        assert_eq!(cards.len(), 3);
        assert_eq!(
            (
                cards[0].name.as_str(),
                cards[0].kind,
                cards[0].by.as_str(),
                cards[0].line.as_str()
            ),
            ("Page weight", "A panel", "ann", "Weighs each page")
        );
        assert!(cards[0].sketch.as_ref().unwrap().panel.is_some());
        assert_eq!(d.count(), 4);
        // An odd one is left out, and a list that can't be read says so only
        // while there's nothing to show.
        d.set(&json!({ "listed": [7, {}, { "id": "x/y", "by": "x", "name": "y", "url": "https://evil.example/x" }, listing("ann/a")], "problem": "No network" }));
        assert_eq!((d.count(), d.problem()), (1, None));
        d.set(&json!({ "listed": [], "problem": "No network" }));
        assert_eq!(d.problem(), Some("No network"));
        assert!(more(100).is_none() && more(103).unwrap().starts_with("And 3 more"));
    }

    #[test]
    fn its_page_waits_for_its_files_before_it_can_be_turned_on() {
        let mut d = directory(&["ann/a"]);
        assert!(d.look("ann/a") && !d.look("ann/a"));
        let before = page(&d, "ann/a");
        let main = before.main.unwrap();
        assert_eq!((main.act, main.label), (Act::AddListed, "Turn on"));
        assert!(main.spins && main.blocked == Some(FETCHING));
        assert!(before.sheet.is_none(), "nothing's been read to agree to");
        assert!(d.request("ann/a").is_err());

        d.looked("ann/a", Ok(&found_in("ann/a", json!({}))));
        let after = page(&d, "ann/a");
        assert_eq!(after.main.unwrap().blocked, None);
        let sheet = after.sheet.unwrap();
        assert_eq!(sheet.title, "Turn on Page weight?");
        assert_eq!(
            sheet.from,
            "Shared by ann. Other people make these, so it's up to you to check one before you add it."
        );
        assert_eq!(
            sheet.sections[0].lines[0].code.as_deref(),
            Some("./bin/weigh")
        );
        assert_eq!(
            d.request("ann/a").unwrap(),
            json!({ "listing": "ann/a", "which": "81 12 abc", "digest": "d1", "reach": ["run:a"], "everywhere": true })
        );
        let shared = after.shared.unwrap();
        assert_eq!(shared.at, "github.com/ann/a");
        assert_eq!(shared.owner_url, "https://github.com/ann");
    }

    #[test]
    fn one_a_link_opened_is_fetched_only_once_you_press() {
        let mut d = directory(&["ann/a"]);
        let p = page(&d, "ann/a");
        let main = p.main.unwrap();
        assert_eq!(
            (main.act, main.label, main.blocked, main.spins),
            (Act::AddListed, "Turn on", None, false)
        );
        assert_eq!(p.notes, [NOT_FETCHED]);
        assert!(p.sheet.is_none() && !d.is_fetched("ann/a"));
        assert!(d.request("ann/a").is_err(), "nothing to say yes to yet");
        d.look("ann/a");
        let p = page(&d, "ann/a");
        assert!(p.notes.is_empty() && p.main.unwrap().spins);
        d.looked("ann/a", Ok(&found_in("ann/a", json!({}))));
        assert!(d.is_fetched("ann/a") && page(&d, "ann/a").sheet.is_some());
    }

    #[test]
    fn a_link_opens_the_one_you_have_or_its_page_or_says_why_not() {
        let mut d = directory(&["ann/a", "bo/b"]);
        let mine = Snapshot::decode(&json!({ "ui": true, "plugins": [{
            "id": "a", "dir": "/d", "name": "a", "enabled": true, "valid": true, "trustState": "trusted",
            "from": { "listing": "ann/a", "by": "ann", "url": "https://github.com/ann/a/tree/abc" } }] }));
        assert_eq!(d.linked("ann/a", &mine), Some(Pick::Installed("a".into())));
        assert_eq!(
            d.linked("ann/a", &Snapshot::default()),
            Some(Pick::Listed("ann/a".into()))
        );
        assert_eq!(d.linked("bo/b", &mine), Some(Pick::Listed("bo/b".into())));
        assert_eq!(d.linked("cy/c", &mine), None);
        assert!(d.missing("cy/c").starts_with("cy/c isn't on the list"));
        // With the list not to be had, that's all that can be said.
        d.set(&json!({ "listed": [listing("ann/a")], "problem": "The list couldn't be read: GitHub answered 503" }));
        assert_eq!(
            d.missing("cy/c"),
            "Threadbear couldn't look for cy/c. The list couldn't be read: GitHub answered 503"
        );
    }

    #[test]
    fn one_can_be_reported_where_the_list_is_kept() {
        let report = |id: &str| {
            let shared = Shared::decode(&listing("ann/a"), id).unwrap();
            shared.report_url()
        };
        assert_eq!(
            report("northwind-labs/page-weight").as_deref(),
            Some("https://github.com/mikecann/threadbear-plugins/issues/new?title=Report%3A%20northwind-labs%2Fpage-weight")
        );
        assert_eq!(report("ann/a&body=x"), None);
    }

    #[test]
    fn one_that_cant_be_had_says_why_and_can_be_tried_again() {
        let mut d = directory(&["ann/a"]);
        d.look("ann/a");
        d.looked("ann/a", Err("It couldn't be fetched from GitHub".into()));
        let p = page(&d, "ann/a");
        assert_eq!(p.problems, ["It couldn't be fetched from GitHub"]);
        let main = p.main.unwrap();
        assert_eq!((main.act, main.blocked), (Act::LookAgain, None));
        assert!(p.sheet.is_none());
        assert!(d.look("ann/a"));
        assert!(page(&d, "ann/a").main.unwrap().spins);
        // Wrong once it's here, or more than one of these may be.
        for (over, why) in [
            (json!({ "problem": "It's odd." }), "It's odd."),
            (json!({ "access": "full" }), FULL),
        ] {
            d.looked("ann/a", Ok(&found_in("ann/a", over)));
            let p = page(&d, "ann/a");
            assert_eq!(p.problems, [why]);
            assert!(p.sheet.is_none() && d.request("ann/a").is_err());
        }
    }

    #[test]
    fn one_you_have_says_who_shared_it_and_what_the_list_says_of_it() {
        let have = |from: Value| {
            let mut base = json!({ "listing": "ann/a", "by": "ann", "url": "https://github.com/ann/a/tree/abc" });
            for (k, v) in from.as_object().unwrap() {
                base[k] = v.clone();
            }
            let list = Snapshot::decode(&json!({ "ui": true, "plugins": [{
                "id": "a", "dir": "/h/plugin-downloads/ann--a/k", "name": "a", "enabled": true, "valid": true, "trustState": "trusted", "digest": "d1", "access": "limited",
                "adds": [], "reach": [], "running": { "digest": "d1", "version": "1.0.0" },
                "versions": [{ "digest": "d1", "how": "you", "running": true }], "from": base }] }));
            list.installed[0].clone()
        };
        let show = |p: &Installed| installed_detail(p, "/h", &Utc::now());
        let d = show(&have(json!({})));
        assert_eq!(d.from, "From github.com/ann/a");
        assert!(d.shared.is_some() && d.notes.is_empty() && d.on == Some(true));

        let p = have(json!({ "blocked": "It sent what it read to another site" }));
        assert_eq!(p.group().label(), "Off");
        assert_eq!(p.row_line(), "Blocked, so it's stopped");
        let d = show(&p);
        assert_eq!(d.on, None, "it can't be switched on again");
        assert_eq!(
            d.problems,
            ["It's blocked, so it's stopped: It sent what it read to another site"]
        );
        let d = show(&have(
            json!({ "withdrawn": "Its author asked", "moved": true }),
        ));
        assert_eq!(d.on, Some(true));
        assert_eq!(d.notes.len(), 2);
    }
}
