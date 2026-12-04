//! Marks from the browser (`crate::browser`, the `extension/` folder): what the person marked on a
//! web page, with what they want, becomes a card. A new agent starts on it, set up the way the
//! launch pad would set it up (the person's last agent, model, reasoning, addenda, folder), or an
//! agent on the board is asked: at once when it is free, else as a queued prompt card linked after
//! what it still has to do (the bar does the same, see `queueStep` in 90-omnibar.js). A model and a
//! reasoning level picked in the browser win over the launch pad's; an agent on the board keeps its
//! model and takes the level from that prompt on, as a queued prompt's level does (merge.rs).

use super::*;

/// The model and level an agent's process is started with (its command-line flags).
fn tuning_args_of(e: &Engine, n: &Node) -> String {
    e.cfg.agents.get(&n.agent).map(|a| tuning_args(a, &n.model, &n.effort)).unwrap_or_default()
}

/// The size of a card nobody resized, and how far its left port reaches (`NW`, `NH`, `JX` in 00-base.js).
const CARD_W: f64 = 600.0;
const CARD_H: f64 = 260.0;
const PORT_X: f64 = 82.0;

/// The model and reasoning level picked in the browser. None: not picked (the launch pad's for a
/// new agent, the agent's own for one on the board); "" for a new agent: the CLI's own default.
#[derive(Debug, Default, Clone)]
pub struct Tune {
    pub model: Option<String>,
    pub effort: Option<String>,
}

impl Engine {
    pub(super) fn cmd_mark(&mut self, text: String, to: String, agent: String, cwd: Option<String>, draft: bool, tune: Tune) -> Value {
        if text.trim().is_empty() {
            return json!({"ok": false, "error": "say what is wrong or what you want"});
        }
        // (the person's choices may have changed on another board since this one read them)
        self.sync_user_config();
        let r = if to.trim().is_empty() { self.mark_agent(text, agent, cwd, draft, tune) } else { self.mark_to(to.trim(), text, tune) };
        if let Some(id) = r["id"].as_str() {
            let card = self.node(id).map(|n| format!("{id} · {}", n.name)).unwrap_or_else(|| id.to_string());
            self.toast("info", &format!("{card}: marked in the browser"));
            self.bcast(&json!({"t": "reveal", "id": id}));
        }
        r
    }

    /// A CLI that can take a task on this board (not the plain shell).
    pub(super) fn usable_agent(&self, a: &str) -> bool {
        self.cfg.agents.contains_key(a) && a != "sh"
    }

    /// `first` if it can take a task, else the person's own CLI, claude, or any that can.
    pub(super) fn pick_agent(&self, first: &str) -> Option<String> {
        [first, self.cfg.prefs["agent"].as_str().unwrap_or(""), "claude"]
            .into_iter()
            .find(|a| self.usable_agent(a))
            .map(str::to_string)
            .or_else(|| self.cfg.agents.keys().find(|a| self.usable_agent(a)).cloned())
    }

    /// A new agent card's model and reasoning, only where its CLI takes them, and the person's yolo
    /// choice where it has one: as the launch pad sets them.
    pub(super) fn tune_agent(&self, node: &mut Value, agent: &str, model: &str, effort: &str) {
        let Some(ac) = self.cfg.agents.get(agent) else { return };
        if !ac.model_arg.is_empty() {
            node["model"] = json!(model);
        }
        if !ac.effort_arg.is_empty() {
            node["effort"] = json!(effort);
        }
        if let (false, Some(y)) = (ac.yolo_arg.is_empty(), self.cfg.prefs["yolo"].as_bool()) {
            node["yolo"] = json!(y);
        }
    }

    /// A picked model and level, checked against what the agent's CLI takes: the model a plain
    /// word (it goes on a command line), the level one of its levels.
    fn checked_tune(&self, agent: &str, tune: &Tune) -> Result<(Option<String>, Option<String>), String> {
        let model = tune.model.as_deref().map(str::trim).map(str::to_string);
        let effort = tune.effort.as_deref().map(str::trim).map(str::to_string);
        if let Some(m) = model.as_deref().filter(|m| !m.is_empty() && !plain_word(m)) {
            return Err(format!("{m:?} is no model name"));
        }
        if let Some(e) = effort.as_deref().filter(|e| !e.is_empty()) {
            let levels = self.cfg.agents.get(agent).map(|a| a.efforts.clone()).unwrap_or_default();
            if !levels.iter().any(|l| l == e) {
                return Err(format!("{agent} has no reasoning level {e:?}"));
            }
        }
        Ok((model, effort))
    }

