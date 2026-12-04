//! Text changed right on a page, written into the HTML file it came from: the edit mode of the
//! browser extension (`extension/edit.js`). The person clicks text on a page served from this
//! machine (or an HTML file opened from it) and types; the browser hands each text node that
//! changed here, with its text before and after and which of the page's text nodes with the same
//! text it is. weft finds that text run in the HTML files of the folder the page's server runs in
//! (the file the address names first) and replaces the part that changed, so a server that reloads
//! shows it at once. Only HTML: text a framework renders (a Vue template, translated strings, data)
//! goes to an agent instead (the marks box), and so does text found in no HTML file.
//!
//! A text run is what lies between two tags, as the browser shows it: entities read, white space
//! collapsed, trimmed. `{{ … }}` in it (a template's value) stands for any text; `{% … %}` and
//! `{# … #}` end a run like a tag does. Undo hands back what was put in, and where, with the text
//! on either side, so it is put back only where it still is.

use crate::{browser, model::home};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// One text node that changed on the page.
#[derive(Deserialize, Default, Debug, Clone)]
#[serde(default)]
pub struct Change {
    /// its text as the page had it, and as the person left it
    pub text: String,
    pub put: String,
    /// it is the `nth` (from 0) of the `count` text nodes of the page that had this text
    pub nth: usize,
    pub count: usize,
}

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
struct EditReq {
    url: String,
    changes: Vec<Change>,
    /// the place the person picked, when the text is in more than one: its file, and where in it
    /// the part that changed starts (bytes, as the places said)
    file: String,
    at: Option<usize>,
}

/// What was put into a file, where (byte offset in the file as it was left) and with which text on
/// either side: enough to take it back while it is still there.
#[derive(Deserialize, Serialize, Default, Debug, Clone, PartialEq)]
#[serde(default)]
pub struct Undo {
    pub file: String,
    pub at: usize,
    pub was: String,
    pub now: String,
    pub left: String,
    pub right: String,
}

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
struct UneditReq {
    url: String,
    undo: Vec<Undo>,
}

/// Files bigger than this are no page anyone edits by hand.
const MAX_FILE: u64 = 4 << 20;
/// At most this many HTML files of a folder are looked through.
const MAX_FILES: usize = 5000;
/// At most this many places are offered when the text is in several.
const MAX_PLACES: usize = 8;

// ------------------------------------------------------------------ the requests

/// Write the changes into the page's HTML file(s): all of them, or none.
pub fn edit(req: &Value) -> Value {
    let req: EditReq = match serde_json::from_value(req.clone()) {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": format!("not understood: {e}")}),
    };
    let site = match Site::of(&req.url) {
        Ok(s) => s,
        Err(e) => return json!({"ok": false, "why": "nowhere", "error": e}),
    };
    // (a file changed while this looked: once more, from what is there now)
    for _ in 0..3 {
        match site.apply(&req.changes, &req.file, req.at) {
            Err(Miss::Raced) => continue,
            Err(m) => return m.reply(&site),
            Ok(done) => return done,
        }
    }
    json!({"ok": false, "why": "changed", "error": "the file keeps changing: try again"})
}

