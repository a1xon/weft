//! Planning belongs to the project, independent of flow runs, resets and the archive.
//! Only Start creates an agent. Adding feedback, moving a card or attaching a node is inert.
use super::*;

#[derive(Clone, Serialize, Deserialize)]
struct Column {
    id: String,
    title: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Card {
    id: String,
    title: String,
    body: String,
    column: String,
    node: String,
    key: String,
    revision: u64,
    // Follow only a run launched from this card. An ordinary reference does not own the result.
    follow: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Kanban {
    next: u64,
    columns: Vec<Column>,
    cards: Vec<Card>,
}

const DEFAULTS: [(&str, &str); 4] = [("ideas", "Ideas"), ("todo", "To do"), ("doing", "In progress"), ("done", "Done")];

impl Default for Kanban {
    fn default() -> Self {
        let columns = DEFAULTS.into_iter().map(|(id, title)| Column { id: id.into(), title: title.into() }).collect();
        Self { next: 1, columns, cards: vec![] }
    }
}

#[derive(Deserialize, Debug)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    List,
    Add {
        title: String,
        #[serde(default)]
        body: String,
        #[serde(default)]
        column: Option<String>,
        #[serde(default)]
        key: String,
        #[serde(default)]
        node: String,
    },
    Edit {
        id: String,
        revision: Option<u64>,
        title: Option<String>,
        body: Option<String>,
        column: Option<String>,
        node: Option<String>,
    },
    Move {
        id: String,
        column: String,
        before: Option<String>,
        revision: Option<u64>,
    },
    Delete {
        id: String,
        revision: Option<u64>,
    },
    ColumnAdd {
        title: String,
    },
    ColumnRename {
        id: String,
        title: String,
    },
    ColumnMove {
        id: String,
        before: Option<String>,
    },
    ColumnDelete {
        id: String,
    },
    Start {
        id: String,
        revision: u64,
        node: Value,
    },
}

fn label(s: String, max: usize) -> Result<String, String> {
    let s = s.trim();
    if s.is_empty() || s.chars().count() > max || s.chars().any(char::is_control) {
        return Err(format!("use a single line of 1–{max} characters"));
    }
    Ok(s.into())
}

fn details(s: String) -> Result<String, String> {
    if s.chars().count() > 16000 || s.contains('\0') {
        return Err("keep the description under 16,001 characters without null bytes".into());
    }
    Ok(s)
}

impl Kanban {
    pub(super) fn load(dir: &Path) -> Result<Self, String> {
        let path = dir.join(".weft/kanban.json");
        match std::fs::read(&path) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|e| format!("cannot read {}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(format!("cannot read {}: {e}", path.display())),
        }
    }

    fn column(&self, id: &str) -> Result<usize, String> {
        self.columns.iter().position(|c| c.id == id).ok_or_else(|| "no such column".into())
    }

    fn card(&self, id: &str, revision: Option<u64>) -> Result<usize, String> {
        let i = self.cards.iter().position(|c| c.id == id).ok_or("no such card")?;
        if revision.is_some_and(|v| v != self.cards[i].revision) {
            return Err("this card changed elsewhere, reopen it to see the latest version".into());
        }
        Ok(i)
    }

    pub(super) fn linked_ids(&self) -> impl Iterator<Item = String> + '_ {
        self.cards.iter().filter(|c| !c.node.is_empty()).map(|c| c.node.clone())
    }
}

impl Engine {
    pub(super) fn kanban_json(&self) -> Value {
        match &self.kanban {
            Ok(board) => json!(board),
            Err(error) => json!({"error": error}),
        }
    }

