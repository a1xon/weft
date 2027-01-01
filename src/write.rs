//! Writing with a model on this machine. The scratchpad beside a card's terminal (web/js/96-editor.js)
//! and the write menu of the page editor (extension/edit.js) ask a model that ollama serves here to
//! rephrase, shorten, fix, explain or answer a text, or to write titles, a search snippet or a pitch
//! for it. Nothing leaves the machine and nothing is billed. It is slow on a PC without a big GPU
//! (a few tokens a second, and a minute or two to read a model into memory), so the scratchpad shows
//! the answer as it comes.
//!
//! ollama is asked over plain HTTP/1.0 (`/api/chat`, one JSON object a line). An HTTP/1.0 answer is
//! its body up to the end of the connection, never chunked, so a socket and a line split are the
//! whole client: weft has no HTTP client and needs none for this.

use serde_json::{json, Value};

/// What a text can be asked for: (key, the instruction). The scratchpad's ring and the page
/// editor's write menu name these keys; `custom` is the person's own instruction (`Ask::how`).
pub const ACTIONS: &[(&str, &str)] = &[
    ("rephrase", "Rewrite the text so that it reads clearly and naturally: the same meaning, every fact kept, about the same length."),
    ("shorter", "Make the text shorter: keep every fact, number and instruction, drop everything else."),
    ("fix", "Correct the spelling, grammar and punctuation of the text. Change nothing else: keep its wording, tone and layout."),
    (
        "explain",
        "Explain in plain words what the text says, for someone who did not write it: what it means, and what the reader has to decide or do, if anything.",
    ),
    (
        "answer",
        "The text comes from a coding agent that works for the person: a report, questions or a request. Write the person's reply to the agent, as the person, in the first person: answer each question briefly and plainly, in the order asked. Where the agent recommends an option, take it unless the text gives a reason not to. Mark an answer you are unsure of with (check).",
    ),
    (
        "prompt",
        "Turn the text (notes) into a clear instruction for a coding agent: what to do, where, and what counts as done. Keep every point of the notes and add no requirement of your own.",
    ),
    ("summary", "Summarize the text in a few short bullet points: the facts, the decisions and what is still open."),
    ("titles", "Write 5 short title options for the text, one per line, without numbers, bullets or quotes."),
    (
        "seo",
        "Write 3 options of a search result snippet for a web page with this content. Each option is two lines: \"Title: \" and a title of at most 60 characters, then \"Description: \" and a description of 140 to 155 characters. Plain and specific, the main term early, no hype, no exclamation marks. A blank line between the options.",
    ),
    ("pitch", "Write a short pitch of 2 or 3 sentences for what the text describes: what it is, who it is for and why it helps. Plain words, no hype, no exclamation marks."),
];

/// The longest text a model is given (a 32k-token context holds about 100k characters of English:
/// the text, the instruction and the answer must fit).
pub const TEXT_MAX: usize = 60_000;
/// What the context may add (the card's task, the page a text is on).
const CONTEXT_MAX: usize = 4_000;

/// One request: what to do with which text, and with which model.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct Ask {
    pub model: String,
    /// A key of `ACTIONS`, or `custom` with `how`.
    pub action: String,
    pub text: String,
    /// The person's own instruction (action `custom`).
    #[serde(default)]
    pub how: String,
    /// What the text is about, given along (not part of the text).
    #[serde(default)]
    pub context: String,
    /// Let the model think first (slower; Qwen at its low level).
    #[serde(default)]
    pub think: bool,
}