/// Take changes back (the records `edit` gave), the last first.
pub fn unedit(req: &Value) -> Value {
    let req: UneditReq = match serde_json::from_value(req.clone()) {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": format!("not understood: {e}")}),
    };
    let site = match Site::of(&req.url) {
        Ok(s) => s,
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let mut files: Vec<(PathBuf, String, String)> = Vec::new();
    for u in req.undo.iter().rev() {
        let Some(path) = site.inside(Path::new(&u.file)) else {
            return json!({"ok": false, "error": format!("{} is not an HTML file of this page's folder", u.file)});
        };
        let i = match files.iter().position(|f| f.0 == path) {
            Some(i) => i,
            None => match std::fs::read_to_string(&path) {
                Ok(src) => {
                    files.push((path, src.clone(), src));
                    files.len() - 1
                }
                Err(e) => return json!({"ok": false, "error": format!("{}: {e}", u.file)}),
            },
        };
        match take_back(&files[i].2, u) {
            Some(s) => files[i].2 = s,
            None => {
                let shown = site.shown(&files[i].0);
                return json!({"ok": false, "error": format!("{shown} was changed since: it is not taken back")});
            }
        }
    }
    for (path, read, now) in &files {
        if let Err(e) = write_if_unchanged(path, read, now) {
            return json!({"ok": false, "error": e});
        }
    }
    let shown: Vec<String> = files.iter().map(|f| site.shown(&f.0)).collect();
    json!({"ok": true, "files": shown})
}

/// The file's text with `u` taken back: where it was put, if the text around is still the same,
/// else the one place that text is now.
fn take_back(src: &str, u: &Undo) -> Option<String> {
    let fits = |at: usize| {
        at <= src.len()
            && src.is_char_boundary(at)
            && src[at..].starts_with(&u.now)
            && src[..at].ends_with(&u.left)
            && src[at + u.now.len()..].starts_with(&u.right)
    };
    let at = if fits(u.at) {
        u.at
    } else {
        let whole = format!("{}{}{}", u.left, u.now, u.right);
        let mut found = src.match_indices(&whole);
        let first = found.next()?.0;
        if found.next().is_some() {
            return None;
        }
        first + u.left.len()
    };
    Some(format!("{}{}{}", &src[..at], u.was, &src[at + u.now.len()..]))
}

// ------------------------------------------------------------------ where the page's files are

/// The folder a page's files are in, and the file the address names.
struct Site {
    /// HTML files under this folder may be changed
    top: PathBuf,
    /// the page's own file, as its address names it (the first one that is there first)
    own: Vec<PathBuf>,
    /// a page opened from a file: that file alone
    single: bool,
}

impl Site {
    fn of(url: &str) -> Result<Site, String> {
        if let Some(p) = browser::file_path(url) {
            if !is_html(&p) || !p.is_file() {
                return Err("only HTML files are changed here".into());
            }
            let top = p.parent().map(Path::to_path_buf).unwrap_or_default();
            return Ok(Site { top, own: vec![p], single: true });
        }
        let Some(port) = browser::local_port(url) else {
            return Err("this page is not served from this computer: its files are not here".into());
        };
        let Some(pid) = browser::listener(port) else {
            return Err(format!("nothing on this computer serves port {port}"));
        };
        let Some(cwd) = browser::cwd_of(pid) else {
            return Err(format!("the folder of the server on :{port} is not known"));
        };
        if cwd == home() || cwd.parent().is_none() {
            return Err(format!("the server on :{port} runs in {}: too wide to look through", browser::tilde(&cwd)));
        }
        let top = browser::repo_root(&cwd).filter(|r| *r != home()).unwrap_or_else(|| cwd.clone());
        let own = own_files(&cwd, &top, &url_path(url));
        Ok(Site { top, own, single: false })
    }

    /// `p`, when it is an HTML file of this page's folder (`top`, or the page's own file).
    fn inside(&self, p: &Path) -> Option<PathBuf> {
        let real = p.canonicalize().ok()?;
        if !is_html(&real) || !real.is_file() {
            return None;
        }
        if self.single {
            return self.own.iter().any(|o| o.canonicalize().ok().as_ref() == Some(&real)).then_some(real);
        }
        real.starts_with(self.top.canonicalize().ok()?).then_some(real)
    }

    /// A file as the person reads it: from the page's folder.
    fn shown(&self, p: &Path) -> String {
        if self.single {
            return p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        }
        p.strip_prefix(&self.top).map(|r| r.display().to_string()).unwrap_or_else(|_| browser::tilde(p))
    }

    /// The files to look through: the page's own first, then every other HTML file of the folder.
    fn files(&self) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let others = if self.single { Vec::new() } else { html_files(&self.top) };
        for p in self.own.iter().chain(others.iter()) {
            if let Ok(real) = p.canonicalize() {
                if seen.insert(real) && std::fs::metadata(p).is_ok_and(|m| m.len() <= MAX_FILE) {
                    out.push(p.clone());
                }
            }
        }
        out
    }

    /// Find every change and write them all, or say why not.
    fn apply(&self, changes: &[Change], picked: &str, at: Option<usize>) -> Result<Value, Miss> {
        let mut files: Vec<Source> = Vec::new();
        let paths = match picked.trim() {
            "" => self.files(),
            f => vec![self.inside(Path::new(f)).ok_or(Miss::Picked)?],
        };
        let own_n = if picked.trim().is_empty() { self.own.iter().filter(|p| paths.contains(p)).count() } else { 1 };
        for p in paths {
            files.push(Source { path: p, src: None, pieces: None });
        }
        let mut puts: Vec<(usize, usize, usize, String)> = Vec::new(); // file, start, end, text
        for c in changes {
            let Some(h) = Hunk::of(c) else { continue };
            let spot = find(&mut files, own_n, c, &h, at)?;
            puts.push(spot);
        }
        if puts.is_empty() {
            return Ok(json!({"ok": true, "saved": [], "undo": []}));
        }
        // per file, front to back: no two may overlap
        puts.sort_by_key(|p| (p.0, p.1));
        if puts.windows(2).any(|w| w[0].0 == w[1].0 && w[1].1 < w[0].2) {
            return Err(Miss::Overlap);
        }
        let mut saved = Vec::new();
        let mut undo = Vec::new();
        let mut i = 0;
        while i < puts.len() {
            let f = puts[i].0;
            let src = files[f].src.clone().unwrap_or_default();
            let mut out = String::with_capacity(src.len() + 64);
            let mut last = 0;
            let mut recs = Vec::new();
            let mut line = 0;
            while i < puts.len() && puts[i].0 == f {
                let (_, start, end, ref text) = puts[i];
                out += &src[last..start];
                if line == 0 {
                    line = src[..start].matches('\n').count() + 1;
                }
                recs.push((out.len(), src[start..end].to_string(), text.clone()));
                out += text;
                last = end;
                i += 1;
            }
            out += &src[last..];
            let path = &files[f].path;
            write_if_unchanged(path, &src, &out).map_err(|_| Miss::Raced)?;
            let file = path.canonicalize().unwrap_or_else(|_| path.clone()).to_string_lossy().into_owned();
            for (at, was, now) in recs {
                let left = tail(&out[..at], 24).to_string();
                let right = head(&out[at + now.len()..], 24).to_string();
                undo.push(Undo { file: file.clone(), at, was, now, left, right });
            }
            saved.push(json!({"file": file, "shown": self.shown(path), "line": line}));
        }
        Ok(json!({"ok": true, "saved": saved, "undo": undo}))
    }
}

