//! How full an agent's conversation is: the gauge on its card. A CLI compacts a conversation that
//! has grown too long: it goes on from a summary, and what the agent had read and decided is gone.
//! A card near that point is better handed over (handover.rs) than sent on, so the page shows it.
//!
//! What a conversation holds is in the log of its session (`AgentCfg::session_log`): Claude Code
//! writes the tokens of every request, Codex too, and the size of its window. agy writes neither,
//! so its cards have no gauge. Where Claude Code compacts is not in the log: `AgentCfg::context`
//! says it per model. The logs are read from their end, on a thread of their own.

use super::said::{newest, touched, Back};
use super::*;

/// A card at work is looked at again this often; any other one when its status changed.
const EVERY: Duration = Duration::from_secs(20);
/// A log not written this long after a prompt went in is not this conversation's any more: the agent
/// went on in another one (a `/clear`).
const SILENT_MS: u64 = 60_000;
/// So much of a log is looked through for its last request.
const BACK: u64 = 6 << 20;

/// What a conversation holds, and how much it can before it is compacted (tokens).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Context {
    pub(super) used: u64,
    pub(super) full: u64,
}

/// What a log said.
#[derive(Debug, PartialEq)]
pub enum Reading {
    /// the tokens of its last request, the window it names (0: none), the model
    Held { used: u64, window: u64, model: String },
    /// this conversation has no log, or it ended
    Gone,
    /// nothing in it that says so
    Unknown,
}

struct Job {
    id: String,
    pattern: String,
    session: Option<String>,
    log: Option<PathBuf>,
    /// when its last prompt went in
    since: u64,
}

