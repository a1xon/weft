//! Links an agent wrote that its terminal shows without their address. Codex renders a markdown
//! link (`[Release ZIP](data/releases/atlas.zip)`) as its label alone, underlined, and in tmux it
//! sends no OSC 8 either: the screen holds no address to click. Its session log has them: the
//! running process keeps `~/.codex/sessions/…/rollout-*.jsonl` open, so the card's pane leads to
//! the file, and the file to every `[label](target)` the agent wrote. The page makes the labels it
//! shows clickable from that list (`term_links`); a local file opens with the desktop's program
//! for it (`open_link`), a web address in the browser.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tokio::sync::oneshot;

use super::Engine;
use crate::tmux;

/// At most this many links go to the page (the newest).
const LINKS_MAX: usize = 400;

/// What was read of one session log so far: up to where, the folder its links are relative to,
/// and the links (label, target) in the order they were written.
#[derive(Default)]
struct Seen {
    at: u64,
    cwd: Option<PathBuf>,
    links: Vec<(String, String)>,
}

/// Session logs grow to many MB: each is read once and then only what was added to it.
fn logs() -> &'static Mutex<HashMap<PathBuf, Seen>> {
    static LOGS: OnceLock<Mutex<HashMap<PathBuf, Seen>>> = OnceLock::new();
    LOGS.get_or_init(Default::default)
}

impl Engine {
    /// The links in the conversation of the agent behind card `id` (answered by itself: see
    /// `Engine::handle`).
    pub(super) fn cmd_term_links(&mut self, id: String, reply: Option<oneshot::Sender<Value>>) {
        let Some(reply) = reply else { return };
        let pane = self.rt.get(&id).filter(|r| r.alive).and_then(|r| r.pane.clone());
        let Some(pane) = pane else {
            let _ = reply.send(json!({"ok": true, "links": []}));
            return;
        };
        let dir = self.node(&id).map(|n| self.node_dir(n)).unwrap_or_else(|| self.boot.dir.clone());
        let sock = self.boot.sock.clone();
        tokio::spawn(async move {
            let (ok, pid) = tmux::run(&sock, &["display-message".into(), "-p".into(), "-t".into(), pane, "#{pane_pid}".into()]).await;
            let pid = pid.trim().parse::<u32>().ok().filter(|_| ok);
            let links = match pid {
                Some(pid) => tokio::task::spawn_blocking(move || links_of(pid, &dir)).await.unwrap_or_default(),
                None => Vec::new(),
            };
            let _ = reply.send(json!({"ok": true, "links": links}));
        });
    }

    /// Open what a link in a terminal points at: a file or folder on this machine with the
    /// desktop's program for it. (A web address the page opens itself.)
    pub(super) fn cmd_open_link(&mut self, path: String, id: Option<String>) -> Value {
        let base = id.and_then(|id| self.node(&id).map(|n| self.node_dir(n))).unwrap_or_default();
        match to_open(&path, &base) {
            Ok(p) => {
                let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
                let started = std::process::Command::new(opener)
                    .arg(&p)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn();
                match started {
                    Ok(_) => json!({"ok": true, "path": p}),
                    Err(e) => json!({"ok": false, "error": format!("{opener} did not start: {e}")}),
                }
            }
            Err(e) => json!({"ok": false, "error": e}),
        }
    }
}

/// What the target of a link opens, as it was written: `file:///x/a%20b.md`, `/x/a.rs#L12`, `docs/a.md`
/// (from `base`, the folder of the card; without one only a full path opens).
fn to_open(t: &str, base: &Path) -> Result<PathBuf, String> {
    openable(Path::new(&target(t, base).ok_or("no program opens that kind of link")?))
}

/// A path a link may open: one that is there, absolute, and no launcher (a `.desktop` file runs
/// the program it names).
fn openable(p: &Path) -> Result<PathBuf, String> {
    if !p.is_absolute() {
        return Err("not a full path".into());
    }
    if !p.exists() {
        return Err(format!("{} is not there (any more)", p.display()));
    }
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("desktop")) {
        return Err("a launcher is not opened from a link".into());
    }
    Ok(p.to_path_buf())
}