/// The path of an address, read (`/a%20b/` -> `/a b/`).
fn url_path(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let path = rest.find('/').map_or("/", |i| &rest[i..]);
    let path = path.split(['?', '#']).next().unwrap_or("/");
    browser::percent_decoded(path).unwrap_or_else(|| path.to_string())
}

/// The file a server most likely sends for `path`: under the folder it runs in, the repository's
/// top, or the folders sites are usually served from.
fn own_files(cwd: &Path, top: &Path, path: &str) -> Vec<PathBuf> {
    if path.split('/').any(|c| c == "..") {
        return Vec::new();
    }
    let rel = path.trim_start_matches('/');
    let last = rel.rsplit('/').next().unwrap_or("");
    let names: Vec<String> = if rel.is_empty() || rel.ends_with('/') {
        vec![format!("{rel}index.html"), format!("{rel}index.htm")]
    } else if is_html(Path::new(last)) {
        vec![rel.to_string()]
    } else if !last.contains('.') {
        vec![format!("{rel}.html"), format!("{rel}/index.html")]
    } else {
        Vec::new()
    };
    let mut bases = vec![cwd.to_path_buf(), top.to_path_buf()];
    for sub in ["public", "src", "static", "www", "site", "docs", "dist", "build", "_site", "out"] {
        bases.push(top.join(sub));
    }
    let real_top = top.canonicalize().unwrap_or_else(|_| top.to_path_buf());
    let mut out: Vec<PathBuf> = Vec::new();
    for b in bases {
        for n in &names {
            let p = b.join(n);
            if p.is_file() && p.canonicalize().is_ok_and(|r| r.starts_with(&real_top)) && !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

fn is_html(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"))
}

/// The HTML files of a folder: git's list when it is a repository (ignored files left out), else
/// a walk that skips hidden and dependency folders.
fn html_files(top: &Path) -> Vec<PathBuf> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(top)
        .args(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.html", "*.htm"])
        .stderr(std::process::Stdio::null())
        .output();
    if let Some(o) = out.ok().filter(|o| o.status.success()) {
        return o
            .stdout
            .split(|b| *b == 0)
            .filter(|s| !s.is_empty())
            .map(|s| top.join(String::from_utf8_lossy(s).as_ref()))
            .filter(|p| p.is_file())
            .take(MAX_FILES)
            .collect();
    }
    let mut found = Vec::new();
    let mut dirs = vec![(top.to_path_buf(), 0)];
    while let Some((d, depth)) = dirs.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() {
                if depth < 8 && !name.starts_with('.') && !matches!(name.as_str(), "node_modules" | "target" | "vendor" | "bower_components") {
                    dirs.push((e.path(), depth + 1));
                }
            } else if t.is_file() && is_html(Path::new(&name)) {
                found.push(e.path());
                if found.len() >= MAX_FILES {
                    return found;
                }
            }
        }
    }
    found.sort();
    found
}

/// Write `now` over a file that still holds `read`.
fn write_if_unchanged(path: &Path, read: &str, now: &str) -> Result<(), String> {
    let shown = path.display();
    match std::fs::read_to_string(path) {
        Ok(cur) if cur == read => std::fs::write(path, now).map_err(|e| format!("{shown}: {e}")),
        Ok(_) => Err(format!("{shown} changed meanwhile")),
        Err(e) => Err(format!("{shown}: {e}")),
    }
}

fn head(s: &str, n: usize) -> &str {
    let mut end = n.min(s.len());
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn tail(s: &str, n: usize) -> &str {
    let mut start = s.len().saturating_sub(n);
    while !s.is_char_boundary(start) {
        start += 1;
    }
    &s[start..]
}

// ------------------------------------------------------------------ why a change was not written

enum Miss {
    /// in no HTML file
    None,
    /// in more than one place: file, line, and where the part that changed starts (bytes)
    Places(Vec<(PathBuf, usize, usize)>),
    /// the text is there, but the part changed is filled in by a template
    Dynamic,
    /// two changes of one save in the same place
    Overlap,
    /// the picked file is not one of the page's folder
    Picked,
    /// a file changed while it was looked at
    Raced,
}

impl Miss {
    fn reply(&self, site: &Site) -> Value {
        match self {
            Miss::None => json!({"ok": false, "why": "none", "error": "this text is in none of the page's HTML files"}),
            Miss::Places(p) => {
                let places: Vec<Value> = p
                    .iter()
                    .take(MAX_PLACES)
                    .map(|(f, line, at)| json!({"file": f.canonicalize().unwrap_or_else(|_| f.clone()), "shown": site.shown(f), "line": line, "at": at}))
                    .collect();
                json!({"ok": false, "why": "places", "error": format!("this text is in {} places", p.len()), "places": places, "total": p.len()})
            }
            Miss::Dynamic => json!({"ok": false, "why": "dynamic", "error": "a template fills in the part that changed"}),
            Miss::Overlap => json!({"ok": false, "why": "none", "error": "two changes fall on the same text"}),
            Miss::Picked => json!({"ok": false, "why": "nowhere", "error": "that file is not one of this page's"}),
            Miss::Raced => json!({"ok": false, "why": "changed", "error": "the file changed meanwhile: try again"}),
        }
    }
}

// ------------------------------------------------------------------ what changed in a text node

/// A change as the browser shows text: the run of the old text that changed and what replaces it.
#[derive(Debug, PartialEq)]
struct Hunk {
    /// the old text, as a browser shows it
    text: Vec<char>,
    from: usize,
    to: usize,
    put: String,
}

impl Hunk {
    /// None when nothing a browser shows changed (white space only).
    fn of(c: &Change) -> Option<Hunk> {
        let old = shown(&c.text);
        let new = shown(&c.put);
        if old == new {
            return None;
        }
        let pre = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
        let room = old.len().min(new.len()) - pre;
        let post = old.iter().rev().zip(new.iter().rev()).take(room).take_while(|(a, b)| a == b).count();
        Some(Hunk { from: pre, to: old.len() - post, put: new[pre..new.len() - post].iter().collect(), text: old })
    }
}

fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c' | '\u{a0}')
}

/// Text as a browser shows it: white space collapsed to one space, trimmed.
fn shown(s: &str) -> Vec<char> {
    let mut out: Vec<char> = Vec::with_capacity(s.len());
    for c in s.chars() {
        if is_space(c) {
            if out.last().is_some_and(|l| *l != ' ') {
                out.push(' ');
            }
        } else {
            out.push(c);
        }
    }
    if out.last() == Some(&' ') {
        out.pop();
    }
    out
}

// ------------------------------------------------------------------ the text runs of an HTML file

struct Source {
    path: PathBuf,
    src: Option<String>,
    pieces: Option<Vec<Piece>>,
}

impl Source {
    /// Its text runs, read when first asked (None: not readable or no text).
    fn pieces(&mut self) -> &[Piece] {
        if self.pieces.is_none() {
            let src = self.src.get_or_insert_with(|| std::fs::read_to_string(&self.path).unwrap_or_default());
            self.pieces = Some(pieces(src));
        }
        self.pieces.as_deref().unwrap_or(&[])
    }

    fn holds_any(&mut self, words: &[String]) -> bool {
        let src = self.src.get_or_insert_with(|| std::fs::read_to_string(&self.path).unwrap_or_default());
        words.is_empty() || words.iter().any(|w| src.contains(w.as_str()))
    }
}

/// A run of text between two tags, as a browser shows it.
#[derive(Debug, Default)]
struct Piece {
    text: Vec<char>,
    /// where in the file each character of `text` is (bytes)
    at: Vec<(usize, usize)>,
    /// the template values in the run: before which character, and where in the file (bytes)
    holes: Vec<(usize, usize, usize)>,
}

/// Tags whose content is no text of the page (or, `title`, none in its body).
const NOT_TEXT: &[&str] = &["script", "style", "title", "textarea", "noscript", "xmp", "iframe"];

fn pieces(src: &str) -> Vec<Piece> {
    let b = src.as_bytes();
    let mut out = Vec::new();
    let mut raw: Vec<(char, usize, usize)> = Vec::new();
    let mut holes: Vec<(usize, usize, usize)> = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c == b'<' {
            if b[i..].starts_with(b"<!--") {
                flush(&mut raw, &mut holes, &mut out);
                i = find_at(b, i + 4, b"-->").map_or(b.len(), |e| e + 3);
                continue;
            }
            if b.get(i + 1).is_some_and(|n| n.is_ascii_alphabetic() || matches!(n, b'/' | b'!' | b'?' | b'%')) {
                flush(&mut raw, &mut holes, &mut out);
                let end = tag_end(b, i);
                let tag = src.get(i + 1..end.saturating_sub(1).max(i + 1)).unwrap_or("");
                i = end;
                let name: String = tag.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-').collect::<String>().to_ascii_lowercase();
                if NOT_TEXT.contains(&name.as_str()) && !tag.trim_end().ends_with('/') {
                    let close = format!("</{name}");
                    i = find_ci(b, i, close.as_bytes()).map_or(b.len(), |e| tag_end(b, e));
                }
                continue;
            }
        }
        if c == b'{' {
            match b.get(i + 1) {
                Some(b'{') => {
                    if let Some(e) = find_at(b, i + 2, b"}}") {
                        holes.push((raw.len(), i, e + 2));
                        i = e + 2;
                        continue;
                    }
                }
                Some(b'%') | Some(b'#') => {
                    let close: &[u8] = if b[i + 1] == b'%' { b"%}" } else { b"#}" };
                    if let Some(e) = find_at(b, i + 2, close) {
                        flush(&mut raw, &mut holes, &mut out);
                        i = e + 2;
                        continue;
                    }
                }
                _ => {}
            }
        }
        if c == b'&' {
            if let Some((ch, len)) = entity(&src[i..]) {
                raw.push((ch, i, i + len));
                i += len;
                continue;
            }
        }
        let ch = src[i..].chars().next().unwrap_or('\u{fffd}');
        raw.push((ch, i, i + ch.len_utf8()));
        i += ch.len_utf8().max(1);
    }
    flush(&mut raw, &mut holes, &mut out);
    out
}

