//! A fresh agent takes over another one's work: the note, the facts, the start.

use super::*;

/// How much of what the person asked the old agent goes into the document, and of each thing they said.
const ASKED_MAX: usize = 4_000;
const EACH_MAX: usize = 800;
/// The most files listed in one part of the repository's state.
const FILES_SHOWN: usize = 40;

/// What the new agent is given: the task as first stated, what the person said after it, the note,
/// and the state on disk.
struct Doc<'a> {
    exe: &'a str,
    /// the old agent's card: its id, its name and the CLI it runs
    id: &'a str,
    old: &'a str,
    agent: &'a str,
    task: &'a str,
    /// it had taken the work over itself: the agents before it, the latest first, and what each was asked
    before: &'a [(String, String)],
    /// what the person asked it after that, oldest first
    later: &'a [String],
    brief: Option<&'a str>,
    /// what it last reported, for when there is no note
    last: &'a str,
    facts: &'a str,
}

impl Doc<'_> {
    fn text(&self) -> String {
        let Doc { exe, id, old, .. } = self;
        let who = if self.agent.is_empty() { format!("\"{old}\"") } else { format!("\"{old}\" ({})", self.agent) };
        let mut d = format!(
            "You are taking over unfinished work from {who}. You start with a fresh context; the files are exactly as it left them, in your working folder. \
Its work is yours from here on, the files it changed and did not commit too: when you are asked to commit, they count as files you changed."
        );
        if !self.task.trim().is_empty() {
            d.push_str("\n\n### The original task\n");
            d.push_str(&head_chars(self.task.trim(), 3_000));
        }
        if !self.before.is_empty() {
            d.push_str(&format!("\n\n### The task before that\n{old} had taken the work over itself:\n"));
            d.push_str(&self.before.iter().map(|(n, t)| item(&format!("\"{n}\" was asked: {}", t.trim()))).collect::<Vec<_>>().join("\n"));
        }
        let later = self.later();
        if !later.is_empty() {
            d.push_str("\n\n### What the person asked it after that, oldest first\n");
            d.push_str(&later);
        }
        match self.brief {
            Some(b) => d.push_str(&format!("\n\n### Handover note from {old}\n{}", b.trim())),
            None => {
                d.push_str(&format!("\n\n### No handover note\n{old} could not write one. This is what it last reported:\n"));
                d.push_str(if self.last.trim().is_empty() { "(nothing)" } else { self.last.trim() });
            }
        }
        if !self.facts.trim().is_empty() {
            d.push_str("\n\n### State of the repository\n");
            d.push_str(self.facts.trim());
        }
        // (a card that is gone has nothing to read any more)
        if !id.is_empty() {
            d.push_str(&format!(
                "\n\n### If something is missing here\n`{exe} result {id}` prints its whole last result, `{exe} read {id} -n 400` its terminal."
            ));
        }
        d
    }

    /// The newest of them that fit: the last thing the person said counts most.
    fn later(&self) -> String {
        let (mut left, mut out) = (ASKED_MAX, Vec::new());
        for p in self.later.iter().rev() {
            let p = item(p.trim());
            if p.len() > left {
                break;
            }
            left -= p.len();
            out.push(p);
        }
        if out.len() < self.later.len() {
            out.push(format!("- ({} earlier left out)", self.later.len() - out.len()));
        }
        out.reverse();
        out.join("\n")
    }
}

/// One thing that was asked, as a list item.
fn item(text: &str) -> String {
    format!("- {}", head_chars(text, EACH_MAX).replace('\n', "\n  "))
}

/// Whose work the uncommitted files of the old agent's folder are (owners.rs).
struct Whose {
    /// the old agent's card, and the ones whose work it had taken over itself
    mine: Vec<String>,
    old: String,
    names: HashMap<String, String>,
    workers: Vec<(PathBuf, Vec<owners::Worker>)>,
}