fn cut(s: &str, n: usize) -> &str {
    match s.char_indices().nth(n) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

impl Ask {
    /// The `/api/chat` request. `think`: whether to say anything about thinking at all (a model
    /// that cannot think refuses a request that does, even `false`).
    pub fn body(&self, stream: bool, think: bool) -> Result<Value, String> {
        let text = self.text.trim();
        if text.is_empty() {
            return Err("there is no text to work on".into());
        }
        if text.chars().count() > TEXT_MAX {
            return Err(format!("the text is too long for a local model ({} characters, at most {TEXT_MAX})", text.chars().count()));
        }
        if self.model.trim().is_empty() {
            return Err("no model chosen".into());
        }
        let (what, lang) = if self.action == "custom" {
            let how = self.how.trim();
            if how.is_empty() {
                return Err("say what to do with the text".into());
            }
            (format!("Do this with the text: {how}"), "Write in the language of the text, unless the instruction asks for another.")
        } else {
            let Some((_, i)) = ACTIONS.iter().find(|(k, _)| *k == self.action) else {
                return Err(format!("unknown action {:?}", self.action));
            };
            (i.to_string(), "Write in the language of the text.")
        };
        let system = format!(
            "You help a person with a text they give you. {what}\n\n{lang} Reply with the result only: no preamble, no remark about what you did, no quotes or code fence around it."
        );
        let context = self.context.trim();
        let user = if context.is_empty() {
            format!("The text:\n\n{text}")
        } else {
            format!("What the text is about (for context, not part of the text):\n{}\n\nThe text:\n\n{text}", cut(context, CONTEXT_MAX))
        };
        let mut b = json!({
            "model": self.model.trim(),
            "stream": stream,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "options": {"num_predict": 4096},
        });
        if think {
            // Qwen thinks at levels (high by default, minutes on a CPU): low is enough for a text
            b["think"] = match (self.think, self.model.to_ascii_lowercase().contains("qwen")) {
                (false, _) => json!(false),
                (true, true) => json!("low"),
                (true, false) => json!(true),
            };
        }
        Ok(b)
    }
}

/// Where ollama answers: `OLLAMA_HOST` as ollama itself reads it (`host`, `host:port`,
/// `http://host:port`), else its default.
pub fn addr() -> String {
    let h = std::env::var("OLLAMA_HOST").unwrap_or_default();
    let h = h.trim().trim_start_matches("http://").trim_end_matches('/');
    let h = match h {
        "" => "127.0.0.1",
        // (listening on every address: this machine is one of them)
        h if h.starts_with("0.0.0.0") => return format!("127.0.0.1{}", h.strip_prefix("0.0.0.0").filter(|p| !p.is_empty()).unwrap_or(":11434")),
        h => h,
    };
    if h.rsplit_once(':').is_some_and(|(_, p)| p.chars().all(|c| c.is_ascii_digit())) {
        h.to_string()
    } else {
        format!("{h}:11434")
    }
}

fn request(addr: &str, path: &str, body: Option<&Value>) -> String {
    match body {
        Some(b) => {
            let b = b.to_string();
            format!("POST {path} HTTP/1.0\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{b}", b.len())
        }
        None => format!("GET {path} HTTP/1.0\r\nHost: {addr}\r\n\r\n"),
    }
}

fn unreachable(addr: &str, e: impl std::fmt::Display) -> String {
    format!("ollama does not answer at {addr} ({e}). Is it running? (systemctl status ollama)")
}

/// The status code of an answer's head, and where its body starts (None: the head is not complete).
fn head(buf: &[u8]) -> Option<(u16, usize)> {
    let end = buf.windows(4).position(|w| w == b"\r\n\r\n")? + 4;
    let line = String::from_utf8_lossy(&buf[..end]);
    let code = line.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    Some((code, end))
}

/// What an answer that is not 200 says (ollama: `{"error": "..."}`).
fn refusal(code: u16, body: &[u8]) -> String {
    let v: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    match v["error"].as_str() {
        Some(e) => format!("ollama: {e}"),
        None => format!("ollama answered {code}: {}", cut(String::from_utf8_lossy(body).trim(), 300)),
    }
}

/// A model that cannot think refuses a request that says anything about thinking.
fn cannot_think(err: &str) -> bool {
    err.contains("does not support thinking") || err.contains("think value")
}

/// One line of a streamed answer.
#[derive(Debug, PartialEq)]
pub enum Piece {
    Text(String),
    /// It is thinking (how many characters of thought came with this line).
    Thinking(usize),
    /// The end, with ollama's figures (`eval_count`, `eval_duration`, `load_duration`, ...).
    Done(Value),
}

/// The pieces in one line of the stream (an `error` line is the error).
fn pieces(line: &str) -> Result<Vec<Piece>, String> {
    let line = line.trim();
    if line.is_empty() {
        return Ok(Vec::new());
    }
    let v: Value = serde_json::from_str(line).map_err(|e| format!("ollama sent something weft does not understand ({e})"))?;
    if let Some(e) = v["error"].as_str() {
        return Err(format!("ollama: {e}"));
    }
    let mut out = Vec::new();
    let think = v["message"]["thinking"].as_str().map_or(0, |t| t.chars().count());
    if think > 0 {
        out.push(Piece::Thinking(think));
    }
    if let Some(t) = v["message"]["content"].as_str().filter(|t| !t.is_empty()) {
        out.push(Piece::Text(t.to_string()));
    }
    if v["done"] == json!(true) {
        let mut stats = json!({});
        for k in ["total_duration", "load_duration", "prompt_eval_count", "prompt_eval_duration", "eval_count", "eval_duration"] {
            stats[k] = v[k].clone();
        }
        out.push(Piece::Done(stats));
    }
    Ok(out)
}

// ------------------------------------------------------------------ the daemon: streamed

/// A GET of ollama's (`/api/tags`, `/api/ps`), as JSON.
pub async fn get(path: &str) -> Result<Value, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let addr = addr();
    let mut s = tokio::time::timeout(std::time::Duration::from_secs(3), tokio::net::TcpStream::connect(&addr))
        .await
        .map_err(|_| unreachable(&addr, "no answer in 3 s"))?
        .map_err(|e| unreachable(&addr, e))?;
    s.write_all(request(&addr, path, None).as_bytes()).await.map_err(|e| unreachable(&addr, e))?;
    let mut buf = Vec::new();
    tokio::time::timeout(std::time::Duration::from_secs(10), s.read_to_end(&mut buf))
        .await
        .map_err(|_| unreachable(&addr, "no answer in 10 s"))?
        .map_err(|e| unreachable(&addr, e))?;
    let (code, at) = head(&buf).ok_or_else(|| unreachable(&addr, "an incomplete answer"))?;
    if code != 200 {
        return Err(refusal(code, &buf[at..]));
    }
    serde_json::from_slice(&buf[at..]).map_err(|e| format!("ollama sent something weft does not understand ({e})"))
}