    fn save_kanban(&mut self, board: Kanban) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(&board).map_err(|e| e.to_string())?;
        write_atomic(&self.boot.dir.join(".weft/kanban.json"), &bytes).map_err(|e| format!("could not save the board: {e}"))?;
        self.kanban = Ok(board);
        self.bcast(&json!({"t":"kanban", "board": self.kanban_json()}));
        Ok(())
    }

    pub(super) fn finish_kanban(&mut self, node: &str) {
        let Ok(board) = &self.kanban else { return };
        let Some(i) = board.cards.iter().position(|c| c.follow && c.node == node && c.column == "doing") else { return };
        let mut board = board.clone();
        let card = &mut board.cards[i];
        card.column = "done".into();
        card.follow = false;
        card.revision += 1;
        if let Err(e) = self.save_kanban(board) {
            self.toast("err", &e);
        }
    }

    pub(super) fn cmd_kanban(&mut self, action: Action) -> Result<Value, String> {
        use Action::*;
        let current = self.kanban.as_ref().map_err(Clone::clone)?;
        if matches!(action, List) {
            return Ok(json!({"ok":true, "board":current}));
        }
        // Validate and write a copy first. A failed edit never reaches another window.
        let mut board = current.clone();
        let mut answer = json!({"ok":true});
        match action {
            List => unreachable!(),
            Add { title, body, column, key, node } => {
                let key = if key.is_empty() { key } else { label(key, 240)? };
                if !key.is_empty() {
                    if let Some(c) = board.cards.iter().find(|c| c.key == key) {
                        return Ok(json!({"ok":true,"id":c.id,"created":false}));
                    }
                }
                if !node.is_empty() && self.node(&node).is_none() {
                    return Err("no such canvas node".into());
                }
                let column = column.unwrap_or_else(|| "ideas".into());
                board.column(&column)?;
                let id = format!("k{}", board.next);
                board.next += 1;
                answer = json!({"ok":true,"id":id,"created":true});
                board.cards.push(Card {
                    id,
                    title: label(title, 240)?,
                    body: details(body)?,
                    column,
                    node,
                    key,
                    revision: 1,
                    follow: false,
                });
            }
            Edit { id, revision, title, body, column, node } => {
                let i = board.card(&id, revision)?;
                if let Some(col) = &column {
                    board.column(col)?;
                }
                let c = &mut board.cards[i];
                if let Some(s) = title {
                    c.title = label(s, 240)?;
                }
                if let Some(s) = body {
                    c.body = details(s)?;
                }
                if let Some(col) = column {
                    if col != c.column {
                        c.follow = false;
                    }
                    c.column = col;
                }
                if let Some(node) = node {
                    if node != c.node {
                        if !node.is_empty() && self.node(&node).is_none() {
                            return Err("no such canvas node".into());
                        }
                        c.node = node;
                        c.follow = false;
                    }
                }
                c.revision += 1;
                answer["revision"] = json!(c.revision);
            }
            Move { id, column, before, revision } => {
                board.column(&column)?;
                let mut c = board.cards.remove(board.card(&id, revision)?);
                if column != c.column {
                    c.follow = false;
                }
                c.column = column;
                c.revision += 1;
                let pos = if let Some(target) = before {
                    let i = board.card(&target, None)?;
                    if board.cards[i].column != c.column {
                        return Err("target is in another column".into());
                    }
                    i
                } else {
                    board.cards.len()
                };
                board.cards.insert(pos, c);
            }
            Delete { id, revision } => {
                board.cards.remove(board.card(&id, revision)?);
            }
            ColumnAdd { title } => {
                let id = format!("col{}", board.next);
                board.next += 1;
                answer["id"] = json!(id);
                board.columns.push(Column { id, title: label(title, 48)? });
            }
            ColumnRename { id, title } => {
                let i = board.column(&id)?;
                board.columns[i].title = label(title, 48)?;
            }
            ColumnMove { id, before } => {
                let col = board.columns.remove(board.column(&id)?);
                let pos = if let Some(target) = before { board.column(&target)? } else { board.columns.len() };
                board.columns.insert(pos, col);
            }
            ColumnDelete { id } => {
                if DEFAULTS.iter().any(|(key, _)| *key == id) {
                    return Err("the four built-in columns can be renamed or moved".into());
                }
                if board.cards.iter().any(|c| c.column == id) {
                    return Err("move the cards out first".into());
                }
                board.columns.remove(board.column(&id)?);
            }
            Start { id, revision, node } => {
                let i = board.card(&id, Some(revision))?;
                let c = &mut board.cards[i];
                if !c.node.is_empty() {
                    return Err("already attached, detach the node before starting another".into());
                }
                let agent = node["agent"].as_str().ok_or("choose an agent")?;
                if !self.cfg.agents.contains_key(agent) || matches!(agent, "sh" | "note" | "gate" | "shot" | "tests" | "git" | "step") {
                    return Err("choose a configured prompt agent".into());
                }
                // No command, links or run flags are taken from the item or its importer.
                let mut spec = json!({"agent":agent, "name":c.title, "prompt":format!("{}\n\n{}", c.title, c.body).trim_end()});
                for key in ["model", "effort", "yolo", "addenda", "cwd", "x", "y"] {
                    if let Some(v) = node.get(key) {
                        spec[key] = v.clone();
                    }
                }
                let result = self.cmd_node_add(spec, None, false);
                if result["ok"] != true {
                    return Ok(result);
                }
                let node_id = result["id"].as_str().unwrap();
                c.node = node_id.to_string();
                c.follow = true;
                c.column = "doing".into();
                c.revision += 1;
                if let Err(e) = self.save_kanban(board) {
                    self.cmd_node_del(node_id.to_string());
                    return Err(e);
                }
                self.trigger(node_id, true);
                return Ok(result);
            }
        }
        self.save_kanban(board)?;
        Ok(answer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::tests::engine;

    fn ask(e: &mut Engine, mut payload: Value) -> Value {
        payload["op"] = json!("kanban");
        e.cmd(None, serde_json::from_value(payload).unwrap())
    }

    #[test]
    fn imports_are_inert_idempotent_and_durable() {
        let mut e = engine();
        let add = json!({"action":"add","title":"User feedback","body":"<script>test</script>","key":"support/42","run":true});
        assert_eq!(ask(&mut e, add.clone()), json!({"ok":true,"id":"k1","created":true}));
        assert_eq!(ask(&mut e, json!({"action":"move","id":"k1","column":"todo"}))["ok"], true);
        e.kanban = Kanban::load(&e.boot.dir);
        assert_eq!(ask(&mut e, add)["created"], false);
        let b = ask(&mut e, json!({"action":"list"}));
        assert_eq!(b["board"]["cards"][0]["column"], "todo");
        assert_eq!(b["board"]["cards"].as_array().unwrap().len(), 1);
        assert_eq!(e.full_state()["kanban"], b["board"]);
        assert!(e.flow.nodes.is_empty());
        for v in [
            json!({"action":"add","title":" "}),
            json!({"action":"add","title":"a","column":"x"}),
            json!({"action":"edit","id":"k1","node":"n99"}),
            json!({"action":"edit","id":"k1","revision":1,"title":"oops"}),
            json!({"action":"column_delete","id":"ideas"}),
            json!({"action":"start","id":"k1","revision":2,"node":{"agent":"sh"}}),
        ] {
            assert_eq!(ask(&mut e, v)["ok"], false);
        }
        assert_eq!(e.full_state()["kanban"], b["board"]);
    }

    #[test]
    fn moving_and_editing_preserve_order_and_reject_nonempty_column_deletion() {
        let mut e = engine();
        for t in ["A", "B"] {
            ask(&mut e, json!({"action":"add","title":t}));
        }
        ask(&mut e, json!({"action":"column_add","title":"Review"}));
        ask(&mut e, json!({"action":"column_rename","id":"col3","title":"Test"}));
        ask(&mut e, json!({"action":"column_move","id":"col3","before":"todo"}));
        ask(&mut e, json!({"action":"move","id":"k1","column":"col3"}));
        assert_eq!(ask(&mut e, json!({"action":"column_delete","id":"col3"}))["ok"], false);
        ask(&mut e, json!({"action":"move","id":"k2","column":"col3","before":"k1"}));
        assert_eq!(ask(&mut e, json!({"action":"move","id":"k1","column":"done","before":"k2"}))["ok"], false);
        let b = e.kanban_json();
        assert_eq!(b["columns"][1]["title"], "Test");
        assert_eq!(b["cards"][0]["title"], "B");
        for id in ["k1", "k2"] {
            ask(&mut e, json!({"action":"delete","id":id}));
        }
        assert_eq!(ask(&mut e, json!({"action":"column_delete","id":"col3"}))["ok"], true);
    }

    #[test]
    fn only_a_launched_task_follows_success_and_only_while_in_progress() {
        let mut e = engine();
        for t in ["A", "B", "C"] {
            ask(&mut e, json!({"action":"add","title":t,"body":"Details"}));
        }
        let start =
            json!({"action":"start","id":"k1","revision":1,"node":{"agent":"codex","model":"small","effort":"high","cmd":"ignored"}});
        assert_eq!(ask(&mut e, start.clone())["id"], "n1");
        assert_eq!(ask(&mut e, start.clone())["ok"], false);
        let n = &e.flow.nodes[0];
        assert_eq!((&*n.agent, &*n.model, &*n.effort, &*n.prompt, &*n.cmd), ("codex", "small", "high", "A\n\nDetails", ""));
        ask(&mut e, json!({"action":"edit","id":"k2","node":"n1","column":"doing"}));
        assert!(e.flow.edges.is_empty() && e.flow.talks.is_empty());
        e.settle_as("n1", false, "failed".into(), false);
        assert_eq!(e.kanban_json()["cards"][0]["column"], "doing");
        e.settle_as("n1", true, "done".into(), false);
        assert_eq!(e.kanban_json()["cards"][0]["column"], "done");
        assert_eq!(e.kanban_json()["cards"][1]["column"], "doing");
        e.cmd_node_del("n1".into());
        let mut other = start;
        other["id"] = json!("k3");
        assert_eq!(ask(&mut e, other)["id"], "n2");
        ask(&mut e, json!({"action":"move","id":"k3","column":"todo"}));
        e.settle_as("n2", true, "done".into(), false);
        assert_eq!(e.kanban_json()["cards"][2]["column"], "todo");
        ask(&mut e, json!({"action":"delete","id":"k3"}));
        assert!(e.node("n2").is_some());
    }

    #[test]
    fn capturing_an_existing_node_is_a_single_inert_write() {
        let mut e = engine();
        let add = json!({"action":"add", "title":"From canvas", "node":"n1", "column":"doing"});
        assert_eq!(ask(&mut e, add.clone())["ok"], false);
        assert!(e.kanban_json()["cards"].as_array().unwrap().is_empty());
        e.cmd_node_add(json!({"agent":"codex","prompt":"an existing task"}), None, false);
        assert_eq!(ask(&mut e, add)["id"], "k1");
        assert_eq!(e.flow.nodes.len(), 1);
        assert!(e.rt["n1"].cur.is_none() && e.rt["n1"].queue.is_empty());
        e.settle_as("n1", true, "finished".into(), false);
        e.kanban = Kanban::load(&e.boot.dir);
        let b = e.kanban_json();
        assert_eq!(b["cards"][0]["node"], "n1");
        assert_eq!(b["cards"][0]["column"], "doing");
        assert_eq!(b["cards"][0]["follow"], false);
    }

    #[test]
    fn malformed_board_is_never_overwritten() {
        let mut e = engine();
        let p = e.boot.dir.join(".weft/kanban.json");
        write_atomic(&p, b"broken").unwrap();
        e.kanban = Kanban::load(&e.boot.dir);
        assert_eq!(ask(&mut e, json!({"action":"add","title":"Example"}))["ok"], false);
        assert_eq!(std::fs::read(p).unwrap(), b"broken");
    }
}