/// The run read so far, as a browser shows it (white space collapsed, trimmed), kept when it has text.
fn flush(raw: &mut Vec<(char, usize, usize)>, holes: &mut Vec<(usize, usize, usize)>, out: &mut Vec<Piece>) {
    let mut p = Piece::default();
    let mut h = 0;
    for (k, &(ch, s, e)) in raw.iter().enumerate() {
        while h < holes.len() && holes[h].0 == k {
            p.holes.push((p.text.len(), holes[h].1, holes[h].2));
            h += 1;
        }
        if is_space(ch) {
            // (a template value right before: the space before it stands for this one too, and
            // never for the value)
            let after_hole = p.holes.last().is_some_and(|x| x.0 == p.text.len());
            match p.text.last() {
                Some(' ') if after_hole => {}
                // (one space for the whole run: it stands for all of it)
                Some(' ') => p.at.last_mut().unwrap().1 = e,
                Some(_) => {
                    p.text.push(' ');
                    p.at.push((s, e));
                }
                None => {}
            }
        } else {
            p.text.push(ch);
            p.at.push((s, e));
        }
    }
    for &(_, s, e) in &holes[h..] {
        p.holes.push((p.text.len(), s, e));
    }
    if p.text.last() == Some(&' ') {
        p.text.pop();
        p.at.pop();
        let n = p.text.len();
        for x in p.holes.iter_mut() {
            x.0 = x.0.min(n);
        }
    }
    if p.text.iter().any(|c| !is_space(*c)) {
        out.push(p);
    }
    raw.clear();
    holes.clear();
}