/// Ask, and hand each piece of the answer to `on` as it comes. Ends with `Piece::Done`, or an error.
pub async fn stream(ask: &Ask, mut on: impl FnMut(Piece)) -> Result<(), String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let addr = addr();
    let mut think = true;
    'ask: loop {
        let body = ask.body(true, think)?;
        let mut s = tokio::net::TcpStream::connect(&addr).await.map_err(|e| unreachable(&addr, e))?;
        s.write_all(request(&addr, "/api/chat", Some(&body)).as_bytes()).await.map_err(|e| unreachable(&addr, e))?;
        let (mut buf, mut chunk, mut body_at) = (Vec::<u8>::new(), vec![0u8; 16 * 1024], None);
        let mut ended = false;
        loop {
            let n = s.read(&mut chunk).await.map_err(|e| format!("ollama broke off ({e})"))?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if body_at.is_none() {
                let Some((code, at)) = head(&buf) else { continue };
                if code != 200 {
                    s.read_to_end(&mut buf).await.ok();
                    let e = refusal(code, &buf[at..]);
                    if think && cannot_think(&e) {
                        think = false;
                        continue 'ask;
                    }
                    return Err(e);
                }
                buf.drain(..at);
                body_at = Some(at);
            }
            // whole lines only: a line may come in two reads
            while let Some(i) = buf.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = buf.drain(..=i).collect();
                for p in pieces(&String::from_utf8_lossy(&line))? {
                    ended |= matches!(p, Piece::Done(_));
                    on(p);
                }
            }
        }
        if body_at.is_none() {
            return Err(unreachable(&addr, "it closed the connection without an answer"));
        }
        for p in pieces(&String::from_utf8_lossy(&buf))? {
            ended |= matches!(p, Piece::Done(_));
            on(p);
        }
        return if ended { Ok(()) } else { Err("ollama broke off before the answer was complete".into()) };
    }
}