impl Whose {
    /// The uncommitted files in three parts: the old agent's (the new one's from now on), those of
    /// other cards, and those no card changed. None: nothing says whose they are.
    fn changes(&self, v: &Value) -> Option<String> {
        let files = v["files"].as_array()?;
        let (mut mine, mut others, mut nobody) = (Vec::new(), Vec::new(), Vec::new());
        for f in files {
            let by: Vec<&str> = f["by"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let line = format!("{} {}", f["st"].as_str().unwrap_or("?"), f["p"].as_str()?);
            if by.iter().any(|b| self.mine.iter().any(|m| m == b)) {
                mine.push(line);
            } else if by.is_empty() {
                nobody.push(line);
            } else {
                let who: Vec<String> = by.iter().map(|b| self.names.get(*b).map_or_else(|| b.to_string(), |n| format!("{b} \"{n}\""))).collect();
                others.push(format!("{line}  ({})", who.join(", ")));
            }
        }
        if mine.is_empty() && others.is_empty() {
            return None;
        }
        let part = |title: String, list: &[String]| {
            if list.is_empty() {
                return String::new();
            }
            format!("{title}\n{}", listed(list.iter().map(String::as_str)))
        };
        Some(
            part(format!("uncommitted changes of \"{}\", yours now:", self.old), &mine)
                + &part("uncommitted changes of other agents in this folder (leave them as they are, do not commit them):".into(), &others)
                + &part("uncommitted changes no agent on this board made:".into(), &nobody),
        )
    }
}

/// Lines of a list, indented, the first `FILES_SHOWN` of them.
fn listed<'a>(lines: impl ExactSizeIterator<Item = &'a str>) -> String {
    let more = lines.len().saturating_sub(FILES_SHOWN);
    let mut out: String = lines.take(FILES_SHOWN).map(|l| format!("  {l}\n")).collect();
    if more > 0 {
        out.push_str(&format!("  \u{2026} and {more} more\n"));
    }
    out
}

/// Branch, uncommitted files and the latest commits of a folder: what a newcomer needs first.
async fn repo_facts(dir: &Path, whose: &Whose) -> String {
    let probe = async {
        let (inside, _) = git_run(dir, &["rev-parse", "--is-inside-work-tree"]).await?;
        if !inside {
            return Ok::<String, String>(String::new());
        }
        let b = branch_of(dir).await;
        let (_, st) = git_run(dir, &["status", "--short", "--", ":(top)", ":(top,exclude,glob)**/.weft/**"]).await?;
        let (_, lg) = git_run(dir, &["log", "-3", "--format=%h %s"]).await.unwrap_or((false, String::new()));
        let mut out = format!("branch: {b}\n");
        let lines: Vec<&str> = st.lines().filter(|l| !l.trim().is_empty()).collect();
        if lines.is_empty() {
            out.push_str("working tree: clean (everything is committed)\n");
        } else {
            let split = async {
                let (ok, top) = git_run(dir, &["rev-parse", "--show-toplevel"]).await.ok()?;
                let top = PathBuf::from(top.trim());
                let (_, ws) = whose.workers.iter().find(|(t, _)| ok && *t == top)?;
                whose.changes(&owners::owners(&top, ws).await)
            };
            match tokio::time::timeout(Duration::from_secs(3), split).await.ok().flatten() {
                Some(s) => out.push_str(&s),
                None => {
                    out.push_str("uncommitted changes:\n");
                    out.push_str(&listed(lines.iter().copied()));
                }
            }
        }
        if !lg.trim().is_empty() && !lg.starts_with("fatal") {
            out.push_str("latest commits:\n");
            out.push_str(&listed(lg.lines().collect::<Vec<_>>().into_iter()));
        }
        Ok(out)
    };
    match tokio::time::timeout(Duration::from_secs(8), probe).await {
        Ok(Ok(s)) => s,
        _ => String::new(),
    }
}

/// It is at work on something it has to finish before it can be asked for anything else.
fn in_step(r: &Rt) -> bool {
    r.cur.is_some() || r.status == Status::Busy || r.attn
}

impl Engine {
    pub(super) fn out_path(&self, id: &str) -> PathBuf {
        self.boot.dir.join(".weft").join("run").join(format!("{id}.out.md"))
    }

    /// `to` was just created to take over from `from`. Ask the old agent for a note when it can
    /// answer now, wait for it to finish its step when it is busy, or go without when it is gone.
    pub(super) fn takeover_begin(&mut self, to: &str, from: &str) {
        // a shell command cannot write a note: whatever it printed is all there is
        let askable = self.node(from).is_some_and(|n| n.kind() == Kind::Agent && n.agent != "sh" && n.finish != Finish::Exit);
        // (one that rests is woken on its own conversation to write it)
        let woken = self.resumable(from);
        self.leave_question(to, from);
        let (alive, busy) = self.rt.get(from).map_or((false, false), |r| ((r.alive || woken) && askable, in_step(r)));
        if let Some(rt) = self.rt.get_mut(to) {
            rt.hand.from = Some(from.to_string());
            rt.ui = true;
        }
        if self.rt.get(from).is_some_and(|r| r.limit.is_some()) {
            // at its usage limit it cannot write a note: what it said and what git says will do
            self.limit_hand_over(to, from);
            self.takeover_compose(to, None);
        } else if !alive {
            self.takeover_compose(to, None);
        } else if busy {
            if let Some(rt) = self.rt.get_mut(to) {
                rt.hand.phase = HandPhase::Settle;
            }
            self.set_status(to, Status::Waiting);
        } else {
            self.takeover_ask(to);
        }
    }

