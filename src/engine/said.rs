//! What an agent said last, from the log its CLI keeps of the session: the result of a step whose
//! agent handed none in. Read off the screen it was often wrong: the view stands scrolled up, a long
//! answer has left the window, a summary of the model's thoughts is drawn like a message, and hints
//! and labels stand between the words. Of 22 results read off screens in December 2026, 5 were what
//! the agent had said, 9 had lost their beginning and 4 were not its answer at all. The log has the
//! message word for word, as the markdown the agent wrote. The screen is read only where there is
//! no log, or none with a turn that ended (see `run::answer_in`).
//!
//! `AgentCfg::session_log` says where a CLI keeps its logs. Three forms are read: Claude Code's
//! `<session>.jsonl`, Codex' `rollout-*.jsonl` and agy's `transcript_full.jsonl`. Logs grow to
//! hundreds of MB, so one is read from its end, and only as far back as the answer goes.

use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use super::*;

/// So much of a log is read from its end while an agent's turn is judged (on the engine's thread).
const BACK_MAX: u64 = 32 << 20;
const CHUNK: u64 = 1 << 20;
/// The clocks of a log's lines are read to the second, and a prompt is noted when it is pasted.
const SLACK_MS: u64 = 2_000;
/// Logs looked through for the prompt of a step whose session has no known id yet, newest first.
const LOOK_MAX: usize = 24;
/// A last message as short as this may only point at the one before it ("Saved to memory; the
/// summary above stands.", the status line alone): that one comes along if it is a report.
const SHORT: usize = 240;
const REPORT: usize = 400;

/// One line of a log, as far as it matters here.
#[derive(Debug, PartialEq)]
enum Item {
    /// a message to the agent: the person's, weft's, a note of its CLI that wakes it
    Prompt(String),
    /// What it said, `last` when its turn ended with that; `msg` names the message (one message can
    /// take several lines).
    Said { text: String, last: bool, msg: String },
    /// a tool it ran, or the answer of one
    Work,
    /// it reported with `weft done|fail`
    Handed,
    /// the turn ended without an answer (an API error, the person broke it off)
    Broken,
}

/// Where to look for what an agent said in a step, and how to know it.
pub(super) struct Look {
    /// `AgentCfg::session_log`
    pub(super) pattern: String,
    pub(super) session: Option<String>,
    /// the log this agent's last answer was found in, when no id names it
    pub(super) seen: Option<PathBuf>,
    /// when the step's prompt went in (ms; 0 = not known)
    pub(super) since: u64,
    pub(super) typed: String,
    pub(super) screen: String,
}

impl Look {
    /// The agent's last message in this step and the log it is in. None: no log has a turn of it
    /// that ended.
    pub(super) fn answer(&self) -> Option<(PathBuf, String)> {
        let since = self.since.saturating_sub(SLACK_MS);
        if let Some(log) = self.session.as_deref().and_then(|s| newest(&self.pattern, s)) {
            // (an older one: the agent went on in another session, after a `/clear`)
            if touched(&log) >= since {
                let said = last_answer(back(&log, since));
                return said.map(|t| (log, t));
            }
        }
        if self.since == 0 {
            return None;
        }
        // No id yet: Codex and agy pick theirs, and name it when they end. It is the log this step's prompt is in.
        let key = Key::of(&self.typed)?;
        let asked = |log: &PathBuf| back(log, since).any(|i| matches!(i, Item::Prompt(p) if key.is_in(&p)));
        if let Some(log) = self.seen.as_ref().filter(|l| touched(l) >= since && asked(l)) {
            return last_answer(back(log, since)).map(|t| (log.clone(), t));
        }
        let mut logs: Vec<(u64, PathBuf)> =
            files(&self.pattern, "*").into_iter().map(|p| (touched(&p), p)).filter(|(t, _)| *t >= since).collect();
        logs.sort_by(|a, b| b.cmp(a));
        let found: Vec<(PathBuf, String)> = logs
            .into_iter()
            .take(LOOK_MAX)
            .map(|(_, p)| p)
            .filter(|p| asked(p))
            .filter_map(|p| last_answer(back(&p, since)).map(|t| (p, t)))
            .collect();
        // several agents can be given the same prompt at once: then it is the one whose answer is on this screen
        if found.len() == 1 {
            return found.into_iter().next();
        }
        let screen = squeeze(&self.screen);
        let mut mine = found.into_iter().filter(|(_, t)| ends_on(t, &screen));
        mine.next().filter(|_| mine.next().is_none())
    }
}