/// The links of the conversation the process `pid` (or one under it) has open, as
/// `[label, target]`, the newest last; a target on this machine as a full path.
fn links_of(pid: u32, dir: &Path) -> Vec<[String; 2]> {
    let Some(log) = session_log(pid) else { return Vec::new() };
    let mut all = logs().lock().unwrap_or_else(|e| e.into_inner());
    let r = all.entry(log.clone()).or_default();
    read_on(&log, r);
    let base = r.cwd.clone().unwrap_or_else(|| dir.to_path_buf());
    let start = r.links.len().saturating_sub(LINKS_MAX);
    r.links[start..].iter().filter_map(|(l, t)| Some([l.clone(), target(t, &base)?])).collect()
}

/// The Codex session log a process or one of its children (two levels down) holds open.
fn session_log(pid: u32) -> Option<PathBuf> {
    let mut look = vec![(pid, 0)];
    while let Some((p, depth)) = look.pop() {
        if let Ok(fds) = std::fs::read_dir(format!("/proc/{p}/fd")) {
            for fd in fds.flatten() {
                if let Ok(t) = std::fs::read_link(fd.path()) {
                    if is_codex_log(&t) {
                        return Some(t);
                    }
                }
            }
        }
        if depth < 2 {
            for kid in children(p) {
                look.push((kid, depth + 1));
            }
        }
    }
    None
}

fn is_codex_log(p: &Path) -> bool {
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    name.starts_with("rollout-") && name.ends_with(".jsonl") && p.to_string_lossy().contains("/sessions/")
}

fn children(pid: u32) -> Vec<u32> {
    let mut out = Vec::new();
    if let Ok(tasks) = std::fs::read_dir(format!("/proc/{pid}/task")) {
        for t in tasks.flatten() {
            if let Ok(s) = std::fs::read_to_string(t.path().join("children")) {
                out.extend(s.split_whitespace().filter_map(|x| x.parse::<u32>().ok()));
            }
        }
    }
    out
}

/// Read what was added to the log since the last look (whole lines only).
fn read_on(log: &Path, r: &mut Seen) {
    let Ok(mut f) = File::open(log) else { return };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if len < r.at {
        *r = Seen::default();
    }
    if len == r.at || f.seek(SeekFrom::Start(r.at)).is_err() {
        return;
    }
    let mut buf = Vec::with_capacity((len - r.at) as usize);
    if f.take(len - r.at).read_to_end(&mut buf).is_err() {
        return;
    }
    let Some(end) = buf.iter().rposition(|&b| b == b'\n') else { return };
    r.at += end as u64 + 1;
    for line in buf[..end].split(|&b| b == b'\n') {
        take_line(line, r);
    }
}

/// One line of the log: the folder the session works in, or what the agent said.
fn take_line(line: &[u8], r: &mut Seen) {
    let has = |w: &[u8]| line.windows(w.len()).any(|x| x == w);
    // (most of a log is tool output: only lines that can hold what is wanted are parsed)
    let meta = r.cwd.is_none() && has(b"\"session_meta\"");
    if !meta && !(has(b"](") && (has(b"\"assistant\"") || has(b"\"agent_message\""))) {
        return;
    }
    let Ok(v) = serde_json::from_slice::<Value>(line) else { return };
    let p = &v["payload"];
    if meta {
        if let Some(c) = p["cwd"].as_str() {
            r.cwd = Some(PathBuf::from(c));
        }
        return;
    }
    let mut texts: Vec<&str> = Vec::new();
    if p["type"] == "message" && p["role"] == "assistant" {
        if let Some(parts) = p["content"].as_array() {
            texts.extend(parts.iter().filter_map(|c| c["text"].as_str()));
        }
    } else if p["type"] == "agent_message" {
        texts.extend(p["message"].as_str());
    }
    for t in texts {
        for l in md_links(t) {
            // (the same link again moves to the end: the newest wins where two labels are alike)
            r.links.retain(|x| *x != l);
            r.links.push(l);
        }
    }
}