    /// The old agent waits for the person's answer to a question of its own: handing its work over
    /// is the answer. Its step ends there (the question goes into the note), so it can be asked for
    /// the note now, and what its links were to carry comes from the new agent.
    fn leave_question(&mut self, to: &str, from: &str) {
        // (a dialog on its screen would take the request as its answer: that one has to be closed first)
        let Some(rt) = self.rt.get_mut(from).filter(|r| r.issue.is_some() && !r.attn && r.limit.is_none()) else { return };
        let asked = rt.issue.take();
        rt.output = rt.cur.take().and_then(|c| c.report).or(asked);
        rt.out_read = false;
        rt.waiting = None;
        rt.reply_to = None;
        rt.armed = false;
        rt.finished = false;
        let alive = rt.alive;
        self.set_status(from, if alive { Status::Ready } else { Status::Stopped });
        self.carry_links(to, from);
        self.state_dirty = true;
    }

    /// The cards that wait for what `from` was to hand on wait for `to` from now on.
    pub(super) fn carry_links(&mut self, to: &str, from: &str) {
        let mut moved = false;
        for e in self.flow.edges.iter_mut().filter(|e| e.from == from && e.to != to) {
            e.from = to.to_string();
            moved = true;
        }
        if moved {
            self.flow_changed();
        }
    }

    /// Takeovers that wait for the old agent go on when what they wait for has come, or cannot come
    /// any more: it was stopped, its process or its window ended, it is at its usage limit, it asks
    /// something, the daemon was replaced meanwhile. Looked at on every tick while one waits.
    pub(super) fn tick_takeovers(&mut self) {
        enum Go {
            Ask,
            Without,
            /// ... and the old agent ends: it sleeps at its usage limit
            Limit,
        }
        let mut go: Vec<(String, String, Go)> = Vec::new();
        for (to, r) in &self.rt {
            let Some(from) = r.hand.from.clone().filter(|_| matches!(r.hand.phase, HandPhase::Settle | HandPhase::Asking)) else { continue };
            let Some(old) = self.rt.get(&from) else {
                go.push((to.clone(), from, Go::Without));
                continue;
            };
            // (an API error is tried again after a moment: the note can still come)
            let limited = old.limit.as_ref().is_some_and(|l| !l.error);
            let here = old.alive || old.spawning || old.retiring.is_some();
            let next = if limited {
                Some(Go::Limit)
            } else if r.hand.phase == HandPhase::Settle {
                (!here || !in_step(old) || (old.issue.is_some() && !old.attn)).then_some(Go::Ask)
            } else {
                let asked = old.reply_to.as_deref() == Some(to) || old.queue.iter().any(|q| matches!(&q.src, Src::Reply(t) if t == to));
                (!here || !asked || (old.issue.is_some() && !old.attn)).then_some(Go::Without)
            };
            if let Some(g) = next {
                go.push((to.clone(), from, g));
            }
        }
        for (to, from, g) in go {
            match g {
                Go::Ask => {
                    self.leave_question(&to, &from);
                    self.takeover_ask(&to);
                }
                Go::Limit => {
                    self.limit_hand_over(&to, &from);
                    self.takeover_without(&to, &from);
                }
                Go::Without => self.takeover_without(&to, &from),
            }
        }
    }

    /// Takeovers that were waiting when the daemon stopped wait on, for the note when the old agent
    /// was asked for it, else for the end of its step (`tick_takeovers` sees to the rest).
    pub(super) fn resume_takeovers(&mut self) {
        let pending: Vec<(String, String)> = self
            .rt
            .iter()
            .filter(|(_, r)| r.hand.phase == HandPhase::None)
            .filter_map(|(i, r)| r.hand.from.clone().map(|f| (i.clone(), f)))
            .collect();
        for (to, from) in pending {
            let asked = self.rt.get(&from).is_some_and(|o| {
                o.reply_to.as_deref() == Some(to.as_str()) || o.queue.iter().any(|q| matches!(&q.src, Src::Reply(t) if *t == to))
            });
            if let Some(rt) = self.rt.get_mut(&to) {
                rt.hand.phase = if asked { HandPhase::Asking } else { HandPhase::Settle };
            }
            self.set_status(&to, Status::Waiting);
            self.restart_if_queued(&from);
        }
    }

