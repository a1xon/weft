//! Text changed by hand on a website that weft does not write itself (the extension's edit mode,
//! edit.js: text a framework renders, translated strings, any page of a live website). The changes
//! of one site gather on one draft card, its prompt rewritten with each (`words::collected`), until
//! the person says done in the page: then the card starts. Its agent is a light one (Claude,
//! Sonnet, reasoning high): it organizes more than it writes. It finds where each text comes from,
//! changes it, has Gemini write the other languages in one call for all (the person's addendum on
//! i18n strings says how) and checks the whole. A draft that was started or deleted collects no
//! more: the next change makes a new one.

use super::*;
use crate::model::{Collected, CopyEdit};

/// Who does the work.
const AGENT: &str = "claude";
const MODEL: &str = "sonnet";
const EFFORT: &str = "high";

/// A change taken back: the card it is on, which one, and what it was before (none: it was new).
#[derive(Deserialize, Debug, Default)]
#[serde(default)]
pub struct Undo {
    pub card: String,
    pub item: u32,
    pub was: Option<CopyEdit>,
}

/// The library's addenda on writing translations with Gemini (the person's "agy i18n").
pub(super) fn translation_addenda(library: &[Snippet]) -> Vec<String> {
    library
        .iter()
        .filter(|s| s.kind == SnippetKind::Addendum)
        .filter(|s| {
            let t = format!("{} {}", s.title, s.text).to_lowercase();
            (t.contains("i18n") || t.contains("translat")) && (t.contains("gemini") || t.contains("agy"))
        })
        .map(|s| s.id.clone())
        .collect()
}

/// The prompt with its list of changes rewritten: words the person wrote around the old list stay.
fn rewritten(prompt: &str, old: &str, new: &str) -> String {
    if prompt.trim().is_empty() || prompt == old {
        return new.to_string();
    }
    if !old.is_empty() && prompt.contains(old) {
        return prompt.replacen(old, new, 1);
    }
    format!("{}\n\n{new}", prompt.trim_end())
}