fn find_at(b: &[u8], from: usize, what: &[u8]) -> Option<usize> {
    (from <= b.len()).then(|| b[from..].windows(what.len()).position(|w| w == what).map(|p| p + from)).flatten()
}

fn find_ci(b: &[u8], from: usize, what: &[u8]) -> Option<usize> {
    (from <= b.len()).then(|| b[from..].windows(what.len()).position(|w| w.eq_ignore_ascii_case(what)).map(|p| p + from)).flatten()
}

/// Past the `>` that ends the tag at `i` (quoted attribute values may hold `>`).
fn tag_end(b: &[u8], i: usize) -> usize {
    let mut q = 0u8;
    for (k, &c) in b.iter().enumerate().skip(i + 1) {
        match (q, c) {
            (0, b'"') | (0, b'\'') => q = c,
            (0, b'>') => return k + 1,
            (x, c) if x == c => q = 0,
            _ => {}
        }
    }
    b.len()
}

/// The character an entity at the start of `s` stands for, and how long the entity is.
fn entity(s: &str) -> Option<(char, usize)> {
    let end = s.bytes().take(12).position(|b| b == b';')?;
    let name = s.get(1..end)?;
    let ch = if let Some(num) = name.strip_prefix('#') {
        let n = match num.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => num.parse().ok()?,
        };
        char::from_u32(n)?
    } else {
        match name {
            "amp" => '&',
            "lt" => '<',
            "gt" => '>',
            "quot" => '"',
            "apos" => '\'',
            "nbsp" => '\u{a0}',
            "shy" => '\u{ad}',
            "mdash" => '—',
            "ndash" => '–',
            "hellip" => '…',
            "laquo" => '«',
            "raquo" => '»',
            "lsaquo" => '‹',
            "rsaquo" => '›',
            "lsquo" => '‘',
            "rsquo" => '’',
            "sbquo" => '‚',
            "ldquo" => '“',
            "rdquo" => '”',
            "bdquo" => '„',
            "bull" => '•',
            "middot" => '·',
            "copy" => '©',
            "reg" => '®',
            "trade" => '™',
            "deg" => '°',
            "times" => '×',
            "divide" => '÷',
            "plusmn" => '±',
            "euro" => '€',
            "pound" => '£',
            "yen" => '¥',
            "cent" => '¢',
            "sect" => '§',
            "para" => '¶',
            "auml" => 'ä',
            "ouml" => 'ö',
            "uuml" => 'ü',
            "Auml" => 'Ä',
            "Ouml" => 'Ö',
            "Uuml" => 'Ü',
            "szlig" => 'ß',
            "eacute" => 'é',
            "egrave" => 'è',
            "ecirc" => 'ê',
            "aacute" => 'á',
            "agrave" => 'à',
            "acirc" => 'â',
            "ccedil" => 'ç',
            "iacute" => 'í',
            "oacute" => 'ó',
            "uacute" => 'ú',
            "ntilde" => 'ñ',
            "Eacute" => 'É',
            "larr" => '←',
            "rarr" => '→',
            "uarr" => '↑',
            "darr" => '↓',
            "check" => '✓',
            "hearts" => '♥',
            "star" => '☆',
            "frac12" => '½',
            "frac14" => '¼',
            "frac34" => '¾',
            "thinsp" => '\u{2009}',
            "ensp" => '\u{2002}',
            "emsp" => '\u{2003}',
            "zwj" => '\u{200d}',
            "zwnj" => '\u{200c}',
            _ => return None,
        }
    };
    Some((ch, end + 1))
}