    /// Stop waiting for the old agent's note: go with what it said and what is on disk.
    pub(super) fn takeover_without(&mut self, to: &str, from: &str) {
        if let Some(a) = self.rt.get_mut(from) {
            a.forget_requests_from(to);
        }
        self.takeover_compose(to, None);
    }

    /// A card drawn to take over from another one, and not begun: who it takes over from.
    pub(super) fn handoff_due(&self, id: &str) -> Option<String> {
        let n = self.node(id).filter(|n| n.kind() == Kind::Agent && !n.takeover.is_empty())?;
        let r = self.rt.get(id)?;
        (r.runs == 0 && r.hand.from.is_none() && r.queue.is_empty() && self.node(&n.takeover).is_some()).then(|| n.takeover.clone())
    }

    /// What the person types to a card that takes over and has not begun is what it is asked to do:
    /// it goes into its prompt, and with it into the request for the note. Sent to it like a message
    /// it started the agent at once, without a note and without a word about the work (11 of the 13
    /// hand-overs made until 2027). Returns false when the card is not one.
    pub(super) fn tell_takeover(&mut self, id: &str, text: &str) -> bool {
        let due = self.handoff_due(id).is_some();
        let waits = self.rt.get(id).is_some_and(|r| r.hand.phase != HandPhase::None);
        if !due && !waits {
            return false;
        }
        let had = self.node(id).map(|n| n.prompt.trim().to_string()).unwrap_or_default();
        let prompt = if had.is_empty() { text.trim().to_string() } else { format!("{had}\n\n{}", text.trim()) };
        self.cmd_node_set(id.to_string(), json!({"prompt": prompt}));
        if due {
            self.cmd_arm(id.to_string());
        }
        true
    }

    pub(super) fn takeover_ask(&mut self, to: &str) {
        let Some(from) = self.rt.get(to).and_then(|r| r.hand.from.clone()) else { return };
        if !self.rt.get(&from).is_some_and(|r| r.alive) && !self.resumable(&from) {
            return self.takeover_compose(to, None);
        }
        let exe = self.boot.exe.clone();
        let (new_name, task) = self.node(to).map(|n| (n.name.clone(), n.prompt.clone())).unwrap_or_default();
        let text = words::handover_request(&exe, &new_name, &head_chars(task.trim(), 1_500));
        self.enqueue(&from, text, format!("handover note for {new_name}"), Src::Reply(to.to_string()), true);
        self.restart_if_queued(&from);
        if let Some(rt) = self.rt.get_mut(to) {
            rt.hand.phase = HandPhase::Asking;
            rt.ui = true;
        }
        self.set_status(to, Status::Waiting);
        self.state_dirty = true;
    }

    /// The old agent answered the request for a note.
    pub(super) fn takeover_response(&mut self, to: &str, from: &str, ok: bool, text: &str) {
        if self.rt.get(to).is_none_or(|r| r.hand.phase != HandPhase::Asking || r.hand.from.as_deref() != Some(from)) {
            return;
        }
        let note = text.trim();
        self.takeover_compose(to, if ok && !note.is_empty() { Some(note.to_string()) } else { None });
    }

    /// Gather what git itself knows (it is cheap and exact), then start the new agent.
    pub(super) fn takeover_compose(&mut self, to: &str, brief: Option<String>) {
        let Some(from) = self.rt.get(to).and_then(|r| r.hand.from.clone()) else { return };
        if let Some(rt) = self.rt.get_mut(to) {
            rt.hand.phase = HandPhase::Facts;
            rt.ui = true;
        }
        let dir = self.work_dir(&from);
        let whose = self.whose(&from);
        let (tx, to, from2) = (self.tx.clone(), to.to_string(), from);
        tokio::spawn(async move {
            let facts = repo_facts(&dir, &whose).await;
            let _ = tx.send(Ev::Hand { to, from: from2, brief, facts });
        });
    }

    /// What tells the old agent's uncommitted files from those of the others in its folder.
    fn whose(&self, from: &str) -> Whose {
        let mut mine = vec![from.to_string()];
        // (what it took over itself is part of its work)
        while let Some(t) = mine.last().and_then(|m| self.node(m)).map(|n| n.takeover.clone()).filter(|t| !t.is_empty() && !mine.contains(t)) {
            mine.push(t);
        }
        Whose {
            old: self.node(from).map(|n| n.name.clone()).unwrap_or_default(),
            names: self.flow.nodes.iter().map(|n| (n.id.clone(), n.name.clone())).collect(),
            workers: self.owner_inputs(true),
            mine,
        }
    }