fn squash(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Engine {
    pub(super) fn cmd_collect(&mut self, site: String, cwd: Option<String>, add: Option<CopyEdit>, undo: Option<Undo>, done: bool) -> Value {
        let site = site.trim().trim_end_matches('/').to_string();
        if site.is_empty() {
            return json!({"ok": false, "error": "which site?"});
        }
        // (the person's choices may have changed on another board since this one read them)
        self.sync_user_config();
        if let Some(c) = add {
            return self.collect_add(&site, cwd, c);
        }
        if let Some(u) = undo {
            return self.collect_undo(&site, u);
        }
        let Some(id) = self.collecting(&site) else {
            return if done {
                json!({"ok": false, "error": "no text changes are waiting"})
            } else {
                json!({"ok": true, "card": null, "count": 0})
            };
        };
        if !done {
            return self.collect_reply(&id);
        }
        let r = self.collect_reply(&id);
        if r["count"] == json!(0) {
            return json!({"ok": false, "error": format!("{id} has no text changes yet")});
        }
        let armed = self.cmd_arm(id.clone());
        if armed["ok"] == json!(false) {
            return armed;
        }
        let name = self.node(&id).map(|n| n.name.clone()).unwrap_or_default();
        self.toast("info", &format!("{id} · {name}: the text changes go"));
        self.bcast(&json!({"t": "reveal", "id": id}));
        let mut r = r;
        r["started"] = json!(true);
        r
    }

    /// The draft that collects for a site.
    fn collecting(&self, site: &str) -> Option<String> {
        self.flow.nodes.iter().find(|n| n.draft && n.collect.as_ref().is_some_and(|c| c.site == site)).map(|n| n.id.clone())
    }

    fn collect_reply(&self, id: &str) -> Value {
        let n = self.node(id);
        json!({"ok": true, "card": id, "name": n.map(|n| n.name.as_str()).unwrap_or(""),
               "count": n.and_then(|n| n.collect.as_ref()).map_or(0, |c| c.items.len())})
    }

    /// A change on the site's draft (made now when there is none). The same element changed again
    /// is one change from its first text to its last; the same change twice (a footer on every
    /// page) is one. The reply says which change it is and what it was before, to take it back.
    fn collect_add(&mut self, site: &str, cwd: Option<String>, mut c: CopyEdit) -> Value {
        c.before = squash(&c.before);
        c.after = squash(&c.after);
        if c.before == c.after {
            return json!({"ok": false, "error": "the text is as it was"});
        }
        let id = match self.collecting(site) {
            Some(id) => id,
            None => match self.collect_card(site, cwd) {
                Ok(id) => id,
                Err(e) => return json!({"ok": false, "error": e}),
            },
        };
        let mut list = self.node(&id).and_then(|n| n.collect.clone()).unwrap_or_default();
        let items = &mut list.items;
        let (item, was) = if let Some(k) = items.iter().position(|x| x.before == c.before && x.after == c.after) {
            (items[k].id, Some(items[k].clone()))
        } else if let Some(k) = items.iter().position(|x| x.selector == c.selector && x.url == c.url && x.after == c.before) {
            let was = items[k].clone();
            if was.before == c.after {
                items.remove(k);
            } else {
                items[k].after = c.after.clone();
            }
            (was.id, Some(was))
        } else {
            c.id = items.iter().map(|x| x.id).max().unwrap_or(0) + 1;
            items.push(c.clone());
            (c.id, None)
        };
        self.collect_set(&id, list);
        let mut r = self.collect_reply(&id);
        r["item"] = json!(item);
        r["was"] = json!(was);
        r
    }

    /// A change taken back from the draft, as it was before it.
    fn collect_undo(&mut self, site: &str, u: Undo) -> Value {
        let Some(mut list) = self.node(&u.card).filter(|n| n.draft).and_then(|n| n.collect.clone()).filter(|c| c.site == site) else {
            return json!({"ok": false, "error": format!("{} has the change already: it started, or it is gone", u.card)});
        };
        let items = &mut list.items;
        match (items.iter().position(|x| x.id == u.item), u.was) {
            (Some(k), Some(w)) => items[k] = w,
            (Some(k), None) => {
                items.remove(k);
            }
            (None, Some(w)) => {
                let k = items.iter().position(|x| x.id > w.id).unwrap_or(items.len());
                items.insert(k, w);
            }
            (None, None) => {}
        }
        self.collect_set(&u.card, list);
        self.collect_reply(&u.card)
    }

    /// The draft for a site's text changes: the light agent, the addenda the launch pad has on and
    /// those on writing translations with Gemini, where the page's server runs.
    fn collect_card(&mut self, site: &str, cwd: Option<String>) -> Result<String, String> {
        let agent = if self.usable_agent(AGENT) { AGENT.to_string() } else { self.pick_agent("").ok_or("no agent is set up on this board")? };
        let (model, effort) = if agent == AGENT {
            (MODEL.to_string(), EFFORT.to_string())
        } else {
            let p = &self.cfg.prefs;
            (p["model"][agent.as_str()].as_str().unwrap_or("").to_string(), p["effort"][agent.as_str()].as_str().unwrap_or("").to_string())
        };
        let mut addenda = self.chosen_addenda();
        let gemini = translation_addenda(&self.cfg.library);
        for a in &gemini {
            if !addenda.contains(a) {
                addenda.push(a.clone());
            }
        }
        let host = site.split_once("://").map_or(site, |(_, h)| h);
        let list = Collected { site: site.to_string(), items: Vec::new() };
        let mut node = json!({"agent": agent, "name": format!("texts on {host}"), "prompt": words::collected(site, &[], !gemini.is_empty()),
                              "draft": true, "addenda": addenda, "collect": list});
        self.tune_agent(&mut node, &agent, &model, &effort);
        self.place_from_browser(&mut node, cwd);
        let r = self.cmd_node_add(node, None, false);
        let id = r["id"].as_str().ok_or_else(|| r["error"].as_str().unwrap_or("no card").to_string())?.to_string();
        let name = self.node(&id).map(|n| n.name.clone()).unwrap_or_default();
        self.toast("info", &format!("{id} · {name}: collects the text changes from the browser"));
        self.bcast(&json!({"t": "reveal", "id": id}));
        Ok(id)
    }

    /// The draft's changes as they are now, its prompt with them.
    fn collect_set(&mut self, id: &str, list: Collected) {
        let gemini = translation_addenda(&self.cfg.library);
        let Some(n) = self.flow.nodes.iter_mut().find(|n| n.id == id) else { return };
        let addendum = n.addenda.iter().any(|a| gemini.contains(a));
        let old = n.collect.as_ref().map(|c| words::collected(&c.site, &c.items, addendum)).unwrap_or_default();
        let new = words::collected(&list.site, &list.items, addendum);
        n.prompt = rewritten(&n.prompt, &old, &new);
        n.collect = Some(list);
        self.flow_changed();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_changed_on_a_website_gathers_on_one_draft_until_done_then_on_a_new_one() {
        use crate::engine::tests::{add, engine};
        let mut e = engine();
        e.cfg.library = vec![
            Snippet { id: "report".into(), kind: SnippetKind::Addendum, title: String::new(), text: String::new(), default_on: true },
            Snippet { id: "gem".into(), kind: SnippetKind::Addendum, title: "agy i18n".into(), text: "i18n strings: agy, Gemini".into(), default_on: false },
        ];
        add(&mut e, "n1", "busy one", "x");
        let site = "https://rubbermetrics.com/";
        let edit = |sel: &str, before: &str, after: &str| CopyEdit {
            url: "https://rubbermetrics.com/de/".into(),
            lang: "de".into(),
            label: "h2".into(),
            selector: sel.into(),
            before: before.into(),
            after: after.into(),
            ..CopyEdit::default()
        };
        let col = |e: &mut Engine, add: Option<CopyEdit>, undo: Option<Undo>, done: bool| {
            e.cmd(None, Cmd::Collect { site: site.into(), cwd: None, add, undo, done })
        };
        assert_eq!(col(&mut e, None, None, false)["card"], Value::Null, "nothing collects yet");
        assert_eq!(col(&mut e, None, None, true)["ok"], false, "nothing to start");

        let r = col(&mut e, Some(edit("#hello", "Willkommen  zurück", "Willkommen daheim")), None, false);
        let id = r["card"].as_str().expect("a card").to_string();
        assert_eq!((r["count"].clone(), r["item"].clone(), r["was"].clone()), (json!(1), json!(1), Value::Null));
        let n = e.node(&id).unwrap().clone();
        assert!(n.draft, "it waits for done");
        assert_eq!((n.agent.as_str(), n.model.as_str(), n.effort.as_str()), ("claude", "sonnet", "high"), "a light agent");
        assert_eq!(n.addenda, vec!["report".to_string(), "gem".to_string()], "the pad's addenda and the one on Gemini");
        assert_eq!(n.name, "texts on rubbermetrics.com");
        assert!(n.prompt.contains("1. \"Willkommen zurück\" -> \"Willkommen daheim\""), "{}", n.prompt);
        assert!(n.prompt.contains("(as the addendum on i18n strings says)"), "{}", n.prompt);

        // another text: the same card
        let r = col(&mut e, Some(edit("#buy", "Kaufen", "Bestellen")), None, false);
        assert_eq!((r["card"].as_str(), r["count"].clone(), r["item"].clone()), (Some(id.as_str()), json!(2), json!(2)));
        // the first one changed again: one change from its first text to its last
        let r = col(&mut e, Some(edit("#hello", "Willkommen daheim", "Hallo")), None, false);
        assert_eq!((r["count"].clone(), r["item"].clone(), r["was"]["after"].clone()), (json!(2), json!(1), json!("Willkommen daheim")));
        let p = e.node(&id).unwrap().prompt.clone();
        assert!(p.contains("\"Willkommen zurück\" -> \"Hallo\"") && !p.contains("daheim"), "{p}");
        // taken back: as it was before
        let was: CopyEdit = serde_json::from_value(r["was"].clone()).unwrap();
        col(&mut e, None, Some(Undo { card: id.clone(), item: 1, was: Some(was) }), false);
        assert!(e.node(&id).unwrap().prompt.contains("-> \"Willkommen daheim\""));
        // the same change twice (a footer on every page) is one
        assert_eq!(col(&mut e, Some(edit("#buy2", "Kaufen", "Bestellen")), None, false)["count"], 2);
        // a new one taken back is gone
        col(&mut e, None, Some(Undo { card: id.clone(), item: 2, was: None }), false);
        assert_eq!(e.node(&id).unwrap().collect.as_ref().unwrap().items.len(), 1);
        // the person's words on the card stay
        let p = e.node(&id).unwrap().prompt.clone();
        e.cmd(None, Cmd::NodeSet { id: id.clone(), patch: json!({"prompt": format!("Also the footer.\n\n{p}")}) });
        col(&mut e, Some(edit("#nav", "Preise", "Tarife")), None, false);
        let p = e.node(&id).unwrap().prompt.clone();
        assert!(p.starts_with("Also the footer.\n\nI changed 2 texts") && p.contains("2. \"Preise\" -> \"Tarife\""), "{p}");

        // done: the card starts with them; the next change is a new card's
        let r = col(&mut e, None, None, true);
        assert_eq!((r["ok"].clone(), r["started"].clone(), r["count"].clone()), (json!(true), json!(true), json!(2)));
        assert!(!e.node(&id).unwrap().draft);
        assert_eq!(col(&mut e, None, Some(Undo { card: id.clone(), item: 1, was: None }), false)["ok"], false, "too late to take back");
        let r = col(&mut e, Some(edit("#x", "a", "b")), None, false);
        assert!(r["card"].as_str().is_some_and(|c| c != id), "a new card: {r}");
    }

    #[test]
    fn the_list_is_rewritten_and_what_the_person_wrote_around_it_stays() {
        assert_eq!(rewritten("", "", "B"), "B");
        assert_eq!(rewritten("A", "A", "B"), "B");
        assert_eq!(rewritten("Also the footer.\n<list>\nthanks", "<list>", "<new>"), "Also the footer.\n<new>\nthanks");
        assert_eq!(rewritten("mine now", "A", "B"), "mine now\n\nB");
    }

    #[test]
    fn the_addendum_on_translating_with_gemini_is_found_in_the_library() {
        let s = |id: &str, kind, title: &str, text: &str| Snippet { id: id.into(), kind, title: title.into(), text: text.into(), default_on: false };
        let lib = [
            s("a", SnippetKind::Addendum, "agy i18n", "## Writing i18n strings: agy with Gemini 4 Hydrogen"),
            s("b", SnippetKind::Addendum, "concise", "Be brief."),
            s("c", SnippetKind::Prompt, "translate", "i18n with gemini"),
            s("d", SnippetKind::Addendum, "", "Translations: ask Gemini."),
        ];
        assert_eq!(translation_addenda(&lib), vec!["a".to_string(), "d".to_string()]);
    }
}