/// What the log says about a result from before weft read logs.
#[derive(Debug, PartialEq)]
pub enum Found {
    /// the agent's own last message of that step
    Said(String),
    /// it reported with a command: the result is its own text
    Handed,
    Nothing,
}

/// The answer to `prompt` in the log of `session`: what the agent said until one of the prompts `later`
/// that weft gave it afterwards. Reads the whole log: not for the engine's thread.
pub(super) fn answer_to(pattern: &str, session: &str, prompt: &str, later: &[String]) -> Found {
    let (Some(log), Some(key)) = (newest(pattern, session), Key::of(prompt)) else { return Found::Nothing };
    let Ok(f) = File::open(log) else { return Found::Nothing };
    let later: Vec<Key> = later.iter().filter_map(|p| Key::of(p)).collect();
    let mut turn: Option<Vec<Item>> = None;
    let mut over = false;
    for line in BufReader::with_capacity(CHUNK as usize, f).split(b'\n').map_while(Result::ok) {
        let Some((_, item)) = entry(&line) else { continue };
        if let Item::Prompt(p) = &item {
            // (given twice, the last time counts)
            if key.is_in(p) {
                turn = Some(Vec::new());
                over = false;
                continue;
            }
            // (what weft asks of an agent after its work, a commit, a screenshot, is answered by itself)
            over |= untagged(p).trim_start().starts_with(words::REQUEST) || later.iter().any(|k| k.is_in(p));
        }
        if let Some(t) = turn.as_mut().filter(|_| !over) {
            t.push(item);
        }
    }
    let Some(turn) = turn else { return Found::Nothing };
    if turn.contains(&Item::Handed) {
        return Found::Handed;
    }
    last_answer(turn.into_iter().rev()).map_or(Found::Nothing, Found::Said)
}

/// The agent's last message in `items`, newest first, when its turn ended with it. One that only
/// points at the message before it brings that one along.
fn last_answer(items: impl Iterator<Item = Item>) -> Option<String> {
    let mut answer: Option<(String, String)> = None;
    let mut seen = HashSet::new();
    for item in items {
        let Some((said, id)) = answer.as_mut() else {
            match item {
                Item::Said { text, last: true, msg } => {
                    seen.insert(msg.clone());
                    answer = Some((text, msg));
                }
                // at work, or broken off: what it said last is not its answer
                _ => return None,
            }
            continue;
        };
        let Item::Said { text, msg, .. } = item else { continue };
        if msg == *id && !msg.is_empty() {
            *said = format!("{text}\n\n{said}");
            continue;
        }
        // (Codex logs a message and, when its turn is complete, the same text again)
        if text.trim() == said.trim() {
            *id = msg;
            continue;
        }
        let own = words::strip_status(said);
        if !is_short(&own) || (!own.is_empty() && seen.len() > 3) {
            break;
        }
        seen.insert(msg);
        let before = words::strip_status(&text);
        if own.is_empty() {
            // the status line alone, weft having asked for it: the answer is the message before
            if !before.is_empty() {
                *said = text;
            }
        } else if is_report(&before) {
            *said = format!("{before}\n\n{said}");
            break;
        }
    }
    answer.map(|(t, _)| t.trim().to_string()).filter(|t| !words::strip_status(t).is_empty())
}

fn said_lines(t: &str) -> usize {
    t.lines().filter(|l| !l.trim().is_empty()).count()
}

fn is_short(t: &str) -> bool {
    t.chars().count() < SHORT && said_lines(t) < 3
}

fn is_report(t: &str) -> bool {
    t.chars().count() >= REPORT || said_lines(t) >= 3
}