    pub(super) fn on_hand(&mut self, to: &str, from: &str, brief: Option<String>, facts: String) {
        // (composed twice, or for a card that was reset meanwhile: it is started once)
        if self.node(to).is_none() || self.rt.get(to).is_none_or(|r| r.hand.phase != HandPhase::Facts) {
            return;
        }
        let chrome = self.cfg.chrome.clone();
        let (old_name, old_agent, mut task) = match self.node(from) {
            Some(n) => (n.name.clone(), n.agent.clone(), n.prompt.trim().to_string()),
            None => ("the previous agent".to_string(), String::new(), String::new()),
        };
        let mut later = self.rt.get(from).map(|r| r.prompts.clone()).unwrap_or_default();
        if later.is_empty() {
            // (a card from before weft kept them: the last one is known)
            // (its own prompt went in with what came along its links, or with a document like this one)
            let own = |a: &str| !task.is_empty() && a.lines().next() == task.lines().next();
            later.extend(self.rt.get(from).map(|r| r.asked.trim().to_string()).filter(|a| !a.is_empty() && !own(a)));
        }
        if task.is_empty() && !later.is_empty() {
            // a card that was made empty and told in the bar what to do
            task = later.remove(0);
        }
        later.retain(|p| head_chars(&task, PROMPT_KEPT) != *p);
        // without a note, show what the old agent last said so the new one is not blind
        let last = match (&brief, self.rt.get_mut(from)) {
            (None, Some(r)) => match r.output.clone() {
                Some(o) if !o.trim().is_empty() => tail_bytes(o.trim(), 3_000).to_string(),
                _ => term::transcript_clean(&mut r.parser, 60, &chrome),
            },
            _ => String::new(),
        };
        let id = if self.node(from).is_some() { from } else { "" };
        let doc = Doc {
            exe: &self.boot.exe,
            id,
            old: &old_name,
            agent: &old_agent,
            task: &task,
            before: &self.tasks_before(from),
            later: &later,
            brief: brief.as_deref(),
            last: &last,
            facts: &facts,
        }
        .text();
        {
            let Some(rt) = self.rt.get_mut(to) else { return };
            rt.hand.phase = HandPhase::None;
            rt.inputs.retain(|(eid, _)| eid != "hand");
            rt.inputs
                .push(("hand".into(), Input { from: from.to_string(), name: old_name, ok: true, text: doc, kind: InputKind::Handover }));
            rt.ui = true;
        }
        self.trigger(to, true);
    }

    /// The agents whose work `id` had taken over, the latest first, and what each was asked: after two
    /// hand-overs the prompt of the last one ("go on") no longer says what the work is.
    fn tasks_before(&self, id: &str) -> Vec<(String, String)> {
        let (mut seen, mut out) = (vec![id.to_string()], Vec::new());
        while let Some(n) = self.node(seen.last().unwrap()).and_then(|n| self.node(&n.takeover)) {
            if seen.contains(&n.id) || out.len() == 3 {
                break;
            }
            let first = self.rt.get(&n.id).and_then(|r| r.prompts.first().cloned()).unwrap_or_default();
            let task = if n.prompt.trim().is_empty() { first } else { n.prompt.clone() };
            if !task.trim().is_empty() {
                out.push((n.name.clone(), task));
            }
            seen.push(n.id.clone());
        }
        out
    }