/// Text put into an HTML file: shown as typed.
fn html_text(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

// ------------------------------------------------------------------ finding the change

/// Where the run of a text node lies in a piece: for each of the piece's fixed parts (between the
/// template values) where it starts in the text, where in the piece, and how long it is. None when
/// the piece cannot be that text.
fn align(t: &[char], p: &Piece) -> Option<Vec<(usize, usize, usize)>> {
    // the fixed parts (a run of template values is one)
    let mut cuts: Vec<usize> = p.holes.iter().map(|h| h.0).collect();
    cuts.dedup();
    if cuts.is_empty() {
        return (t == p.text.as_slice()).then(|| vec![(0, 0, t.len())]);
    }
    let mut lits: Vec<(usize, usize)> = Vec::new();
    let mut s = 0;
    for &c in &cuts {
        lits.push((s, c));
        s = c;
    }
    lits.push((s, p.text.len()));
    let part = |k: usize| &p.text[lits[k].0..lits[k].1];
    let first = part(0);
    let last = part(lits.len() - 1);
    if first.len() + last.len() > t.len() || !t.starts_with(first) || !t.ends_with(last) {
        return None;
    }
    let mut out = vec![(0, lits[0].0, first.len())];
    let mut at = first.len();
    let end = t.len() - last.len();
    for &(ps, pe) in &lits[1..lits.len() - 1] {
        let lit = &p.text[ps..pe];
        let found = if lit.is_empty() { Some(0) } else { t[at..end].windows(lit.len()).position(|w| w == lit) }?;
        out.push((at + found, ps, lit.len()));
        at += found + lit.len();
    }
    out.push((end, lits[lits.len() - 1].0, last.len()));
    Some(out)
}

/// The bytes of the file a hunk covers in a piece it aligns with, or Dynamic when the part that
/// changed is (also) a template's value.
fn bytes_of(p: &Piece, parts: &[(usize, usize, usize)], h: &Hunk) -> Result<(usize, usize), Miss> {
    for (k, &(ts, ps, len)) in parts.iter().enumerate() {
        if h.from < ts || h.to > ts + len {
            continue;
        }
        let a = ps + (h.from - ts);
        let b = ps + (h.to - ts);
        if b > a {
            return Ok((p.at[a].0, p.at[b - 1].1));
        }
        // put in, nothing taken out: before the character it goes before, or after the one before it
        if h.from < ts + len {
            return Ok((p.at[a].0, p.at[a].0));
        }
        if len > 0 {
            return Ok((p.at[a - 1].1, p.at[a - 1].1));
        }
        // (an empty part: right after the template value before it, or before the first)
        let byte = if k == 0 { p.holes.first().map_or(0, |x| x.1) } else { p.holes.iter().rfind(|x| x.0 == ps).map_or(0, |x| x.2) };
        return Ok((byte, byte));
    }
    Err(Miss::Dynamic)
}

/// Where a change goes: the one place its text node is in the page's own file (by its order among
/// the page's nodes with that text when the file has as many), else in the folder's HTML files; or
/// the place the person picked (`pick`: where the part that changed starts).
fn find(files: &mut [Source], own_n: usize, c: &Change, h: &Hunk, pick: Option<usize>) -> Result<(usize, usize, usize, String), Miss> {
    // (a file without any of the text's longer words cannot hold it)
    let words: Vec<String> = h
        .text
        .iter()
        .collect::<String>()
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 4)
        .map(str::to_string)
        .collect();
    // (file, the bytes the change covers there)
    type Hit = (usize, Result<(usize, usize), Miss>);
    let mut own: Vec<Hit> = Vec::new();
    let mut rest: Vec<Hit> = Vec::new();
    for (f, file) in files.iter_mut().enumerate() {
        if f >= own_n && !own.is_empty() {
            break;
        }
        if !file.holds_any(&words) {
            continue;
        }
        for p in file.pieces() {
            if let Some(parts) = align(&h.text, p) {
                let hit = (f, bytes_of(p, &parts, h));
                if f < own_n { own.push(hit) } else { rest.push(hit) }
            }
        }
        // (the page's own file is the first that is there: one is enough)
        if f < own_n && !own.is_empty() {
            break;
        }
    }
    let hits = if own.is_empty() { rest } else { own };
    let picked = pick.and_then(|at| hits.iter().position(|(_, r)| r.as_ref().is_ok_and(|b| b.0 == at)));
    let pick = match hits.len() {
        0 => return Err(Miss::None),
        _ if picked.is_some() => picked.unwrap_or(0),
        1 => 0,
        n if n == c.count && c.nth < n && hits.iter().all(|x| x.0 == hits[0].0) => c.nth,
        _ => {
            let places = hits
                .iter()
                .map(|(f, r)| {
                    let src = files[*f].src.as_deref().unwrap_or("");
                    let at = r.as_ref().map_or(0, |b| b.0).min(src.len());
                    (files[*f].path.clone(), src[..at].matches('\n').count() + 1, at)
                })
                .collect();
            return Err(Miss::Places(places));
        }
    };
    let (f, r) = hits.into_iter().nth(pick).unwrap();
    let (start, end) = r?;
    Ok((f, start, end, html_text(&h.put)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(text: &str, put: &str) -> Change {
        Change { text: text.into(), put: put.into(), nth: 0, count: 1 }
    }

    /// `src` with one change made, as `find` places it among `files` (the first `own_n` the page's).
    fn edited(srcs: &[&str], own_n: usize, c: &Change) -> Result<Vec<String>, String> {
        picked(srcs, own_n, c, None)
    }

    fn picked(srcs: &[&str], own_n: usize, c: &Change, pick: Option<usize>) -> Result<Vec<String>, String> {
        let mut files: Vec<Source> = srcs
            .iter()
            .enumerate()
            .map(|(i, s)| Source { path: PathBuf::from(format!("/f{i}.html")), src: Some(s.to_string()), pieces: None })
            .collect();
        let h = Hunk::of(c).ok_or("no change")?;
        match find(&mut files, own_n, c, &h, pick) {
            Ok((f, a, b, put)) => {
                let mut out: Vec<String> = srcs.iter().map(|s| s.to_string()).collect();
                out[f] = format!("{}{}{}", &srcs[f][..a], put, &srcs[f][b..]);
                Ok(out)
            }
            Err(Miss::None) => Err("none".into()),
            Err(Miss::Dynamic) => Err("dynamic".into()),
            Err(Miss::Places(p)) => Err(format!("places {}", p.iter().map(|(f, l, a)| format!("{}:{l}@{a}", f.display())).collect::<Vec<_>>().join(" "))),
            Err(_) => Err("other".into()),
        }
    }

    fn one(src: &str, text: &str, put: &str) -> Result<String, String> {
        edited(&[src], 1, &change(text, put)).map(|v| v[0].clone())
    }

    #[test]
    fn a_word_typed_into_a_text_goes_into_the_file_where_that_text_is() {
        let src = "<main>\n  <h1>Plans</h1>\n  <p id=fine>Prices without tax.</p>\n</main>";
        assert_eq!(one(src, "Prices without tax.", "Prices including tax.").unwrap(), src.replace("without", "including"));
        assert_eq!(one(src, "Plans", "Our plans").unwrap(), src.replace(">Plans<", ">Our plans<"));
        // deleted, and put at the very end
        assert_eq!(one(src, "Prices without tax.", "Prices.").unwrap(), src.replace("Prices without tax.", "Prices."));
        assert_eq!(one(src, "Plans", "Plans!").unwrap(), src.replace(">Plans<", ">Plans!<"));
        assert_eq!(one(src, "Plans", "").unwrap(), src.replace(">Plans<", "><"));
    }

    #[test]
    fn white_space_and_entities_are_read_as_a_browser_shows_them() {
        // a run over several lines: the text node keeps the file's line breaks, the page shows spaces
        let src = "<p>\n    Fast &amp; fair\n    pricing&nbsp;for&nbsp;teams\n</p>";
        assert_eq!(
            one(src, "\n    Fast & fair\n    pricing\u{a0}for\u{a0}teams\n", "\n    Fast & fair\n    pricing for small teams\n").unwrap(),
            "<p>\n    Fast &amp; fair\n    pricing&nbsp;for&nbsp;small teams\n</p>"
        );
        // what is typed is written as HTML text
        assert_eq!(one("<b>Tom</b>", "Tom", "Tom & <Jerry>").unwrap(), "<b>Tom &amp; &lt;Jerry&gt;</b>");
        // an umlaut written as an entity, changed after it
        assert_eq!(one("<p>Gr&uuml;&szlig;e</p>", "Grüße", "Grüße!").unwrap(), "<p>Gr&uuml;&szlig;e!</p>");
        // only white space changed: nothing to write
        assert!(Hunk::of(&change("a b", "a  b ")).is_none());
    }

    #[test]
    fn scripts_styles_comments_and_attributes_are_not_text() {
        let src = r#"<head><title>Later</title><style>.a>b{}</style></head><body><!-- Later -->
<script>if (a < b) document.write("Later")</script><a title="x > Later">Later</a></body>"#;
        assert_eq!(one(src, "Later", "Soon").unwrap(), src.replace(">Later</a>", ">Soon</a>"));
        let p = pieces(src);
        assert_eq!(p.len(), 1, "{p:?}");
    }

    #[test]
    fn the_same_text_twice_in_the_page_file_is_told_apart_by_its_order() {
        let src = "<nav><a>Docs</a></nav><footer><a>Docs</a></footer>";
        let mut c = change("Docs", "Manual");
        c.count = 2;
        c.nth = 1;
        assert_eq!(edited(&[src], 1, &c).unwrap()[0], "<nav><a>Docs</a></nav><footer><a>Manual</a></footer>");
        // the page shows it once, the file has it twice (a part the page hides): ask
        c.count = 1;
        c.nth = 0;
        assert_eq!(edited(&[src], 1, &c).unwrap_err(), "places /f0.html:1@8 /f0.html:1@33");
        // the place the person picked
        assert_eq!(picked(&[src], 1, &c, Some(33)).unwrap()[0], "<nav><a>Docs</a></nav><footer><a>Manual</a></footer>");
        assert_eq!(picked(&[src], 1, &c, Some(8)).unwrap()[0], "<nav><a>Manual</a></nav><footer><a>Docs</a></footer>");
    }

    #[test]
    fn the_page_file_comes_before_the_other_files_of_the_folder() {
        let page = "<footer>© 2025 Shop</footer>";
        let other = "<footer>© 2025 Shop</footer>";
        let c = change("© 2025 Shop", "© 2026 Shop");
        assert_eq!(edited(&[page, other], 1, &c).unwrap(), vec!["<footer>© 2026 Shop</footer>", other]);
        // the page's own file unknown: in two files, the person picks
        assert_eq!(edited(&[page, other], 0, &c).unwrap_err(), "places /f0.html:1@14 /f1.html:1@14");
        // only in another file: that one
        assert_eq!(edited(&["<p>x</p>", other], 1, &c).unwrap(), vec!["<p>x</p>", "<footer>© 2026 Shop</footer>"]);
        // in none
        assert_eq!(edited(&["<p>x</p>"], 1, &change("Built with Vue", "Built")).unwrap_err(), "none");
    }

    #[test]
    fn a_template_value_stands_for_any_text_and_is_never_written_over() {
        let src = "<p>Hello {{ user.name }}, welcome back!</p>{% if x %}<p>Total: {{ n }} items</p>{% endif %}";
        assert_eq!(one(src, "Hello Piet, welcome back!", "Hello Piet, good to see you!").unwrap(), src.replace("welcome back!", "good to see you!"));
        assert_eq!(one(src, "Hello Piet, welcome back!", "Hi Piet, welcome back!").unwrap(), src.replace("<p>Hello {{", "<p>Hi {{"));
        // typed right before and right after the value: next to it, not into it
        assert_eq!(one(src, "Total: 3 items", "Total: ~3 items").unwrap(), src.replace("Total: {{ n }}", "Total: ~{{ n }}"));
        assert_eq!(one(src, "Total: 3 items", "Total: 3 more items").unwrap(), src.replace("{{ n }} items", "{{ n }} more items"));
        // the value itself changed: the file cannot say that
        assert_eq!(one(src, "Hello Piet, welcome back!", "Hello Anna, welcome back!").unwrap_err(), "dynamic");
    }

    #[test]
    fn undo_takes_back_only_what_is_still_there() {
        let u = Undo { file: String::new(), at: 9, was: "Plans".into(), now: "Our plans".into(), left: "<h1>".into(), right: "</h1>".into() };
        assert_eq!(take_back("<main><h1>Our plans</h1>", &Undo { at: 10, ..u.clone() }).unwrap(), "<main><h1>Plans</h1>");
        // moved by an edit before it: found by the text around it
        assert_eq!(take_back("<main>\n<h1>Our plans</h1>", &u).unwrap(), "<main>\n<h1>Plans</h1>");
        // changed since, or there twice: left alone
        assert!(take_back("<h1>Our new plans</h1>", &u).is_none());
        assert!(take_back("<h1>Our plans</h1><h1>Our plans</h1>", &Undo { at: 0, ..u.clone() }).is_none());
    }

    #[test]
    fn a_page_address_names_its_file_under_the_folder_it_is_served_from() {
        let tmp = std::env::temp_dir().join(format!("weft-pageedit-{}", std::process::id()));
        let web = tmp.join("web");
        std::fs::create_dir_all(web.join("blog")).unwrap();
        std::fs::create_dir_all(tmp.join("public")).unwrap();
        for f in ["web/index.html", "web/blog/index.html", "web/about.html", "public/team.html"] {
            std::fs::write(tmp.join(f), "<p>x</p>").unwrap();
        }
        assert_eq!(url_path("http://127.0.0.1:8000/blog/My%20Post.html?x=1#top"), "/blog/My Post.html");
        assert_eq!(own_files(&web, &tmp, "/"), vec![web.join("index.html")]);
        assert_eq!(own_files(&web, &tmp, "/blog/"), vec![web.join("blog/index.html")]);
        assert_eq!(own_files(&web, &tmp, "/about"), vec![web.join("about.html")]);
        assert_eq!(own_files(&web, &tmp, "/team.html"), vec![tmp.join("public/team.html")]);
        assert!(own_files(&web, &tmp, "/../etc/passwd").is_empty());
        let mut all = html_files(&tmp);
        all.sort();
        assert_eq!(all.len(), 4);
        // a whole write: written, then taken back
        let site = Site { top: tmp.clone(), own: vec![web.join("about.html")], single: false };
        std::fs::write(web.join("about.html"), "<h1>About us</h1>\n<p>We make tea.</p>").unwrap();
        let r = site.apply(&[change("We make tea.", "We make green tea.")], "", None).unwrap_or_else(|_| panic!("not applied"));
        assert_eq!(std::fs::read_to_string(web.join("about.html")).unwrap(), "<h1>About us</h1>\n<p>We make green tea.</p>");
        assert_eq!((r["saved"][0]["shown"].as_str(), r["saved"][0]["line"].as_u64()), (Some("web/about.html"), Some(2)));
        let undo: Vec<Undo> = serde_json::from_value(r["undo"].clone()).unwrap();
        let back = take_back(&std::fs::read_to_string(web.join("about.html")).unwrap(), &undo[0]).unwrap();
        assert_eq!(back, "<h1>About us</h1>\n<p>We make tea.</p>");
        // a file outside the folder is never one to write
        assert!(site.inside(Path::new("/etc/hostname")).is_none());
        assert!(site.inside(&web.join("about.html")).is_some());
        std::fs::remove_dir_all(&tmp).ok();
    }
}