/// Ask and wait for the whole answer (the browser extension's host: one request, one answer):
/// the text, and ollama's figures.
pub async fn ask(ask: &Ask) -> Result<(String, Value), String> {
    let (mut text, mut stats) = (String::new(), Value::Null);
    stream(ask, |p| match p {
        Piece::Text(t) => text.push_str(&t),
        Piece::Done(s) => stats = s,
        Piece::Thinking(_) => {}
    })
    .await?;
    Ok((clean(&text), stats))
}

/// The models ollama has, `order` first (the local agent's, in its order), then by name; no
/// embedding model (it writes nothing). With their size in bytes.
pub async fn installed(order: &[String]) -> Result<Vec<(String, u64)>, String> {
    let tags = get("/api/tags").await?;
    let mut models: Vec<(String, u64)> = tags["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| Some((m["name"].as_str()?.to_string(), m["size"].as_u64().unwrap_or(0))))
        .filter(|(n, _)| !n.contains("embed"))
        .collect();
    let rank = |n: &str| order.iter().position(|o| o == n).unwrap_or(usize::MAX);
    models.sort_by(|a, b| rank(&a.0).cmp(&rank(&b.0)).then(a.0.cmp(&b.0)));
    Ok(models)
}

/// The models in memory now.
pub async fn loaded() -> Vec<String> {
    get("/api/ps").await.ok().and_then(|ps| ps["models"].as_array().cloned()).unwrap_or_default().iter().filter_map(|m| m["name"].as_str().map(String::from)).collect()
}

/// The local agent's models, in its order (the agents that work with ollama: `AgentCfg::serial`).
pub fn local_order(cfg: &crate::model::Config) -> Vec<String> {
    let mut order: Vec<String> = Vec::new();
    for a in cfg.agents.values().filter(|a| a.serial.trim() == "ollama") {
        for m in &a.models {
            if !order.contains(m) {
                order.push(m.clone());
            }
        }
    }
    order
}

/// What a model wrapped around its answer although told not to: a code fence, quotes around all of it.
pub fn clean(s: &str) -> String {
    let mut t = s.trim();
    if let Some(inner) = t.strip_prefix("```").and_then(|r| r.strip_suffix("```")) {
        t = inner.split_once('\n').map_or(inner, |(first, rest)| if first.trim().chars().all(|c| c.is_ascii_alphanumeric()) { rest } else { inner }).trim();
    }
    for (a, b) in [('"', '"'), ('“', '”'), ('„', '“')] {
        if t.starts_with(a) && t.ends_with(b) && t.chars().count() > 1 && !t[a.len_utf8()..t.len() - b.len_utf8()].contains([a, b]) {
            t = &t[a.len_utf8()..t.len() - b.len_utf8()];
        }
    }
    t.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(action: &str) -> Ask {
        Ask { model: "qwen4:35b-a3b".into(), action: action.into(), text: "Wir schicken keine Mails.".into(), ..Default::default() }
    }

    #[test]
    fn a_request_says_what_to_do_and_gives_the_text_with_its_context_apart() {
        let mut a = ask("rephrase");
        a.context = "the newsletter page".into();
        let b = a.body(true, true).unwrap();
        let sys = b["messages"][0]["content"].as_str().unwrap();
        let user = b["messages"][1]["content"].as_str().unwrap();
        assert!(sys.contains("reads clearly") && sys.contains("language of the text") && sys.contains("result only"), "{sys}");
        assert!(user.starts_with("What the text is about") && user.contains("the newsletter page") && user.ends_with("Wir schicken keine Mails."), "{user}");
        assert_eq!(b["stream"], json!(true));
        assert_eq!(b["think"], json!(false), "no thinking unless asked: it costs minutes");
        // the person's own instruction
        let mut c = ask("custom");
        assert!(c.body(true, true).is_err(), "custom needs an instruction");
        c.how = "in English, as a tweet".into();
        let sys = c.body(true, true).unwrap()["messages"][0]["content"].as_str().unwrap().to_string();
        assert!(sys.contains("Do this with the text: in English, as a tweet") && sys.contains("unless the instruction asks for another"), "{sys}");
        // what is refused before ollama is asked
        assert!(ask("poem").body(true, true).unwrap_err().contains("unknown action"));
        let mut e = ask("fix");
        e.text = "  \n".into();
        assert!(e.body(true, true).is_err());
        e.text = "x".repeat(TEXT_MAX + 1);
        assert!(e.body(true, true).unwrap_err().contains("too long"));
        // every key the pages name has its instruction
        for k in ["rephrase", "shorter", "fix", "explain", "answer", "prompt", "summary", "titles", "seo", "pitch"] {
            assert!(ask(k).body(false, true).is_ok(), "{k}");
        }
    }

    #[test]
    fn thinking_is_low_for_qwen_on_for_others_and_left_out_for_a_model_that_cannot() {
        let mut a = ask("answer");
        a.think = true;
        assert_eq!(a.body(true, true).unwrap()["think"], json!("low"));
        a.model = "gemma4:31b-it-q4_K_M".into();
        assert_eq!(a.body(true, true).unwrap()["think"], json!(true));
        assert!(a.body(true, false).unwrap().get("think").is_none());
        assert!(cannot_think("ollama: \"llama3\" does not support thinking"));
    }

    #[test]
    fn the_stream_is_read_line_by_line_to_its_figures() {
        let lines = [
            r#"{"model":"q","message":{"role":"assistant","content":"","thinking":"hmm"},"done":false}"#,
            r#"{"model":"q","message":{"role":"assistant","content":"Hallo"},"done":false}"#,
            r#"{"model":"q","message":{"role":"assistant","content":""},"done":true,"eval_count":12,"eval_duration":2000000000,"load_duration":5}"#,
        ];
        assert_eq!(pieces(lines[0]).unwrap(), vec![Piece::Thinking(3)]);
        assert_eq!(pieces(lines[1]).unwrap(), vec![Piece::Text("Hallo".into())]);
        let end = pieces(lines[2]).unwrap();
        assert!(matches!(&end[..], [Piece::Done(s)] if s["eval_count"] == 12 && s["load_duration"] == 5), "{end:?}");
        assert_eq!(pieces(r#"{"error":"model 'x' not found"}"#).unwrap_err(), "ollama: model 'x' not found");
        assert!(pieces("").unwrap().is_empty());
        // an answer's head
        let resp = b"HTTP/1.0 404 Not Found\r\nContent-Type: application/json\r\n\r\n{\"error\":\"model 'x' not found\"}";
        let (code, at) = head(resp).unwrap();
        assert_eq!(code, 404);
        assert_eq!(refusal(code, &resp[at..]), "ollama: model 'x' not found");
        assert!(head(b"HTTP/1.0 200 OK\r\nContent-").is_none());
    }

    #[test]
    fn ollama_is_found_where_ollama_host_says() {
        // (one test changes the variable: the others never read it)
        for (v, want) in [
            ("", "127.0.0.1:11434"),
            ("127.0.0.1:11999", "127.0.0.1:11999"),
            ("http://box.local:8080/", "box.local:8080"),
            ("0.0.0.0", "127.0.0.1:11434"),
            ("0.0.0.0:11500", "127.0.0.1:11500"),
            ("myhost", "myhost:11434"),
        ] {
            std::env::set_var("OLLAMA_HOST", v);
            assert_eq!(addr(), want, "{v:?}");
        }
        std::env::remove_var("OLLAMA_HOST");
    }

    #[test]
    fn what_a_model_wraps_around_its_answer_is_taken_off() {
        assert_eq!(clean("```\nHallo Welt\n```"), "Hallo Welt");
        assert_eq!(clean("```text\nHallo\nWelt\n```"), "Hallo\nWelt");
        assert_eq!(clean("\"Komm in die Kabine\""), "Komm in die Kabine");
        assert_eq!(clean("„Komm in die Kabine“"), "Komm in die Kabine");
        // quotes that belong to the text stay
        assert_eq!(clean("\"Save\" and \"Saved\""), "\"Save\" and \"Saved\"");
        assert_eq!(clean("  plain  "), "plain");
    }
}
