//! A card that needs the person says so outside the page too. Agents stop at questions, dialogs and
//! reviews while the person works in another window or on another board; the page's own signs (the
//! chip, the toast, the title) are not seen there. So the daemon sends a desktop notification, with
//! `Config::notify`. It does that only while no page of this board is in front, and once per
//! question. The daemon and not the page: a browser would ask for the permission once per board
//! (each has its own port), and a board whose page is closed has agents too.

use super::*;

/// A card that needs the person this long is told of: a dialog weft or the person closes at once is not.
const AFTER_MS: u64 = 3_000;
/// Cards found waiting this soon after the daemon started waited before it did.
const SETTLED: Duration = Duration::from_secs(8);

struct Notice {
    since: u64,
    told: bool,
}

pub(super) struct Notices {
    started: Instant,
    cards: HashMap<String, Notice>,
}

impl Notices {
    pub(super) fn new() -> Self {
        Notices { started: Instant::now(), cards: HashMap::new() }
    }
}

impl Engine {
    /// The page of `client` is in front (or no more): what needs the person is in sight there.
    pub(super) fn cmd_front(&mut self, client: Option<u64>, on: bool) -> Value {
        if let Some(c) = client.and_then(|c| self.clients.get_mut(&c)) {
            c.front = on;
        }
        json!({"ok": true})
    }

    pub(super) fn tick_notices(&mut self) {
        if let Some((title, body)) = self.notice_due(now_ms(), self.notices.started.elapsed() < SETTLED) {
            self.notify(title, body);
        }
    }

    /// What to tell the person now, if anything: `(title, text)`.
    fn notice_due(&mut self, now: u64, starting: bool) -> Option<(String, String)> {
        let needs: Vec<&String> = self.rt.iter().filter(|(_, r)| r.status == Status::Attention).map(|(i, _)| i).collect();
        if needs.is_empty() && self.notices.cards.is_empty() {
            return None;
        }
        let needs: std::collections::HashSet<String> = needs.into_iter().cloned().collect();
        let cards = &mut self.notices.cards;
        cards.retain(|id, _| needs.contains(id));
        for id in &needs {
            cards.entry(id.clone()).or_insert(Notice { since: now, told: starting });
        }
        let due: Vec<String> = cards.iter().filter(|(_, n)| !n.told && now >= n.since + AFTER_MS).map(|(i, _)| i.clone()).collect();
        for id in &due {
            if let Some(n) = cards.get_mut(id) {
                n.told = true;
            }
        }
        // (in front of the page: its chip, its toast and the card itself say it)
        if due.is_empty() || self.clients.values().any(|c| c.front) {
            return None;
        }
        let board = self.board_name();
        // (in the order of the board, not the map's)
        let cards: Vec<&Node> = self.flow.nodes.iter().filter(|n| due.contains(&n.id)).collect();
        Some(match cards[..] {
            [] => return None,
            [one] => (format!("{} needs you \u{b7} {board}", one.name), self.why_needed(one)),
            _ => (
                format!("{} cards need you \u{b7} {board}", cards.len()),
                cards.iter().map(|n| n.name.as_str()).collect::<Vec<_>>().join("\n"),
            ),
        })
    }

    /// What a card waits for, in a line.
    fn why_needed(&self, n: &Node) -> String {
        let asked = self.rt.get(&n.id).and_then(|r| r.issue.as_deref()).and_then(|i| i.lines().find(|l| !l.trim().is_empty()));
        match asked {
            Some(l) => head_chars(l.trim(), 200),
            None if n.kind().is_gate() => "It is ready for you to look at.".into(),
            None => "It waits at a dialog in its terminal.".into(),
        }
    }

    fn notify(&self, title: String, body: String) {
        let cmd = self.cfg.notify.clone();
        if cmd.trim().is_empty() {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        handle.spawn(async move {
            let run = tokio::process::Command::new("sh")
                .args(["-c", &cmd])
                .env("WEFT_NOTICE", &title)
                .env("WEFT_NOTICE_TEXT", &body)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true)
                .status();
            // (one that waits for its notification to be closed is not waited for)
            let _ = tokio::time::timeout(Duration::from_secs(20), run).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{alive_agent, engine};
    use super::*;

    fn asks(e: &mut Engine, id: &str, what: &str) {
        e.raise_issue(id, what.into());
    }

    #[test]
    fn a_card_that_needs_the_person_is_told_of_once_and_not_while_they_look() {
        let mut e = engine();
        for (id, name) in [("a", "footer"), ("b", "header"), ("c", "imprint")] {
            alive_agent(&mut e, id, name);
        }
        assert_eq!(e.notice_due(0, false), None);
        asks(&mut e, "a", "\nBlue or green?\nI would take blue.");
        assert_eq!(e.notice_due(1_000, false), None, "not at once: the person may be at it");
        assert_eq!(e.notice_due(4_000, false), Some(("footer needs you \u{b7} t".into(), "Blue or green?".into())));
        assert_eq!(e.notice_due(9_000, false), None, "once");
        // answered, and another question later
        e.set_status("a", Status::Busy);
        assert_eq!(e.notice_due(10_000, false), None);
        asks(&mut e, "a", "Really?");
        e.set_status("b", Status::Attention);
        assert_eq!(e.notice_due(11_000, false), None);
        assert_eq!(e.notice_due(14_000, false), Some(("2 cards need you \u{b7} t".into(), "footer\nheader".into())));
        // in front of the page: it is in sight, and not told of afterwards either
        let (tx, _rx) = mpsc::channel(8);
        e.clients.insert(1, Client { tx, watch: None, front: false });
        e.cmd(Some(1), Cmd::Front { on: true });
        asks(&mut e, "c", "Now?");
        assert_eq!(e.notice_due(20_000, false), None);
        assert_eq!(e.notice_due(24_000, false), None);
        e.cmd(Some(1), Cmd::Front { on: false });
        assert_eq!(e.notice_due(30_000, false), None);
    }

    #[test]
    fn what_waited_before_the_daemon_started_is_not_told_of_again() {
        let mut e = engine();
        alive_agent(&mut e, "a", "footer");
        asks(&mut e, "a", "Blue?");
        assert_eq!(e.notice_due(0, true), None);
        assert_eq!(e.notice_due(60_000, false), None);
    }
}
