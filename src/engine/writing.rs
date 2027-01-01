//! The scratchpad beside a card's terminal writes with a model on this machine (crate::write). A job
//! streams its answer to the page that asked, as `{"t": "write", "job", ...}` messages: a `phase`
//! (`wait` for ollama, `load` while the model is read into memory, `think`), each `delta` of the
//! text, then `done` with ollama's figures, or an `error`.
//!
//! A job gives way to the cards that work with the model server (`AgentCfg::serial`, the
//! claude-local agent): ollama holds one model in memory, so a job for another model than the one
//! a card works with would push the card's model out, and the card's next request would read it in
//! again (minutes, both ways). The job is then written with the card's model, and the page says so.

use super::*;
use crate::write::{self, Ask, Piece};

/// How often a thinking model's progress is told (it can think for minutes before a word comes).
const THINK_EVERY: Duration = Duration::from_millis(700);

impl Engine {
    /// The cards working with the local model server now, with their model: (card name, model).
    pub(super) fn local_at_work(&self) -> Vec<(String, String)> {
        self.flow
            .nodes
            .iter()
            .filter_map(|n| {
                let a = self.cfg.agents.get(&n.agent).filter(|a| a.serial.trim() == "ollama")?;
                let r = self.rt.get(&n.id)?;
                (r.alive && matches!(r.status, Status::Busy | Status::Starting)).then(|| {
                    let m = if n.model.trim().is_empty() { a.models.first().cloned().unwrap_or_default() } else { n.model.trim().to_string() };
                    (n.name.clone(), m)
                })
            })
            .collect()
    }

    /// Which model a job runs on, and what the page is told about it: a card at work with another
    /// model has it written with that one.
    pub(super) fn write_model(&self, asked: &str) -> (String, String) {
        let busy = self.local_at_work();
        if let Some((card, m)) = busy.iter().find(|(_, m)| !m.is_empty() && m != asked) {
            return (m.clone(), format!("{card} works with {m} now: written with it, as switching models would cost you both minutes"));
        }
        match busy.first() {
            Some((card, _)) => (asked.to_string(), format!("waits between the requests of {card}")),
            None => (asked.to_string(), String::new()),
        }
    }

    pub(super) fn cmd_write(&mut self, client: Option<u64>, job: String, mut ask: Ask) -> Value {
        let Some(tx) = client.and_then(|c| self.clients.get(&c)).map(|c| c.tx.clone()) else {
            return json!({"ok": false, "error": "only a page of the board can write: the answer streams to it"});
        };
        if let Err(e) = ask.body(true, true) {
            return json!({"ok": false, "error": e});
        }
        let (model, note) = self.write_model(&ask.model);
        ask.model = model.clone();
        self.writes.retain(|_, h| !h.is_finished());
        if let Some(h) = self.writes.remove(&job) {
            h.abort();
        }
        let id = job.clone();
        let h = tokio::spawn(async move {
            let say = |mut v: Value| {
                v["t"] = json!("write");
                v["job"] = json!(id);
                let tx = tx.clone();
                async move { tx.send(v.to_string()).await.is_ok() }
            };
            // (ollama answers one request at a time: until the first word, this one may wait)
            let loaded = write::get("/api/ps").await.ok().is_some_and(|ps| {
                ps["models"].as_array().is_some_and(|l| l.iter().any(|m| m["name"] == json!(ask.model) || m["model"] == json!(ask.model)))
            });
            if !say(json!({"phase": if loaded { "wait" } else { "load" }, "model": ask.model})).await {
                return;
            }
            let (ptx, mut prx) = tokio::sync::mpsc::unbounded_channel::<Piece>();
            let run = write::stream(&ask, move |p| {
                let _ = ptx.send(p);
            });
            tokio::pin!(run);
            let (mut end, mut thought, mut told) = (None, 0usize, None::<Instant>);
            loop {
                tokio::select! {
                    r = &mut run, if end.is_none() => end = Some(r),
                    p = prx.recv() => {
                        let v = match p {
                            None => break,
                            Some(Piece::Text(t)) => json!({"delta": t}),
                            Some(Piece::Thinking(n)) => {
                                thought += n;
                                if told.is_some_and(|t| t.elapsed() < THINK_EVERY) {
                                    continue;
                                }
                                told = Some(Instant::now());
                                json!({"phase": "think", "n": thought})
                            }
                            Some(Piece::Done(stats)) => json!({"done": true, "stats": stats, "model": ask.model}),
                        };
                        // (the page is gone: dropping the request hangs up on ollama, which stops)
                        if !say(v).await {
                            return;
                        }
                    }
                }
            }
            if let Some(Err(e)) = end {
                say(json!({"error": e})).await;
            }
        });
        self.writes.insert(job, h.abort_handle());
        json!({"ok": true, "model": model, "note": note})
    }

    pub(super) fn cmd_write_stop(&mut self, job: String) -> Value {
        if let Some(h) = self.writes.remove(&job) {
            h.abort();
        }
        json!({"ok": true})
    }

    /// The models ollama has (the local agent's first, in its order), those in memory, and the
    /// cards at work with one (answered by itself: see `Engine::handle`).
    pub(super) fn cmd_write_models(&mut self, reply: Option<oneshot::Sender<Value>>) {
        let Some(reply) = reply else { return };
        let busy: Vec<Value> = self.local_at_work().into_iter().map(|(c, m)| json!({"card": c, "model": m})).collect();
        let order = write::local_order(&self.cfg);
        tokio::spawn(async move {
            let v = match write::installed(&order).await {
                Err(e) => json!({"ok": false, "error": e, "busy": busy}),
                Ok(models) => json!({
                    "ok": true,
                    "models": models.iter().map(|(n, s)| json!({"name": n, "size": s})).collect::<Vec<_>>(),
                    "loaded": write::loaded().await,
                    "busy": busy,
                }),
            };
            let _ = reply.send(v);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    #[test]
    fn writing_gives_way_to_a_local_card_at_work_with_another_model() {
        let mut e = engine();
        let mut local = AgentCfg { serial: "ollama".into(), models: vec!["qwen4:35b-a3b".into()], ..Default::default() };
        local.cmd = "weft claude-local".into();
        e.cfg.agents.insert("claude-local".into(), local);
        add(&mut e, "a", "a", "tidy the parser");
        e.flow.nodes.iter_mut().find(|n| n.id == "a").unwrap().agent = "claude-local".into();
        // resting: the page's choice stands
        assert_eq!(e.write_model("gemma4:31b-it-q4_K_M"), ("gemma4:31b-it-q4_K_M".into(), String::new()));
        // at work with its first model (none of its own): the job takes that one, and says why
        let r = e.rt.get_mut("a").unwrap();
        r.alive = true;
        r.status = Status::Busy;
        let (m, note) = e.write_model("gemma4:31b-it-q4_K_M");
        assert_eq!(m, "qwen4:35b-a3b");
        assert!(note.contains("a works with qwen4:35b-a3b") && note.contains("minutes"), "{note}");
        // the same model: it waits its turn between the card's requests
        let (m, note) = e.write_model("qwen4:35b-a3b");
        assert_eq!(m, "qwen4:35b-a3b");
        assert!(note.contains("waits between the requests of a"), "{note}");
        // a card of another agent never counts
        e.flow.nodes.iter_mut().find(|n| n.id == "a").unwrap().agent = "claude".into();
        assert_eq!(e.write_model("gemma4:31b-it-q4_K_M").0, "gemma4:31b-it-q4_K_M");
    }
}