    pub(super) fn cmd_takeover(&mut self, from: String, node: Value, text: String) -> Value {
        let from = self.resolve_host(&from);
        let Some(src) = self.node(&from).cloned() else {
            return json!({"ok": false, "error": "no such agent"});
        };
        if src.kind() != Kind::Agent {
            return json!({"ok": false, "error": "only an agent can hand its work over"});
        }
        let instruction = if text.trim().is_empty() {
            format!("Continue the work of {}: finish what is still open, verify it, then report.", src.name)
        } else {
            text.trim().to_string()
        };
        let mut v = if node.is_object() { node } else { json!({}) };
        {
            // same files: its worktree if it has one, else its folder
            let cwd = self.live_worktree(&from).map_or_else(|| src.cwd.clone(), str::to_string);
            let o = v.as_object_mut().unwrap();
            o.entry("agent").or_insert(json!(src.agent));
            o.insert("prompt".into(), json!(instruction));
            o.insert("draft".into(), json!(false));
            o.insert("takeover".into(), json!(from));
            o.insert("worktree".into(), json!(false));
            if !cwd.is_empty() {
                o.insert("cwd".into(), json!(cwd));
            }
        }
        let r = self.cmd_node_add(v, None, false);
        let Some(new_id) = r["id"].as_str().map(String::from) else { return r };
        self.takeover_begin(&new_id, &from);
        json!({"ok": true, "id": new_id})
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{add, alive_agent, engine, link};
    use super::*;

    /// A card drawn from the dial's *hand off*: a draft that takes over from `a`.
    fn draft(e: &mut Engine) -> String {
        let r = e.cmd(None, Cmd::NodeAdd { node: json!({"agent": "claude", "takeover": "a", "draft": true}), from: None, run: false });
        r["id"].as_str().unwrap().to_string()
    }

    fn send(e: &mut Engine, id: &str, text: &str) {
        e.cmd(None, Cmd::Send { id: id.into(), text: text.into(), mode: SendMode::Auto, submit: true });
    }

    fn asked_for_note(e: &Engine, of: &str, to: &str) -> bool {
        e.rt[of].queue.iter().any(|q| q.src == Src::Reply(to.to_string()))
    }

    #[tokio::test]
    async fn what_is_typed_to_a_drawn_hand_off_is_what_it_takes_over_for() {
        let mut e = engine();
        alive_agent(&mut e, "a", "build ui");
        let b = draft(&mut e);
        send(&mut e, &b, "take over from here, fix the footer");
        let n = e.node(&b).unwrap();
        assert!(!n.draft && n.prompt == "take over from here, fix the footer", "{n:?}");
        assert!(e.rt[&b].queue.is_empty() && !e.rt[&b].spawning, "it does not start on those words alone");
        assert_eq!(e.rt[&b].hand.phase, HandPhase::Asking);
        let q = &e.rt["a"].queue[0];
        assert!(q.text.contains("> take over from here, fix the footer"), "the note is written for what comes next:\n{}", q.text);
        // more, while the old agent writes: part of the same instruction
        send(&mut e, &b, "and run the tests");
        assert!(e.rt[&b].queue.is_empty() && e.node(&b).unwrap().prompt.ends_with("fix the footer\n\nand run the tests"));
        // the note is in: it starts once, with all of it
        e.takeover_response(&b, "a", true, "goal: ui");
        e.on_hand(&b, "a", Some("goal: ui".into()), "branch: main".into());
        e.on_hand(&b, "a", Some("goal: ui".into()), "branch: main".into());
        assert_eq!(e.rt[&b].queue.len(), 1, "once");
        let t = &e.rt[&b].queue[0].text;
        assert!(t.contains("fix the footer") && t.contains("run the tests") && t.contains("goal: ui"), "{t}");
        // from then on it is an agent like any other
        send(&mut e, &b, "thanks");
        assert_eq!(e.rt[&b].queue.len(), 2);
    }

    #[tokio::test]
    async fn a_drawn_hand_off_works_where_the_old_agent_works() {
        let mut e = engine();
        alive_agent(&mut e, "a", "build ui");
        e.flow.nodes[0].cwd = "/srv/other".into();
        let b = draft(&mut e);
        e.cmd(None, Cmd::Arm { id: b.clone() });
        assert_eq!(e.node(&b).unwrap().cwd, "/srv/other");
        assert!(e.node(&b).unwrap().prompt.starts_with("Continue the work"));
    }

    #[tokio::test]
    async fn a_note_that_cannot_come_any_more_is_not_waited_for() {
        // (what happens to the old agent while it is asked, and whether it still can answer)
        type Then = fn(&mut Engine);
        let cases: [(&str, Then, bool); 6] = [
            ("it writes", |e| e.rt.get_mut("a").unwrap().reply_to = Some("b".into()), true),
            ("stopped", |e| drop(e.cmd(None, Cmd::Stop { id: "a".into() })), false),
            ("its window was closed", |e| e.rt.get_mut("a").unwrap().alive = false, false),
            ("it asks something instead", |e| e.rt.get_mut("a").unwrap().issue = Some("which one?".into()), false),
            ("its request was taken off its queue", |e| e.rt.get_mut("a").unwrap().queue.clear(), false),
            (
                "an API error, tried again in a minute",
                |e| {
                    let r = e.rt.get_mut("a").unwrap();
                    r.reply_to = Some("b".into());
                    r.limit = Some(Limit { until: u64::MAX, said: "api error".into(), known: false, error: true, restarts: 0 });
                },
                true,
            ),
        ];
        for (what, then, waits) in cases {
            let mut e = engine();
            alive_agent(&mut e, "a", "build ui");
            add(&mut e, "b", "next", "go on");
            e.flow.nodes[1].takeover = "a".into();
            e.cmd(None, Cmd::Arm { id: "b".into() });
            assert!(asked_for_note(&e, "a", "b"));
            then(&mut e);
            e.tick_takeovers();
            assert_eq!(e.rt["b"].hand.phase, if waits { HandPhase::Asking } else { HandPhase::Facts }, "{what}");
            if !waits {
                assert!(!asked_for_note(&e, "a", "b"), "{what}: nothing is left to ask");
            }
        }
    }

    #[tokio::test]
    async fn an_old_agent_at_its_usage_limit_is_not_waited_for_and_its_links_move() {
        for asked in [true, false] {
            let mut e = engine();
            alive_agent(&mut e, "a", "build ui");
            add(&mut e, "b", "next", "go on");
            add(&mut e, "c", "after", "then this");
            link(&mut e, "e1", "a", "c", On::Done);
            e.flow.nodes[1].takeover = "a".into();
            if !asked {
                e.rt.get_mut("a").unwrap().status = Status::Busy;
                e.rt.get_mut("a").unwrap().cur = Some(Step::new("build".into(), vec![]));
            }
            e.cmd(None, Cmd::Arm { id: "b".into() });
            assert_eq!(e.rt["b"].hand.phase, if asked { HandPhase::Asking } else { HandPhase::Settle });
            e.rt.get_mut("a").unwrap().limit = Some(Limit { until: u64::MAX, said: "limit".into(), known: true, error: false, restarts: 0 });
            e.tick_takeovers();
            assert_eq!(e.rt["b"].hand.phase, HandPhase::Facts);
            assert!(!e.rt["a"].alive && e.rt["a"].limit.is_none(), "the sleeper does not wake up in the same files");
            assert_eq!(e.flow.edges[0].from, "b");
        }
    }

    #[tokio::test]
    async fn an_agent_that_asks_the_person_something_is_asked_for_the_note_at_once() {
        let mut e = engine();
        alive_agent(&mut e, "a", "build ui");
        add(&mut e, "c", "after", "then this");
        link(&mut e, "e1", "a", "c", On::Done);
        {
            let a = e.rt.get_mut("a").unwrap();
            a.armed = true;
            a.cur = Some(Step::new("build it".into(), vec![]));
            a.issue = Some("Should the footer stay?".into());
            a.status = Status::Attention;
        }
        let r = e.cmd(None, Cmd::Takeover { from: "a".into(), node: json!({}), text: "yes, and finish it".into() });
        let b = r["id"].as_str().unwrap().to_string();
        assert_eq!(e.rt[&b].hand.phase, HandPhase::Asking);
        let a = &e.rt["a"];
        assert!(a.issue.is_none() && a.cur.is_none() && !a.armed, "free to take the request");
        assert_eq!(a.output.as_deref(), Some("Should the footer stay?"));
        assert_eq!(e.flow.edges[0].from, b, "what it was to hand on comes from the new one");
        assert_eq!(e.rt["c"].runs, 0);
    }

    #[tokio::test]
    async fn an_agent_that_was_answering_weft_is_asked_when_it_has() {
        let mut e = engine();
        alive_agent(&mut e, "a", "build ui");
        {
            let a = e.rt.get_mut("a").unwrap();
            a.armed = true;
            a.reply_to = Some("g".into());
            a.cur = Some(Step::new("commit this".into(), vec![]));
            a.status = Status::Busy;
        }
        let r = e.cmd(None, Cmd::Takeover { from: "a".into(), node: json!({}), text: String::new() });
        let b = r["id"].as_str().unwrap().to_string();
        assert_eq!(e.rt[&b].hand.phase, HandPhase::Settle);
        e.rt.get_mut("a").unwrap().cur = None;
        e.settle("a", true, "committed".into());
        e.tick_takeovers();
        assert_eq!(e.rt[&b].hand.phase, HandPhase::Asking);
        assert!(asked_for_note(&e, "a", &b));
    }

    #[tokio::test]
    async fn a_hand_over_outlives_the_daemon() {
        for asked in [true, false] {
            let mut e = engine();
            alive_agent(&mut e, "a", "build ui");
            if !asked {
                e.rt.get_mut("a").unwrap().status = Status::Busy;
                e.rt.get_mut("a").unwrap().cur = Some(Step::new("build".into(), vec![]));
            }
            let b = e.cmd(None, Cmd::Takeover { from: "a".into(), node: json!({}), text: "go on".into() })["id"].as_str().unwrap().to_string();
            e.rt.get_mut("a").unwrap().prompted("make the header blue");
            // the next daemon: the same cards, what was saved of them, and the window that is still there
            let mut f = engine();
            f.flow = e.flow.clone();
            for (id, r) in &e.rt {
                let mut n = Rt::new(80, 24);
                n.restore(r.to_saved());
                f.rt.insert(id.clone(), n);
            }
            f.rt.get_mut("a").unwrap().alive = true;
            if !asked {
                f.rt.get_mut("a").unwrap().status = Status::Busy;
            }
            f.resume_takeovers();
            f.tick_takeovers();
            assert_eq!(f.rt[&b].hand.phase, if asked { HandPhase::Asking } else { HandPhase::Settle }, "asked: {asked}");
            assert_eq!(f.rt[&b].status, Status::Waiting);
            assert_eq!(f.rt["a"].queue.len(), usize::from(asked), "not asked twice");
            assert_eq!(f.rt["a"].prompts, ["make the header blue"]);
        }
    }

    #[tokio::test]
    async fn the_document_says_what_the_person_asked_and_where_to_read_more() {
        let mut e = engine();
        alive_agent(&mut e, "a", "footer");
        e.flow.nodes[0].prompt = String::new();
        add(&mut e, "b", "next", "go on");
        e.rt.get_mut("b").unwrap().hand = Takeover { from: Some("a".into()), phase: HandPhase::Facts };
        for p in ["build the footer", "no, in blue", "and a link\nto the imprint"] {
            e.rt.get_mut("a").unwrap().prompted(p);
        }
        e.on_hand("b", "a", Some("goal: footer".into()), String::new());
        let t = &e.rt["b"].queue[0].text;
        for want in [
            "### The original task\nbuild the footer",
            "- no, in blue\n- and a link\n  to the imprint",
            "### Handover note from footer\ngoal: footer",
            "`/bin/weft result a`",
            "they count as files you changed",
        ] {
            assert!(t.contains(want), "missing {want:?} in:\n{t}");
        }
        assert_eq!(t.matches("build the footer").count(), 1, "the task is not repeated");
    }

    #[tokio::test]
    async fn work_handed_on_twice_keeps_its_first_task_and_no_document_in_the_document() {
        let mut e = engine();
        alive_agent(&mut e, "a", "footer");
        e.flow.nodes[0].prompt = "build the footer".into();
        for (id, name, from) in [("b", "second", "a"), ("c", "third", "b")] {
            add(&mut e, id, name, "go on");
            e.flow.nodes.iter_mut().find(|n| n.id == id).unwrap().takeover = from.into();
        }
        // what "second" was sent: its prompt and the document of the first hand-over
        e.rt.get_mut("b").unwrap().asked = "go on\n\n## Taking over from \"footer\"\nYou are taking over".into();
        e.rt.get_mut("c").unwrap().hand = Takeover { from: Some("b".into()), phase: HandPhase::Facts };
        e.on_hand("c", "b", Some("goal: footer".into()), String::new());
        let t = &e.rt["c"].queue[0].text;
        assert!(t.contains("### The original task\ngo on\n\n### The task before that\nsecond had taken the work over itself:\n- \"footer\" was asked: build the footer"), "{t}");
        assert_eq!(t.matches("Taking over from").count(), 1, "{t}");
        assert!(!t.contains("What the person asked it after that"), "{t}");
    }

    #[test]
    fn the_newest_requests_are_kept_when_there_are_too_many() {
        let later: Vec<String> = (0..12).map(|i| format!("{i} {}", "x".repeat(700))).collect();
        let d = Doc { exe: "weft", id: "", old: "a", agent: "", task: "", before: &[], later: &later, brief: None, last: "", facts: "" };
        let t = d.later();
        assert!(t.starts_with("- (7 earlier left out)\n- 7 x") && t.contains("- 11 x"), "{}", head_chars(&t, 80));
        assert!(!d.text().contains("If something is missing"), "a card that is gone has nothing to read");
    }

    #[test]
    fn uncommitted_files_are_told_apart_by_who_changed_them() {
        let w = Whose {
            mine: vec!["n3".into(), "n1".into()],
            old: "footer".into(),
            names: [("n2".to_string(), "header".to_string())].into(),
            workers: Vec::new(),
        };
        let f = |p: &str, by: &[&str]| json!({"p": p, "st": "M", "by": by, "unsure": false});
        let t = w.changes(&json!({"n": 4, "files": [f("a.css", &["n3"]), f("b.css", &["n1"]), f("c.css", &["n2"]), f("d.css", &[])]})).unwrap();
        assert_eq!(
            t,
            "uncommitted changes of \"footer\", yours now:\n  M a.css\n  M b.css\n\
uncommitted changes of other agents in this folder (leave them as they are, do not commit them):\n  M c.css  (n2 \"header\")\n\
uncommitted changes no agent on this board made:\n  M d.css\n"
        );
        assert!(w.changes(&json!({"files": [f("d.css", &[])]})).is_none(), "nothing known: the plain list");
        assert!(w.changes(&Value::Null).is_none());
    }
}