impl Engine {
    pub(super) fn tick_context(&mut self) {
        if self.context_busy || self.clients.is_empty() {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        let mut jobs: Vec<Job> = Vec::new();
        let ids: Vec<String> = self
            .rt
            .iter()
            .filter(|(_, r)| r.session.is_some() || r.log.is_some())
            .filter(|(_, r)| r.ctx_due || (r.cur.is_some() && r.ctx_at.is_none_or(|t| t.elapsed() >= EVERY)))
            .map(|(i, _)| i.clone())
            .collect();
        for id in ids {
            let pattern = self.session_cfg(&id).map(|a| a.session_log).unwrap_or_default();
            let Some(r) = self.rt.get_mut(&id) else { continue };
            r.ctx_due = false;
            r.ctx_at = Some(Instant::now());
            if !pattern.trim().is_empty() {
                jobs.push(Job { id, pattern, session: r.session.clone(), log: r.log.clone(), since: r.step_at });
            }
        }
        if jobs.is_empty() {
            return;
        }
        self.context_busy = true;
        let tx = self.tx.clone();
        handle.spawn_blocking(move || {
            let _ = tx.send(Ev::Context(jobs.iter().map(|j| (j.id.clone(), j.read(now_ms()))).collect()));
        });
    }

    pub(super) fn on_context(&mut self, list: Vec<(String, Reading)>) {
        self.context_busy = false;
        for (id, r) in list {
            let ctx = match r {
                Reading::Unknown => continue,
                Reading::Gone => None,
                Reading::Held { used, window, model } => {
                    let full = if window > 0 { window } else { self.session_cfg(&id).map_or(0, |a| holds(&a.context, &model)) };
                    (full > 0).then_some(Context { used, full })
                }
            };
            if let Some(rt) = self.rt.get_mut(&id).filter(|r| r.ctx != ctx) {
                rt.ctx = ctx;
                rt.ui = true;
            }
        }
    }
}

/// What a conversation with `model` holds, by `AgentCfg::context`: the longest name in there that is
/// part of the model's, else what is said for any ("").
fn holds(sizes: &std::collections::BTreeMap<String, u64>, model: &str) -> u64 {
    sizes.iter().filter(|(k, _)| model.contains(k.as_str())).max_by_key(|(k, _)| k.len()).map_or(0, |(_, v)| *v)
}

impl Job {
    fn read(&self, now: u64) -> Reading {
        let Some(log) = self.session.as_deref().and_then(|s| newest(&self.pattern, s)).or_else(|| self.log.clone()) else {
            return Reading::Gone;
        };
        let at = touched(&log);
        if at == 0 || (at + 2_000 < self.since && now > self.since + SILENT_MS) {
            return Reading::Gone;
        }
        last_request(Back::of(&log, BACK))
    }
}

/// The last request in a log, its lines newest first.
fn last_request(lines: impl Iterator<Item = Vec<u8>>) -> Reading {
    // (a conversation compacted since: what is left of it, the model is named by what comes before)
    let mut left: Option<u64> = None;
    for line in lines {
        let has = |w: &str| line.windows(w.len()).any(|x| x == w.as_bytes());
        if line.starts_with(br#"{"step_index""#) {
            return Reading::Unknown;
        }
        if has(r#""token_count""#) {
            let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
            let info = &v["payload"]["info"];
            if let Some(used) = info["last_token_usage"]["total_tokens"].as_u64() {
                return Reading::Held { used, window: info["model_context_window"].as_u64().unwrap_or(0), model: String::new() };
            }
        } else if left.is_none() && has(r#""compactMetadata""#) {
            let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
            left = v["compactMetadata"]["postTokens"].as_u64();
        } else if has(r#""usage""#) && has(r#""type":"assistant""#) && !has(r#""isSidechain":true"#) {
            let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
            let (m, u) = (&v["message"], &v["message"]["usage"]);
            let model = m["model"].as_str().unwrap_or_default();
            if v["type"] != "assistant" || model == "<synthetic>" {
                continue;
            }
            let n = |k: &str| u[k].as_u64().unwrap_or(0);
            let used = n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens") + n("output_tokens");
            if used > 0 {
                return Reading::Held { used: left.unwrap_or(used), window: 0, model: model.to_string() };
            }
        }
    }
    Reading::Unknown
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(lines: &[&str]) -> Reading {
        last_request(lines.iter().rev().map(|l| l.as_bytes().to_vec()))
    }

    const ASKED: &str = r#"{"type":"assistant","isSidechain":false,"message":{"model":"claude-opus-5-6","usage":{"input_tokens":2,"cache_creation_input_tokens":1000,"cache_read_input_tokens":200000,"output_tokens":500}}}"#;

    #[test]
    fn a_conversation_holds_what_its_last_request_did() {
        let sub = r#"{"type":"assistant","isSidechain":true,"message":{"model":"claude-haiku-5-5","usage":{"input_tokens":9}}}"#;
        let broken = r#"{"type":"assistant","isSidechain":false,"message":{"model":"<synthetic>","usage":{"input_tokens":0}}}"#;
        let held = |used: u64| Reading::Held { used, window: 0, model: "claude-opus-5-6".into() };
        assert_eq!(read(&[ASKED, sub, broken, r#"{"type":"user","message":{"content":"\"usage\""}}"#]), held(201_502));
        // compacted since: what was left
        let compact = r#"{"type":"system","subtype":"compact_boundary","compactMetadata":{"trigger":"auto","preTokens":368000,"postTokens":59437}}"#;
        assert_eq!(read(&[ASKED, compact]), held(59_437));
        assert_eq!(read(&[compact, ASKED]), held(201_502));
        assert_eq!(read(&["{}", ""]), Reading::Unknown);
    }

    #[test]
    fn codex_names_its_window_and_agy_says_nothing() {
        let t = r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":26772},"last_token_usage":{"total_tokens":13705},"model_context_window":258400}}}"#;
        let none = r#"{"type":"event_msg","payload":{"type":"token_count","info":null}}"#;
        assert_eq!(read(&[t, none]), Reading::Held { used: 13_705, window: 258_400, model: String::new() });
        assert_eq!(read(&[ASKED, r#"{"step_index":4,"source":"MODEL"}"#]), Reading::Unknown);
    }

    #[test]
    fn the_longest_name_says_what_a_model_holds() {
        let sizes = [("".to_string(), 368_000), ("haiku".to_string(), 180_000), ("haiku-5-5".to_string(), 300_000)].into();
        assert_eq!(holds(&sizes, "claude-opus-5-6"), 368_000);
        assert_eq!(holds(&sizes, "claude-haiku-4-5"), 180_000);
        assert_eq!(holds(&sizes, "claude-haiku-5-5"), 300_000);
        assert_eq!(holds(&Default::default(), "qwen4"), 0);
    }

    #[test]
    fn a_log_left_behind_by_a_clear_is_not_this_conversations() {
        let d = std::env::temp_dir().join(format!("weft-ctx-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("s1.jsonl"), format!("{ASKED}\n")).unwrap();
        let job = |session: &str, since: u64| Job {
            id: "a".into(),
            pattern: format!("{}/{{}}.jsonl", d.display()),
            session: Some(session.into()),
            log: None,
            since,
        };
        let now = now_ms();
        assert!(matches!(job("s1", now - 1_000).read(now), Reading::Held { used: 201_502, .. }));
        assert_eq!(job("s1", now + 10_000).read(now + 200_000), Reading::Gone, "nothing written since the prompt");
        assert!(matches!(job("s1", now + 10_000).read(now + 12_000), Reading::Held { .. }), "it only just went in");
        assert_eq!(job("s2", 0).read(now), Reading::Gone, "no log yet");
        let _ = std::fs::remove_dir_all(&d);
    }
}