/// The `[label](target)` links in markdown, the label as a terminal shows it (no `code` or
/// **bold** marks). Images (`![..](..)`) are links too.
pub(super) fn md_links(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let b = text.as_bytes();
    let mut i = 0;
    while let Some(o) = text[i..].find('[').map(|k| i + k) {
        i = o + 1;
        let Some(c) = text[o + 1..].find(']').map(|k| o + 1 + k) else { break };
        let label = &text[o + 1..c];
        if label.contains('\n') || label.contains('[') || b.get(c + 1) != Some(&b'(') {
            continue;
        }
        let rest = &text[c + 2..];
        let (tgt, used) = if let Some(r) = rest.strip_prefix('<') {
            match r.find('>') {
                Some(e) if r[e + 1..].starts_with(')') => (&r[..e], e + 3),
                _ => continue,
            }
        } else {
            // (balanced parentheses inside the address, as in a Wikipedia link)
            let mut depth = 0;
            let mut end = None;
            for (k, ch) in rest.char_indices() {
                match ch {
                    '(' => depth += 1,
                    ')' if depth == 0 => {
                        end = Some(k);
                        break;
                    }
                    ')' => depth -= 1,
                    c if c.is_whitespace() => break,
                    _ => {}
                }
            }
            match end {
                Some(e) => (&rest[..e], e + 1),
                None => continue,
            }
        };
        let shown: String = label.chars().filter(|&ch| ch != '`' && ch != '*').collect::<String>().trim().to_string();
        let shown = shown.trim_matches('_').trim().to_string();
        if !shown.is_empty() && !tgt.is_empty() {
            out.push((shown, tgt.to_string()));
        }
        i = c + 2 + used;
    }
    out
}

/// Where a link goes: a web address as it is, a path on this machine as a full path (relative
/// to the session's folder; a `:12` or `#L12` line mark is left off when the file has no such
/// name). `None` = nothing a click could open.
fn target(t: &str, base: &Path) -> Option<String> {
    let low = t.to_ascii_lowercase();
    if low.starts_with("http://") || low.starts_with("https://") || low.starts_with("mailto:") {
        return Some(t.to_string());
    }
    if t.contains("://") && !low.starts_with("file://") {
        return None;
    }
    let raw = t.strip_prefix("file://").unwrap_or(t);
    let raw = pct_decode(raw);
    let raw = raw.strip_prefix("~/").map(|r| format!("{}/{r}", std::env::var("HOME").unwrap_or_default())).unwrap_or(raw);
    let full = |s: &str| if Path::new(s).is_absolute() { PathBuf::from(s) } else { base.join(s) };
    let p = full(&raw);
    if p.exists() {
        return Some(p.to_string_lossy().into_owned());
    }
    // file.rs:12, file.rs:12:3, file.rs#L12, file.rs#L12-L20
    let cut = raw.find("#L").map(|k| &raw[..k]).unwrap_or(&raw);
    let cut = strip_line_mark(cut);
    let p2 = full(cut);
    // (a file that is not there yet, or no more, still shows where it was meant to be)
    Some(if p2.exists() { p2 } else { p }.to_string_lossy().into_owned())
}

fn strip_line_mark(s: &str) -> &str {
    let mut s = s;
    for _ in 0..2 {
        match s.rsplit_once(':') {
            Some((a, n)) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => s = a,
            _ => break,
        }
    }
    s
}

fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

#[cfg(test)]
mod t {
    use super::*;