/// Text as it is compared across a paste, a terminal and a log: letters and digits only.
fn squeeze(t: &str) -> String {
    t.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// `t` without its `<tags>`.
fn untagged(t: &str) -> String {
    let mut depth = 0;
    t.chars()
        .filter(|c| {
            depth += i32::from(*c == '<');
            let out = depth == 0;
            depth -= i32::from(*c == '>' && depth > 0);
            out
        })
        .collect()
}

/// Are the last words of `said` on the `screen` (squeezed)?
fn ends_on(said: &str, screen: &str) -> bool {
    let words: Vec<char> = squeeze(&words::strip_status(said)).chars().collect();
    let end: String = words[words.len().saturating_sub(40)..].iter().collect();
    !end.is_empty() && screen.contains(&end)
}

/// A prompt, as it is found again in a log: its first and its last words (weft ends many prompts with the same lines).
struct Key(String, String);

impl Key {
    fn of(prompt: &str) -> Option<Key> {
        let all: Vec<char> = squeeze(prompt).chars().collect();
        let head = all.iter().take(240).collect();
        let tail = all[all.len().saturating_sub(80)..].iter().collect();
        (!all.is_empty()).then_some(Key(head, tail))
    }

    fn is_in(&self, text: &str) -> bool {
        // a prompt of a few letters ("go") is not looked for inside another: it is a line of its own, or all
        // of it, in the tags a CLI may put around it (`<pasted_content id="2d46">`, `<USER_REQUEST>`)
        if self.0.len() < 12 {
            let bare = |l: &str| squeeze(&untagged(l)) == self.0;
            return bare(text) || (text.len() < 4_000 && text.lines().any(bare));
        }
        let t = squeeze(text);
        t.contains(&self.0) && t.contains(&self.1)
    }
}

// ---------------------------------------------------------------- the files

/// The logs `pattern` names, `{}` in it standing for `id`. `*` matches within one folder or file name;
/// `${NAME:-~/.x}` at its start is the folder in that variable, else the one given.
fn files(pattern: &str, id: &str) -> Vec<PathBuf> {
    let p = pattern.trim().replace("{}", id);
    let (root, rest) = match p.strip_prefix("${").and_then(|r| r.split_once('}')) {
        Some((var, rest)) => {
            let (name, default) = var.split_once(":-").unwrap_or((var, ""));
            (std::env::var(name).ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| default.to_string()), rest.to_string())
        }
        None => (String::new(), p),
    };
    let full = format!("{root}{rest}");
    let full = match full.strip_prefix("~/") {
        Some(r) => format!("{}/{r}", crate::model::home().display()),
        None => full,
    };
    let Some(full) = full.strip_prefix('/') else { return Vec::new() };
    let mut at = vec![PathBuf::from("/")];
    for part in full.split('/').filter(|p| !p.is_empty()) {
        at = if part.contains('*') {
            at.iter()
                .filter_map(|d| std::fs::read_dir(d).ok())
                .flat_map(|d| d.flatten())
                .filter(|e| matches(part, &e.file_name().to_string_lossy()))
                .map(|e| e.path())
                .collect()
        } else {
            at.into_iter().map(|d| d.join(part)).collect()
        };
    }
    at.retain(|p| p.is_file());
    at
}

/// Does `name` match `pattern`, in which `*` stands for anything?
fn matches(pattern: &str, name: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    let Some(mut rest) = name.strip_prefix(first) else { return false };
    for p in &parts[1..parts.len() - 1] {
        match rest.find(p) {
            Some(i) => rest = &rest[i + p.len()..],
            None => return false,
        }
    }
    rest.ends_with(last)
}

pub(super) fn newest(pattern: &str, id: &str) -> Option<PathBuf> {
    if pattern.trim().is_empty() || id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return None;
    }
    files(pattern, id).into_iter().max_by_key(|p| touched(p))
}