    /// A new agent for the mark.
    fn mark_agent(&mut self, text: String, agent: String, cwd: Option<String>, draft: bool, tune: Tune) -> Value {
        let Some(agent) = self.pick_agent(&agent) else { return json!({"ok": false, "error": "no agent is set up on this board"}) };
        let (model, effort) = match self.checked_tune(&agent, &tune) {
            Ok(t) => t,
            Err(e) => return json!({"ok": false, "error": e}),
        };
        let prefs = &self.cfg.prefs;
        let tuned =
            |key: &str, picked: Option<String>| picked.unwrap_or_else(|| prefs[key][agent.as_str()].as_str().unwrap_or("").to_string());
        let (model, effort) = (tuned("model", model), tuned("effort", effort));
        let mut node = json!({"agent": agent, "prompt": text, "draft": draft, "addenda": self.chosen_addenda()});
        self.tune_agent(&mut node, &agent, &model, &effort);
        self.place_from_browser(&mut node, cwd);
        self.cmd_node_add(node, None, !draft)
    }

    /// A new card from the browser: where it works (where the page's server runs, else the folder
    /// new agents start in) and where it goes (beside the card made last, like a prompt from the bar).
    pub(super) fn place_from_browser(&self, node: &mut Value, cwd: Option<String>) {
        let dir = match cwd.filter(|c| !c.trim().is_empty()) {
            Some(c) => Some(self.abs_dir(&c)),
            None => self.cfg.prefs["here"][self.boot.dir.to_string_lossy().as_ref()].as_str().map(|d| self.abs_dir(d)),
        };
        if let Some(d) = dir.filter(|d| *d != self.boot.dir && d.is_dir()) {
            node["cwd"] = json!(d.to_string_lossy());
        }
        let (x, y) = match self.flow.nodes.last() {
            Some(n) => (n.x + card_w(n) + 150.0, n.y),
            None => (0.0, 0.0),
        };
        let (x, y) = self.free_spot(x, y);
        node["x"] = json!(x);
        node["y"] = json!(y);
    }

    /// Ask an agent on the board: now when it is free, else as a card queued after its work. A
    /// reasoning level picked for it is its level from this prompt on: a free agent whose process
    /// runs at another one is started again on the same conversation and takes the prompt up then;
    /// a busy one gets it with the queued prompt (merge.rs). It keeps its model.
    fn mark_to(&mut self, to: &str, text: String, tune: Tune) -> Value {
        let Some(host) = self.node(to).filter(|n| n.kind() == Kind::Agent && n.agent != "sh").cloned() else {
            return json!({"ok": false, "error": format!("{to} is not an agent on this board (any more)")});
        };
        let effort = match self.checked_tune(&host.agent, &Tune { model: None, effort: tune.effort }) {
            Ok((_, e)) => e.filter(|e| !e.is_empty() && *e != host.effort),
            Err(e) => return json!({"ok": false, "error": e}),
        };
        let effort = effort.filter(|_| self.cfg.agents.get(&host.agent).is_some_and(|a| !a.effort_arg.is_empty()));
        let status = self.eff_status(&host.id, &self.blocked_map());
        if !matches!(status, Status::Busy | Status::Starting) {
            if let Some(e) = effort.clone() {
                let before = tuning_args_of(self, &host);
                if let Some(n) = self.flow.nodes.iter_mut().find(|n| n.id == host.id) {
                    n.effort = e;
                }
                self.state_dirty = true;
                self.flow_changed();
                let after = self.node(&host.id).map(|n| tuning_args_of(self, n)).unwrap_or_default();
                if before != after && self.restart_tuned(&host.id) {
                    let full = self.with_addenda(&host, &text);
                    self.enqueue(&host.id, full, text, Src::You, false);
                    return json!({"ok": true, "id": host.id, "typed": true, "restarted": true});
                }
            }
            let r = self.cmd_send(host.id.clone(), text, SendMode::Auto, true);
            return if r["ok"] == json!(false) { r } else { json!({"ok": true, "id": host.id, "typed": true}) };
        }
        // the end of what it still has to do: its queued prompts, one linked after the other
        let mut tail = host.id.clone();
        let mut seen = vec![host.id.clone()];
        loop {
            let blocked = self.blocked_map();
            let next = self
                .flow
                .edges
                .iter()
                .filter(|e| e.from == tail)
                .filter_map(|e| self.node(&e.to))
                .find(|n| {
                    n.kind() == Kind::Step
                        && n.host == host.id
                        && !seen.contains(&n.id)
                        && !matches!(self.eff_status(&n.id, &blocked), Status::Done | Status::Failed)
                })
                .map(|n| n.id.clone());
            match next {
                Some(id) => {
                    seen.push(id.clone());
                    tail = id;
                }
                None => break,
            }
        }
        let (x, y) = match self.node(&tail) {
            Some(t) => self.free_spot(t.x + card_w(t) + 150.0, t.y),
            None => self.free_spot(0.0, 0.0),
        };
        let mut node = json!({"agent": "step", "host": host.id, "x": x, "y": y, "draft": true, "prompt": text, "addenda": host.addenda});
        if let Some(e) = effort {
            node["effort"] = json!(e);
        }
        let r = self.cmd_node_add(node, None, false);
        let Some(id) = r["id"].as_str().map(str::to_string) else { return r };
        if let Err(e) = self.add_edge(&tail, &id, On::Done) {
            return json!({"ok": false, "error": e, "id": id});
        }
        self.cmd_arm(id.clone());
        json!({"ok": true, "id": id, "queued": true, "host": host.id})
    }