    #[test]
    fn reads_the_links_of_markdown_as_a_terminal_shows_their_labels() {
        let md = "**[Release ZIP](data/releases/kinematic-atlas.zip)** · [Launch guide](docs/KINEMATIC_ATLAS_RELEASE.md) · \
                  [`src/a b.rs`](</x/a b.rs>) see [wiki](https://en.wikipedia.org/wiki/Rust_(language)) [not a link] (x) ![img](/p.png)";
        assert_eq!(
            md_links(md),
            vec![
                ("Release ZIP".into(), "data/releases/kinematic-atlas.zip".into()),
                ("Launch guide".into(), "docs/KINEMATIC_ATLAS_RELEASE.md".into()),
                ("src/a b.rs".into(), "/x/a b.rs".into()),
                ("wiki".into(), "https://en.wikipedia.org/wiki/Rust_(language)".into()),
                ("img".into(), "/p.png".into()),
            ]
        );
    }

    #[test]
    fn a_target_is_a_full_path_or_a_web_address() {
        let base = std::env::temp_dir().join(format!("weft-links-{}", std::process::id()));
        std::fs::create_dir_all(base.join("src")).unwrap();
        std::fs::write(base.join("src/main.rs"), "").unwrap();
        let at = |s: &str| target(s, &base);
        assert_eq!(at("https://x.org/a").as_deref(), Some("https://x.org/a"));
        assert_eq!(at("src/main.rs:12").unwrap(), base.join("src/main.rs").to_string_lossy());
        assert_eq!(at("src/main.rs#L3-L9").unwrap(), base.join("src/main.rs").to_string_lossy());
        assert_eq!(at(&format!("file://{}/src/main.rs", base.display())).unwrap(), base.join("src/main.rs").to_string_lossy());
        assert_eq!(at("gone.md").unwrap(), base.join("gone.md").to_string_lossy());
        assert_eq!(at("ftp://x"), None);
        assert!(openable(&base.join("src/main.rs")).is_ok());
        assert!(openable(&base.join("gone.md")).is_err());
        assert!(openable(Path::new("src/main.rs")).is_err());
        // a link in a result comes as the agent wrote it
        std::fs::write(base.join("a b.md"), "x").unwrap();
        let there = Ok(base.join("a b.md"));
        assert_eq!(to_open(&format!("file://{}/a%20b.md#L12", base.display()), Path::new("")), there);
        assert_eq!(to_open("a b.md:12", &base), there);
        assert!(to_open("a b.md", Path::new("")).is_err(), "relative to no folder");
        assert!(to_open("vscode://file/x", &base).is_err());
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn a_log_is_read_on_from_where_it_was_left() {
        let base = std::env::temp_dir().join(format!("weft-log-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let log = base.join("rollout-x.jsonl");
        let meta = json!({"type": "session_meta", "payload": {"cwd": "/w"}});
        let said = |t: &str| json!({"type": "response_item", "payload": {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": t}]}});
        let tool = json!({"type": "response_item", "payload": {"type": "function_call_output", "output": "[x](y)"}});
        std::fs::write(&log, format!("{meta}\n{tool}\n{}\n", said("see [A](a.md)"))).unwrap();
        let mut r = Seen::default();
        read_on(&log, &mut r);
        assert_eq!(r.cwd.as_deref(), Some(Path::new("/w")));
        assert_eq!(r.links, vec![("A".to_string(), "a.md".to_string())]);
        // a line still being written is left for the next look
        let half = said("[B](b.md) and [A](a.md)").to_string();
        let mut f = std::fs::OpenOptions::new().append(true).open(&log).unwrap();
        std::io::Write::write_all(&mut f, &half.as_bytes()[..10]).unwrap();
        read_on(&log, &mut r);
        assert_eq!(r.links.len(), 1);
        std::io::Write::write_all(&mut f, &half.as_bytes()[10..]).unwrap();
        std::io::Write::write_all(&mut f, b"\n").unwrap();
        read_on(&log, &mut r);
        assert_eq!(r.links, vec![("B".to_string(), "b.md".to_string()), ("A".to_string(), "a.md".to_string())]);
        std::fs::remove_dir_all(&base).ok();
    }
}