/// When the file was last written (ms since the epoch).
pub(super) fn touched(p: &Path) -> u64 {
    let at = std::fs::metadata(p).and_then(|m| m.modified()).ok();
    at.and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

/// The items of a log, newest first, back to `since` (ms).
fn back(log: &Path, since: u64) -> impl Iterator<Item = Item> {
    Back::of(log, BACK_MAX).filter_map(|l| entry(&l)).take_while(move |(at, _)| *at == 0 || *at >= since).map(|(_, i)| i)
}

/// The lines of a file from its last to its first, at most so much of it.
pub(super) struct Back {
    f: Option<File>,
    /// what is not read yet ends here
    at: u64,
    left: u64,
    buf: Vec<u8>,
}

impl Back {
    pub(super) fn of(p: &Path, left: u64) -> Back {
        let f = File::open(p).ok();
        let at = f.as_ref().and_then(|f| f.metadata().ok()).map_or(0, |m| m.len());
        Back { f, at, left, buf: Vec::new() }
    }
}

impl Iterator for Back {
    type Item = Vec<u8>;

    fn next(&mut self) -> Option<Vec<u8>> {
        loop {
            if let Some(i) = self.buf.iter().rposition(|&b| b == b'\n') {
                let line = self.buf.split_off(i + 1);
                self.buf.truncate(i);
                if line.is_empty() {
                    continue;
                }
                return Some(line);
            }
            if self.at == 0 {
                return (!self.buf.is_empty()).then(|| std::mem::take(&mut self.buf));
            }
            let n = CHUNK.min(self.at).min(self.left);
            let f = self.f.as_mut().filter(|_| n > 0)?;
            let mut more = vec![0; n as usize];
            f.seek(SeekFrom::Start(self.at - n)).and_then(|_| f.read_exact(&mut more)).ok()?;
            self.at -= n;
            self.left -= n;
            more.append(&mut self.buf);
            self.buf = more;
        }
    }
}

// ---------------------------------------------------------------- their lines

/// A line of any of the three logs: when it was written (ms, 0 = it does not say) and what it is. None
/// = nothing that matters here.
fn entry(line: &[u8]) -> Option<(u64, Item)> {
    let has = |w: &str| line.windows(w.len()).any(|x| x == w.as_bytes());
    // (most of a log is tool output and copies of requests, megabytes a line: those are not parsed)
    if line.starts_with(br#"{"type":"api-request"#) || line.starts_with(br#"{"type":"file-history"#) {
        return None;
    }
    // (a subagent's conversation is not the agent's)
    if has(r#""isSidechain":true"#) {
        return None;
    }
    if has(r#""type":"tool_result""#) {
        return Some((0, Item::Work));
    }
    let v: Value = serde_json::from_slice(line).ok()?;
    let at = ["timestamp", "created_at"].iter().find_map(|k| v[*k].as_str()).and_then(usage::rfc3339_ms).unwrap_or(0);
    let item = if v["step_index"].is_u64() {
        agy(&v)
    } else if v["payload"].is_object() {
        codex(&v["type"], &v["payload"])
    } else {
        claude(&v)
    };
    item.map(|i| (at, i))
}

/// The text of a message's content: a string, or its text blocks.
fn text_of(c: &Value) -> String {
    match c {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n\n"),
        _ => String::new(),
    }
}

/// A tool call: the agent's report, when it runs weft's command for one.
fn call(v: &Value) -> Item {
    let s = v.to_string();
    if s.contains("weft done") || s.contains("weft fail") {
        Item::Handed
    } else {
        Item::Work
    }
}

fn claude(v: &Value) -> Option<Item> {
    let m = &v["message"];
    match v["type"].as_str()? {
        "assistant" => {
            // "API Error: …", "No response requested.": the harness's words, not the model's
            if v["isApiErrorMessage"] == true || m["model"] == "<synthetic>" {
                return Some(Item::Broken);
            }
            let text = text_of(&m["content"]);
            if !text.trim().is_empty() {
                let last = m["stop_reason"].as_str().is_some_and(|s| s != "tool_use" && s != "pause_turn");
                return Some(Item::Said { text, last, msg: m["id"].as_str().unwrap_or_default().to_string() });
            }
            let tool = m["content"].as_array()?.iter().find(|b| b["type"].as_str().is_some_and(|t| t.ends_with("tool_use")))?;
            Some(call(&tool["input"]))
        }
        "user" if v["isMeta"] != true && v["isCompactSummary"] != true => {
            let text = text_of(&m["content"]);
            let t = text.trim_start();
            // (what a command of the harness printed, `!` lines of the person's)
            if t.starts_with("<local-command") || t.starts_with("<bash-") || t.is_empty() {
                return None;
            }
            Some(if t.starts_with("[Request interrupted") { Item::Broken } else { Item::Prompt(text) })
        }
        // a message that waited for the turn to end, or went in between two tools
        "attachment" if v["attachment"]["type"] == "queued_command" => Some(Item::Prompt(text_of(&v["attachment"]["prompt"]))),
        _ => None,
    }
}

fn codex(kind: &Value, p: &Value) -> Option<Item> {
    let said = |text: String, last: bool| Item::Said { text, last, msg: p["id"].as_str().unwrap_or_default().to_string() };
    match (kind.as_str()?, p["type"].as_str()?) {
        ("event_msg", "task_complete") => Some(match p["last_agent_message"].as_str() {
            Some(t) if !t.trim().is_empty() => said(t.to_string(), true),
            _ => Item::Broken,
        }),
        ("event_msg", "turn_aborted") => Some(Item::Broken),
        ("event_msg", "task_started") => Some(Item::Work),
        ("response_item", "message") => {
            let text = text_of(&p["content"]);
            match p["role"].as_str()? {
                "assistant" => Some(said(text, p["phase"] == "final_answer")),
                "user" => Some(Item::Prompt(text)),
                _ => None,
            }
        }
        ("response_item", t) if t.ends_with("_call") => Some(call(p)),
        ("response_item", t) if t.ends_with("_output") => Some(Item::Work),
        _ => None,
    }
}

fn agy(v: &Value) -> Option<Item> {
    let text = v["content"].as_str().unwrap_or_default();
    let calls = v["tool_calls"].as_array().is_some_and(|c| !c.is_empty());
    match (v["source"].as_str()?, v["type"].as_str()?) {
        (_, "USER_INPUT") => Some(Item::Prompt(text.to_string())),
        ("MODEL", "PLANNER_RESPONSE") if !text.trim().is_empty() => {
            let last = !calls && v["status"] == "DONE";
            // (a report with a command beside its words is one)
            if calls && call(&v["tool_calls"]) == Item::Handed {
                return Some(Item::Handed);
            }
            Some(Item::Said { text: text.to_string(), last, msg: String::new() })
        }
        ("MODEL", "PLANNER_RESPONSE") => calls.then(|| call(&v["tool_calls"])),
        ("MODEL", _) => Some(Item::Work),
        _ => None,
    }
}

// ---------------------------------------------------------------- the engine

impl Engine {
    /// What the agent of card `id` said last in the step it is in: from its session's log, else read
    /// off its screen.
    pub(super) fn answer(&mut self, id: &str) -> Option<String> {
        if let Some(t) = self.logged_answer(id) {
            return Some(t);
        }
        let chrome = self.cfg.chrome.clone();
        let rt = self.rt.get_mut(id)?;
        run::answer_in(&mut rt.parser, rt.cur.as_ref()?, &chrome)
    }

    fn logged_answer(&mut self, id: &str) -> Option<String> {
        let pattern = self.session_cfg(id).map(|a| a.session_log).filter(|p| !p.trim().is_empty())?;
        let rt = self.rt.get_mut(id)?;
        let c = rt.cur.as_mut()?;
        let look = Look {
            pattern,
            session: rt.session.clone(),
            seen: rt.log.clone(),
            since: c.at,
            typed: c.prompt.clone(),
            screen: rt.parser.screen().contents(),
        };
        let found = look.answer();
        c.logged = found.is_some();
        let (log, text) = found?;
        rt.log = Some(log);
        Some(text)
    }

    /// Results from before weft read logs, and ones it read off a screen because the log was not there
    /// yet: the agent's own words take their place where its log has them. Once per result.
    pub(super) fn reread_results(&mut self) {
        struct Ask {
            id: String,
            old: String,
            pattern: String,
            session: String,
            prompt: String,
            later: Vec<String>,
        }
        let asks: Vec<Ask> = self
            .flow
            .nodes
            .iter()
            .filter_map(|n| {
                let rt = self.rt.get(&n.id).filter(|r| r.finished && !r.out_sure)?;
                let old = rt.output.clone().filter(|o| !o.trim().is_empty())?;
                let pattern = self.session_cfg(&n.id).map(|a| a.session_log).filter(|p| !p.trim().is_empty())?;
                let at = rt.steps.iter().rposition(|s| s.text == old);
                let prompt = at.map_or_else(|| rt.asked.clone(), |i| rt.steps[i].prompt.clone());
                let later = rt.steps[at.map_or(0, |i| i + 1)..].iter().map(|s| s.prompt.clone()).filter(|p| *p != prompt).collect();
                Some(Ask { id: n.id.clone(), old, pattern, session: rt.session.clone()?, prompt, later })
            })
            .collect();
        if asks.is_empty() {
            return;
        }
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            for a in asks {
                let found = answer_to(&a.pattern, &a.session, &a.prompt, &a.later);
                if tx.send(Ev::Reread { id: a.id, old: a.old, found }).is_err() {
                    return;
                }
            }
        });
    }

    pub(super) fn on_reread(&mut self, id: String, old: String, found: Found) {
        let path = self.out_path(&id);
        let Some(rt) = self.rt.get_mut(&id).filter(|r| r.finished && r.output.as_deref() == Some(old.as_str())) else { return };
        rt.out_sure = true;
        self.state_dirty = true;
        let Found::Said(t) = found else { return };
        let t = words::strip_status(&t);
        for s in rt.steps.iter_mut().filter(|s| s.text == old) {
            s.text = t.clone();
        }
        if t.len() > PIPE_MAX {
            let _ = write_atomic(&path, t.as_bytes());
        }
        rt.output = Some(t);
        rt.out_read = false;
        rt.ui = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("weft-said-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn log(d: &Path, name: &str, lines: &[Value]) -> PathBuf {
        let p = d.join(name);
        std::fs::write(&p, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
        p
    }

    /// the time `s` seconds into a fixed day, as a log writes it
    fn at(s: u64) -> String {
        format!("2026-12-22T10:{:02}:{:02}.500Z", s / 60, s % 60)
    }

    fn ms(s: u64) -> u64 {
        usage::rfc3339_ms(&at(s)).unwrap()
    }

    fn user(s: u64, t: &str) -> Value {
        json!({"type": "user", "timestamp": at(s), "isSidechain": false, "message": {"role": "user", "content": t}})
    }

    fn says(s: u64, id: &str, stop: &str, t: &str) -> Value {
        json!({"type": "assistant", "timestamp": at(s), "isSidechain": false,
               "message": {"id": id, "model": "claude-opus-5-6", "stop_reason": stop, "content": [{"type": "text", "text": t}]}})
    }

    fn runs(s: u64, cmd: &str) -> Value {
        json!({"type": "assistant", "timestamp": at(s), "message": {"id": "t", "stop_reason": "tool_use",
               "content": [{"type": "tool_use", "name": "Bash", "input": {"command": cmd}}]}})
    }

    fn look(pattern: String, session: Option<&str>, since: u64, typed: &str) -> Look {
        Look { pattern, session: session.map(String::from), seen: None, since, typed: typed.into(), screen: String::new() }
    }

    const REPORT_MD: &str = "The cleanup is done.\n\n**Why it was so big**\n- It grew by 3 KB a day.\n- Nothing stopped it.\n\nSTATUS: DONE";

    #[test]
    fn claudes_last_message_is_the_answer_whatever_its_screen_shows() {
        let d = dir("claude");
        let pat = format!("{}/*/{{}}.jsonl", d.display());
        std::fs::create_dir_all(d.join("proj")).unwrap();
        let thought = json!({"type": "assistant", "timestamp": at(9), "message": {"id": "m2", "stop_reason": "end_turn",
                             "content": [{"type": "thinking", "thinking": "I'll verify what's still true first."}]}});
        let side = json!({"type": "assistant", "timestamp": at(8), "isSidechain": true,
                          "message": {"id": "s", "stop_reason": "end_turn", "content": [{"type": "text", "text": "a subagent's report"}]}});
        let lines = vec![
            user(0, "an older task"),
            says(1, "m0", "end_turn", "The older answer, long enough to be one.\n- a\n- b"),
            user(5, "CLAUDE.md is too large. Check why."),
            says(6, "m1", "tool_use", "I'll look at its history first."),
            runs(7, "git log"),
            side,
            thought,
            says(10, "m2", "end_turn", REPORT_MD),
            json!({"type": "system", "subtype": "turn_duration", "timestamp": at(10)}),
            json!({"type": "api-request-blob", "message": {"content": "a copy of the request"}}),
        ];
        log(&d.join("proj"), "aaaa-1.jsonl", &lines);
        let l = look(pat.clone(), Some("aaaa-1"), ms(5), "CLAUDE.md is too large. Check why.");
        assert_eq!(l.answer().unwrap().1, REPORT_MD);
        // a step that began after that turn has no answer yet, and one still at work neither
        assert!(look(pat.clone(), Some("aaaa-1"), ms(60), "the next prompt").answer().is_none());
        log(&d.join("proj"), "aaaa-2.jsonl", &lines[..5]);
        assert!(look(pat.clone(), Some("aaaa-2"), ms(5), "CLAUDE.md is too large. Check why.").answer().is_none());
        // broken off by an API error
        let mut broke = lines[..5].to_vec();
        broke.push(json!({"type": "assistant", "timestamp": at(11), "isApiErrorMessage": true,
                          "message": {"id": "e", "model": "<synthetic>", "stop_reason": "stop_sequence", "content": [{"type": "text", "text": "API Error: 529"}]}}));
        log(&d.join("proj"), "aaaa-3.jsonl", &broke);
        assert!(look(pat, Some("aaaa-3"), ms(5), "CLAUDE.md is too large. Check why.").answer().is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_message_that_only_points_at_the_one_before_brings_it_along() {
        let said = |v: &[Value]| last_answer(v.iter().rev().filter_map(|l| entry(l.to_string().as_bytes())).map(|(_, i)| i));
        let report = "The page is live in all nine languages.\n- The pictures load.\n- No errors.";
        // weft asked for the status line it left out
        let asked = [user(0, "go"), says(1, "a", "end_turn", report), user(2, "[weft] no STATUS line"), says(3, "b", "end_turn", "STATUS: DONE")];
        assert_eq!(said(&asked).as_deref(), Some(report));
        let points = [user(0, "go"), says(1, "a", "end_turn", report), user(2, "<task-notification>"), says(3, "b", "end_turn", "Saved to memory; the above stands.")];
        assert_eq!(said(&points).as_deref(), Some(format!("{report}\n\nSaved to memory; the above stands.").as_str()));
        // a short answer after a note on the way is an answer
        let short = [user(0, "push"), says(1, "a", "tool_use", "Pushing it now."), runs(2, "git push"), says(3, "b", "end_turn", "Pushed.")];
        assert_eq!(said(&short).as_deref(), Some("Pushed."));
        assert_eq!(said(&[user(0, "go"), says(1, "b", "end_turn", "STATUS: DONE")]), None, "nothing said");
        // one message in two lines of the log
        let two = [user(0, "go"), says(1, "a", "end_turn", "First part."), says(1, "a", "end_turn", "Second part.")];
        assert_eq!(said(&two).as_deref(), Some("First part.\n\nSecond part."));
    }

    #[test]
    fn an_agent_whose_session_has_no_name_yet_is_found_by_its_prompt() {
        let d = dir("codex");
        let pat = format!("{}/*/*/rollout-*{{}}.jsonl", d.display());
        std::fs::create_dir_all(d.join("12/22")).unwrap();
        let msg = |s: u64, role: &str, phase: &str, t: &str| {
            json!({"timestamp": at(s), "type": "response_item", "payload": {"type": "message", "role": role, "phase": phase, "id": format!("m{s}"),
                   "content": [{"type": "output_text", "text": t}]}})
        };
        let done = |s: u64, t: &str| json!({"timestamp": at(s), "type": "event_msg", "payload": {"type": "task_complete", "last_agent_message": t}});
        let begin = |s: u64| json!({"timestamp": at(s), "type": "event_msg", "payload": {"type": "task_started"}});
        let ask = "Rank the matchups by impressions.";
        let turn = |t: &str| vec![begin(1), msg(1, "user", "", ask), msg(2, "assistant", "commentary", "Reading the export."), msg(9, "assistant", "final_answer", t), done(9, t)];
        log(&d.join("12/22"), "rollout-2026-a.jsonl", &turn("Dignics 05 leads with 2,093 impressions, then Tenergy 05."));
        log(&d.join("12/22"), "rollout-2026-other.jsonl", &[begin(1), msg(1, "user", "", "Something else entirely."), done(3, "Else.")]);
        let (p, said) = look(pat.clone(), None, ms(1), ask).answer().unwrap();
        assert!(p.ends_with("rollout-2026-a.jsonl"));
        assert_eq!(said, "Dignics 05 leads with 2,093 impressions, then Tenergy 05.", "once, not twice");
        // two agents with the same prompt: the one whose answer is on this card's screen
        log(&d.join("12/22"), "rollout-2026-b.jsonl", &turn("No matchup reaches a thousand impressions in this export."));
        assert!(look(pat.clone(), None, ms(1), ask).answer().is_none(), "which of them is not known");
        let on = Look { screen: "• No matchup reaches a\n  thousand impressions in this\n  export.".into(), ..look(pat.clone(), None, ms(1), ask) };
        assert!(on.answer().unwrap().1.starts_with("No matchup"));
        // a turn that ended at a usage limit has no answer
        let none = json!({"timestamp": at(9), "type": "event_msg", "payload": {"type": "task_complete", "last_agent_message": null}});
        log(&d.join("12/22"), "rollout-2026-id9.jsonl", &[begin(1), msg(1, "user", "", ask), msg(2, "assistant", "commentary", "Reading."), none]);
        assert!(look(pat, Some("id9"), ms(1), ask).answer().is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn agys_transcript_is_read() {
        let step = |s: u64, src: &str, ty: &str, t: &str, calls: Value| {
            json!({"step_index": s, "source": src, "type": ty, "status": "DONE", "created_at": "2026-12-29T17:04:39Z", "content": t, "tool_calls": calls})
        };
        let cmd = json!([{"name": "run_command", "args": {"CommandLine": "ls"}}]);
        let turn = [
            step(0, "USER_EXPLICIT", "USER_INPUT", "<USER_REQUEST>\nupdate it please\n</USER_REQUEST>", Value::Null),
            step(1, "MODEL", "PLANNER_RESPONSE", "Checking the version.", cmd),
            step(2, "MODEL", "GENERIC", "Created At: …", Value::Null),
            step(3, "MODEL", "PLANNER_RESPONSE", "Updated to 1.4.\n\nSTATUS: DONE", Value::Null),
        ];
        let read = |v: &[Value]| last_answer(v.iter().rev().filter_map(|l| entry(l.to_string().as_bytes())).map(|(_, i)| i));
        assert_eq!(read(&turn).as_deref(), Some("Updated to 1.4.\n\nSTATUS: DONE"));
        assert_eq!(read(&turn[..3]), None, "its tool has answered, it has not");
    }

    #[test]
    fn an_old_result_is_found_by_its_prompt_up_to_the_next_one() {
        let d = dir("old");
        let pat = format!("{}/{{}}.jsonl", d.display());
        let commit = "[weft] Request: Commit the work you just did.";
        let lines = [
            user(0, "Shrink the rules file."),
            says(1, "a", "tool_use", "Measuring it."),
            runs(2, "wc -c CLAUDE.md"),
            says(3, "b", "end_turn", REPORT_MD),
            user(4, commit),
            says(5, "c", "end_turn", "Committed as `5f324e8`.\n- one file\n- no push"),
        ];
        log(&d, "s1.jsonl", &lines);
        assert_eq!(answer_to(&pat, "s1", "Shrink the rules file.", &[commit.into()]), Found::Said(REPORT_MD.into()));
        // (the commit it was asked for afterwards reported with a command: that is not this step's report)
        let mut more = lines.to_vec();
        more.insert(5, runs(4, "weft done <<'EOF'\n5f324e8\nEOF"));
        log(&d, "s3.jsonl", &more);
        assert_eq!(answer_to(&pat, "s3", "Shrink the rules file.", &[]), Found::Said(REPORT_MD.into()));
        assert_eq!(answer_to(&pat, "s1", "Never asked here at all.", &[]), Found::Nothing);
        let key = Key::of("B").unwrap();
        assert!(key.is_in("B") && key.is_in("<pasted_content id=\"2d46\">\nB\n</pasted_content>") && !key.is_in("Both are fine") && !key.is_in("A or C"));
        // what it reported with a command stays as it is
        let handed = [user(0, "Shrink the rules file."), runs(1, "weft done <<'EOF'\nShrunk.\nEOF"), says(2, "b", "end_turn", "Reported.")];
        log(&d, "s2.jsonl", &handed);
        assert_eq!(answer_to(&pat, "s2", "Shrink the rules file.", &[]), Found::Handed);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_log_is_read_from_its_end_across_chunks() {
        let d = dir("big");
        let p = d.join("big.jsonl");
        // (lines longer than a chunk, and ones cut by its edge)
        let wide = "x".repeat(CHUNK as usize + 77);
        let lines: Vec<String> = (0..9).map(|i| if i % 3 == 0 { format!("{i}{wide}") } else { format!("{i}-short") }).collect();
        std::fs::write(&p, lines.join("\n") + "\n").unwrap();
        let got: Vec<String> = Back::of(&p, BACK_MAX).map(|l| String::from_utf8(l).unwrap()).collect();
        assert!(got.iter().rev().eq(lines.iter()), "every line once, newest first");
        assert!(matches("rollout-**.jsonl", "rollout-2026-a.jsonl") && !matches("rollout-*.jsonl", "other.jsonl") && !matches("a*b*c", "acb"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