    /// The addenda the launch pad has switched on: the person's own choice, else each one's default.
    pub(super) fn chosen_addenda(&self) -> Vec<String> {
        let mine = &self.cfg.prefs["addenda"];
        self.cfg
            .library
            .iter()
            .filter(|s| s.kind == SnippetKind::Addendum && mine[s.id.as_str()].as_bool().unwrap_or(s.default_on))
            .map(|s| s.id.clone())
            .collect()
    }

    /// The nearest place to (x, y) where a new card overlaps no other (`freeSpot` in 70-menus.js):
    /// pushed just past an edge of a card in the way.
    pub(super) fn free_spot(&self, x: f64, y: f64) -> (f64, f64) {
        let boxes: Vec<(f64, f64, f64, f64)> =
            self.flow.nodes.iter().map(|n| (n.x - PORT_X - 20.0, n.y - 14.0, card_w(n) + PORT_X + 40.0, card_h(n) + 28.0)).collect();
        let overlaps = |cx: f64, cy: f64| {
            boxes.iter().any(|&(bx, by, bw, bh)| cx - PORT_X < bx + bw && cx + CARD_W > bx && cy < by + bh && cy + CARD_H > by)
        };
        let snap = |v: f64| (v / 10.0).round() * 10.0;
        let (x, y) = (snap(x), snap(y));
        if !overlaps(x, y) {
            return (x, y);
        }
        let (mut xs, mut ys) = (vec![x], vec![y]);
        for &(bx, by, bw, bh) in &boxes {
            xs.push(((bx + bw + PORT_X) / 10.0).ceil() * 10.0);
            xs.push(((bx - CARD_W) / 10.0).floor() * 10.0);
            ys.push(((by + bh) / 10.0).ceil() * 10.0);
            ys.push(((by - CARD_H) / 10.0).floor() * 10.0);
        }
        let mut cands: Vec<(f64, f64, f64)> =
            xs.iter().flat_map(|&cx| ys.iter().map(move |&cy| (cx, cy, (cx - x).powi(2) + (cy - y).powi(2)))).collect();
        cands.sort_by(|a, b| a.2.total_cmp(&b.2));
        match cands.into_iter().find(|&(cx, cy, _)| !overlaps(cx, cy)) {
            Some((cx, cy, _)) => (cx, cy),
            None => (x, snap(boxes.iter().map(|b| b.1 + b.3).fold(y, f64::max))),
        }
    }
}

fn card_w(n: &Node) -> f64 {
    if n.w > 0.0 {
        n.w
    } else {
        CARD_W
    }
}

pub(super) fn card_h(n: &Node) -> f64 {
    if n.h > 0.0 {
        n.h
    } else {
        CARD_H
    }
}
