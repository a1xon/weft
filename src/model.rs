//! Data model: the flow graph, the prompt library and the user config.
//! Everything here is plain JSON on disk so it can be read, diffed and edited by hand.

use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

/// How a node decides that its work is finished.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Finish {
    /// The screen stopped changing for `quiet` seconds (works for any TUI).
    #[default]
    Idle,
    /// The process exited (right for plain commands like `cargo test`).
    Exit,
    /// Only an explicit `weft done` counts.
    Signal,
}

/// How several incoming edges combine.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Join {
    /// Wait until every incoming edge has fired.
    #[default]
    All,
    /// Fire on the first incoming edge.
    Any,
}

/// What a git node does. Each step does what the steps before it would have done: a push with an
/// agent straight in front of it asks that agent to commit first, a pull request pushes first.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "snake_case")]
pub enum GitOp {
    /// The older both-in-one node: commits every arriving result, then pushes (unless `push` is off).
    #[serde(rename = "")]
    #[default]
    Both,
    /// One agent's work is committed by that agent.
    Commit,
    /// Waits for every commit linked into it, then pushes.
    Push,
    /// Pushes if nothing before it did, then has an agent open the pull request.
    Pr,
}

impl GitOp {
    /// What the node is called on the canvas when nobody named it.
    pub fn label(self) -> &'static str {
        match self {
            GitOp::Both => "commit & push",
            GitOp::Commit => "commit",
            GitOp::Push => "push",
            GitOp::Pr => "open PR",
        }
    }
}

/// Which outcome of the source node fires an edge.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "snake_case")]
pub enum On {
    #[default]
    Done,
    Ok,
    Fail,
}

impl On {
    pub fn matches(self, ok: bool) -> bool {
        match self {
            On::Done => true,
            On::Ok => ok,
            On::Fail => !ok,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Node {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// Key into `Config.agents` (claude, codex, agy, sh, ...). Free text is fine.
    #[serde(default)]
    pub agent: String,
    /// Command override. Empty = the agent's configured command.
    #[serde(default)]
    pub cmd: String,
    /// Working directory. Empty = the project directory.
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    /// The card's size when the person resized it; 0 = the default size.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub w: f64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub h: f64,
    /// Prompt template sent when the node is triggered.
    #[serde(default)]
    pub prompt: String,
    /// Library ids of addenda appended to every prompt.
    #[serde(default)]
    pub addenda: Vec<String>,
    #[serde(default)]
    pub finish: Finish,
    /// Seconds of silence that count as "finished". 0 = config default.
    #[serde(default)]
    pub quiet_s: f64,
    #[serde(default)]
    pub join: Join,
    /// Run in a fresh git worktree (own branch) instead of the shared folder.
    #[serde(default)]
    pub worktree: bool,
    /// The name was derived from the prompt and follows it until the user renames the agent.
    #[serde(default)]
    pub auto_name: bool,
    /// Placed but not armed: collects inputs and waits for the user's go-ahead.
    #[serde(default)]
    pub draft: bool,
    /// git node: branch to commit to (empty = the current one).
    #[serde(default)]
    pub branch: String,
    /// git node: remote to push to (empty = origin).
    #[serde(default)]
    pub remote: String,
    /// git node: push once every incoming link has delivered.
    #[serde(default = "yes_push")]
    pub push: bool,
    /// git node: commit subject template (empty = "<agent>: <first line of its result>").
    #[serde(default)]
    pub message: String,
    /// screenshot / tests gate: what to capture or cover, in the user's words.
    #[serde(default)]
    pub subject: String,
    /// tests gate: ask the upstream agent to write tests before running the suite.
    #[serde(default = "yes_push")]
    pub write_tests: bool,
    /// tests gate: how many times a failing run is sent back to the agent automatically.
    #[serde(default = "two")]
    pub retries: u32,
    /// tests gate: ask for a human decision even when the suite is green.
    #[serde(default)]
    pub confirm: bool,
    /// Model and reasoning level for an agent; empty = the CLI's own default.
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: String,
    /// The agent this one took over from. Lineage for the canvas, not a link: nothing fires along it.
    #[serde(default)]
    pub takeover: String,
    /// Run without permission prompts. None = the config's default (on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yolo: Option<bool>,
    /// step node: the agent whose session answers this prompt.
    #[serde(default)]
    pub host: String,
    /// git node: what it does (see `GitOp`).
    #[serde(default)]
    pub git_op: GitOp,
    /// Checks attached to this agent: they watch it work (never block anything).
    #[serde(default)]
    pub checks: Vec<Check>,
    /// Kept on the canvas: never goes to the archive by itself, and neither does its flow.
    #[serde(default)]
    pub keep: bool,
    /// The cards that failed and this agent was asked to fix (see engine/fix.rs). Not a link.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fixes: Vec<String>,
    /// tests gate: wait for the CI runs of the pushed commit instead of running a command (see engine/ci.rs).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ci: bool,
    /// A deploy step: a command card (`cmd`) after a push that runs on what the git steps before it
    /// committed and pushed (see engine/deploy.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deploy: Option<DeployAt>,
    /// The agent whose conversation this one started as a copy of (see engine/resume.rs). Lineage for
    /// the canvas, not a link: nothing fires along it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub twin: String,
    /// The card this one is a copy of, made for a share of the list a "for each" link hands on (see
    /// engine/each.rs), and which share it takes (1 = the second; the card itself takes the first).
    /// Also a commit, check or queued prompt made for such a copy. Lineage for the canvas, not a link.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub each_of: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub part: u32,
    /// Text changed by hand on a website that this draft collects until the person says done in
    /// the page (see engine/collect.rs); its prompt says the changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collect: Option<Collected>,
}

/// The text changes a card collects from a website (the extension's edit mode): weft does not
/// write them itself (a framework renders the text, or it is a live website), an agent does.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Collected {
    /// the site: `https://rubbermetrics.com`, `http://localhost:3000`
    pub site: String,
    pub items: Vec<CopyEdit>,
}

/// One text changed on a page: what the element said and what the person made it say.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct CopyEdit {
    /// (given by weft: a change taken back names it)
    pub id: u32,
    pub url: String,
    /// the page's `<html lang>`
    pub lang: String,
    /// `h2#hello`
    pub label: String,
    pub selector: String,
    /// the component that renders it, as far as the page tells: `<Hello> src/components/Hello.vue`
    pub comp: String,
    pub before: String,
    pub after: String,
}

/// Where a deploy step runs its command.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum DeployAt {
    /// in a checkout of the pushed commit that weft keeps for the repository (so builds stay
    /// incremental), never in the folder where agents may have unfinished work
    Pushed,
    /// in the folder itself, as it is (for a script that needs files git does not track)
    Folder,
}

/// What a watch collects.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "snake_case")]
pub enum CheckKind {
    /// Screenshots: shown by the agent (`weft shot`), taken by a command, or pasted.
    #[default]
    Shot,
    /// Test runs of a command, red or green.
    Tests,
    /// The agent's own estimate of how long it will take, counted down.
    Eta,
    /// What it has touched so far, read from git.
    Changes,
    /// A notification when it is done or needs a person.
    Ping,
}

/// A watch on an agent: it collects evidence while the agent works, for the human to
/// approve or steer from. Dropped on a link the same thing is a gate instead.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Check {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub kind: CheckKind,
    /// what to show / cover, in the user's words
    #[serde(default)]
    pub subject: String,
    /// run by weft (capture command with $WEFT_SHOT, or the test suite); empty = the agent does it
    #[serde(default)]
    pub cmd: String,
    /// ask again every N seconds while the agent is working; 0 = only on demand / when the agent decides
    #[serde(default)]
    pub every_s: u32,
}

/// png / jpg / webp / gif by magic bytes; anything else is not an image we serve.
pub fn image_ext(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("png")
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("webp")
    } else if b.starts_with(b"GIF8") {
        Some("gif")
    } else {
        None
    }
}

fn yes_push() -> bool {
    true
}

fn is_zero(v: &f64) -> bool {
    *v == 0.0
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

/// How many terminal rows a card shows: 12 on a card of the default height, more on a taller one.
pub fn preview_rows(card_h: f64) -> usize {
    12 + ((card_h - 232.0).max(0.0) / 16.0) as usize
}

fn two() -> u32 {
    2
}

/// What a node is. Agents and shell commands run in tmux; the rest are
/// lightweight steps the daemon performs itself.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Agent,
    /// A fixed piece of text other agents can be pointed at.
    Note,
    /// Holds the flow until a human approves.
    Gate,
    /// A barrier that asks the upstream agent for a screenshot and shows it.
    Shot,
    /// A barrier that has tests written and run before the flow may continue.
    Tests,
    /// `commit`: every arriving result is committed by the agent that made it. `push`: pushes
    /// when every input has been committed. Neither op set: both, as before.
    Git,
    /// A prompt queued on the same agent: the agent answers it in its own session and the answer
    /// is this node's result (the flow goes back to the agent that was asked).
    Step,
}

impl Kind {
    /// Gates are checkpoints: nothing downstream starts until they are solved.
    pub fn is_gate(self) -> bool {
        matches!(self, Kind::Gate | Kind::Shot | Kind::Tests)
    }
}

impl Node {
    /// Does a git node end up with the commits on the remote? (A push, a PR, and the older
    /// both-in-one node unless it was told to keep them local.)
    pub fn pushes(&self) -> bool {
        match self.git_op {
            GitOp::Commit => false,
            GitOp::Push | GitOp::Pr => true,
            GitOp::Both => self.push,
        }
    }

    /// A deploy step with nothing to run yet: a shell card whose command is still empty. A deploy
    /// handed to an agent (claude, codex, ...) runs that agent with its prompt, so it always has one.
    pub fn deploy_unset(&self) -> bool {
        self.deploy.is_some() && self.cmd.trim().is_empty() && (self.agent == "sh" || self.agent.is_empty())
    }

    /// Does its program take a paste as one block? Every agent CLI does, a plain command may not.
    pub fn pastes(&self) -> bool {
        self.kind() == Kind::Agent && self.agent != "sh"
    }

    pub fn kind(&self) -> Kind {
        match self.agent.as_str() {
            "note" => Kind::Note,
            "gate" => Kind::Gate,
            "shot" => Kind::Shot,
            "tests" => Kind::Tests,
            "git" => Kind::Git,
            "step" => Kind::Step,
            _ => Kind::Agent,
        }
    }

    /// An agent that reads what it is told, as a model does: not a shell, not a command that runs
    /// until it exits, not a queued prompt or a check.
    pub fn reads_prompts(&self) -> bool {
        self.kind() == Kind::Agent && self.finish == Finish::Idle && self.agent != "sh"
    }

    /// A command that runs until it exits (`cargo test`): it is named by its own words.
    pub fn runs_command(&self) -> bool {
        self.kind() == Kind::Agent && self.finish == Finish::Exit && !self.cmd.trim().is_empty()
    }
}

/// A slash command or a shell escape: it goes to the agent's CLI exactly as typed.
pub fn is_cli_command(text: &str) -> bool {
    text.trim_start().starts_with(['/', '!'])
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Edge {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub on: On,
    /// "For each": the card it leads to is copied once per job of the list its source's answer ends
    /// with, and each copy is given its share (see engine/each.rs).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub each: bool,
}

/// Two agents that coordinate while they work: each may message the other directly (`weft tell`),
/// and nothing fires along it. Talks that share an agent make one group, where everyone hears
/// everyone.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Talk {
    pub id: String,
    pub a: String,
    pub b: String,
    /// What they should mainly coordinate on, in the person's words ("" = wherever their work meets).
    #[serde(default)]
    pub topic: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Flow {
    /// the board's name, when it was given one (else its folder's)
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default)]
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub edges: Vec<Edge>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub talks: Vec<Talk>,
    /// Archiving is held (the lock in the top bar): no countdown runs, nothing files itself.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hold: bool,
}

/// How a library snippet is used.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum SnippetKind {
    /// Copied into a node's prompt when inserted.
    Prompt,
    /// Referenced by id and appended on send, so edits propagate.
    Addendum,
}

/// A reusable text block: a standard prompt (copied into a node) or an
/// addendum (referenced by id and appended on send, so edits propagate).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Snippet {
    pub id: String,
    pub kind: SnippetKind,
    pub title: String,
    pub text: String,
    /// New nodes start with this addendum switched on.
    #[serde(default)]
    pub default_on: bool,
}

/// A network the user saved: cards and their links, placed on the canvas in one go. The page builds
/// it with the ordinary node and link commands (the built-in networks live in the page), so the
/// engine only keeps the list.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Network {
    pub id: String,
    pub title: String,
    /// One line: what it is for.
    #[serde(default)]
    pub about: String,
    /// Cards as `node_add` takes them, each with a `key` the links name; x/y are relative.
    #[serde(default)]
    pub nodes: Vec<serde_json::Value>,
    /// In the order they are drawn: a queued prompt is asked of the agent its last link comes from.
    #[serde(default)]
    pub links: Vec<NetLink>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct NetLink {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub on: On,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub each: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct AgentCfg {
    pub cmd: String,
    #[serde(default)]
    pub label: String,
    /// Screen substrings that mean "this needs a human" (trust / approval dialogs).
    #[serde(default)]
    pub attention: Vec<String>,
    /// How a chosen model reaches the command line (`{}` becomes the model), e.g. `--model {}`.
    /// Empty = the model is not selectable for this agent.
    #[serde(default)]
    pub model_arg: String,
    /// Fixed model choices, shown ahead of whatever `models_cmd` reports.
    #[serde(default)]
    pub models: Vec<String>,
    /// A command that lists the CLI's own models: `id<TAB>label` lines or a JSON catalog.
    #[serde(default)]
    pub models_cmd: String,
    /// How a reasoning level reaches the command line, e.g. `--effort {}`.
    #[serde(default)]
    pub effort_arg: String,
    #[serde(default)]
    pub efforts: Vec<String>,
    /// The flag that makes this agent act without asking (yolo). Empty = weft does not manage it.
    #[serde(default)]
    pub yolo_arg: String,
    /// Screen substrings that mean "idle, but still working on something it started in the
    /// background" (a shell it launched, a build). Such an agent is not finished yet.
    #[serde(default)]
    pub working: Vec<String>,
    /// Screen substrings in the agent's status bar that it shows only while a turn runs ("esc to
    /// interrupt"): a pause in its output is then not the end of the turn, and a message just sent
    /// has been taken.
    #[serde(default)]
    pub busy: Vec<String>,
    /// Status-bar substrings that say a message waits for the turn to end (Claude Code's input box
    /// then reads "Press up to edit queued messages"). The agent is in a turn, and a message sent
    /// while it works has been taken, wherever its text went: the queue above the spinner is out of
    /// sight in a view scrolled up, and shows the message rendered (no backticks).
    #[serde(default)]
    pub queued: Vec<String>,
    /// Status-bar substrings of a hint that stands where the status bar was for a few seconds
    /// (Claude Code's "paste again to expand" after a paste). It hides the turn marker: while it is
    /// there, the agent is taken to be where it was, in a turn or not.
    #[serde(default)]
    pub hints: Vec<String>,
    /// The end of the row a CLI puts over its input box while its own view of the transcript stands
    /// scrolled up (Claude Code: "Jump to bottom (ctrl+End) ↓", "1 new message (ctrl+End) ↓"; in any case,
    /// 2.1.358 writes "(ctrl+end)"), and
    /// the key that brings that view down. What the agent wrote last is out of sight then.
    #[serde(default)]
    pub scrolled: Vec<String>,
    #[serde(default)]
    pub bottom_key: String,
    /// Screen substrings (any case) that mean the CLI ran into its usage limit: the agent sleeps
    /// until the time the same lines name, then carries on (see engine/limits.rs).
    #[serde(default)]
    pub limits: Vec<String>,
    /// The first words (any case) of the line a CLI ends a turn with when the request to its model
    /// failed (no connection, the API overloaded): that turn is no answer. The agent waits a while
    /// and is told to carry on (see engine/limits.rs).
    #[serde(default)]
    pub errors: Vec<String>,
    /// The reasoning level applies only to these models (substrings; "" = the CLI's default
    /// model). Empty = every model.
    #[serde(default)]
    pub effort_models: Vec<String>,
    /// A one-shot command that names a card from its prompt, run with `sh -c`: the request is in
    /// `$WEFT_TITLE_REQ`, the name is the last line it prints. The CLI's smallest model at its
    /// lowest reasoning. Empty = the card keeps the first words of its prompt.
    #[serde(default)]
    pub title_cmd: String,
    /// A one-shot command that reads an agent's report for what it leaves to the person, run with
    /// `sh -c`: the request is in `$WEFT_ASKS_REQ`, the answer is JSON (see `asks::read`). The CLI's
    /// middle model at medium reasoning. Empty = weft's own rules read the report (src/asks.rs).
    #[serde(default)]
    pub asks_cmd: String,
    /// A one-shot command that prints how much of the plan is used, without a model request, run
    /// with `sh -c` at most every 15 minutes (see engine/usage.rs for what it may print). Empty = no
    /// meter for this agent.
    #[serde(default)]
    pub usage_cmd: String,
    /// How a new session gets the id weft picked for it (`{}`), e.g. `--session-id {}`. Empty = the CLI
    /// picks one and names it when it ends (`resume_hint`). See engine/resume.rs.
    #[serde(default)]
    pub session_arg: String,
    /// How the next process takes an ended session up again (`{}` = its id): `--resume {}`,
    /// `resume {}` (a subcommand: it goes right after the program). Empty = every process starts anew.
    #[serde(default)]
    pub resume_arg: String,
    /// How a twin starts on a copy of another card's session: `--resume {} --fork-session`, `fork {}`.
    /// Empty = no twins for this agent.
    #[serde(default)]
    pub fork_arg: String,
    /// What the CLI prints right before its session id when it ends ("codex resume ").
    #[serde(default)]
    pub resume_hint: String,
    /// Keys (tmux names) that end the CLI at its prompt the way a person would, so it names its session.
    #[serde(default)]
    pub exit_keys: Vec<String>,
    /// Cards of the agents that name the same `serial` take turns: while one of them works on a
    /// prompt, what the others have queued waits, and the one that has waited longest goes next.
    /// For a model server on this machine that answers one request at a time and holds one model
    /// in memory: two cards at once would make both wait, or load the other model from the disk
    /// for every request. Empty = the card goes whenever it can.
    #[serde(default)]
    pub serial: String,
    /// Where the CLI keeps the log of a session (`{}` = its id, `*` = anything within one name, `~/` = home,
    /// `${NAME:-~/.x}` = a folder a variable can move): `~/.claude/projects/*/{}.jsonl`. The result of a
    /// step whose agent handed none in is its last message in there (see engine/said.rs). Empty = it is
    /// read off the screen.
    #[serde(default)]
    pub session_log: String,
    /// The tokens a conversation holds before the CLI compacts it, by model (part of its name; "" = any
    /// other): the full mark of the gauge on a card (see engine/context.rs). Codex names its window in
    /// its log, which goes first. Nothing here and nothing in the log: no gauge.
    #[serde(default)]
    pub context: BTreeMap<String, u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Config {
    pub agents: BTreeMap<String, AgentCfg>,
    pub quiet_s: f64,
    pub ready_s: f64,
    pub submit_ms: u64,
    pub cols: u16,
    pub rows: u16,
    pub max_runs: u32,
    /// An agent told to `weft done` gets this long to do so before silence counts as finished.
    pub signal_grace_s: f64,
    /// Screen lines containing any of these are terminal chrome, not content.
    pub chrome: Vec<String>,
    pub library: Vec<Snippet>,
    /// The networks the user saved (the built-in ones are part of the page).
    pub networks: Vec<Network>,
    /// What the user chose last (agent, model, reasoning, addenda). Owned by the UI.
    pub prefs: serde_json::Value,
    /// Agents run without permission prompts unless a card (or the launch pad) switches it off.
    pub yolo: bool,
    /// How long weft keeps waiting for background work an idle agent announced (seconds).
    pub background_s: f64,
    /// Every prompt to an agent asks it to end with a `STATUS:` line (done, issue, waiting, failed)
    /// that weft reads from the output: before a chain hands the result on, and so that a lone card
    /// that asks a question needs the person instead of looking done. (The name is from when only
    /// chains had it.)
    pub chain_status: bool,
    /// How long an agent that said it is waiting may be silent before weft wakes it to check (seconds):
    /// first `recheck_s` (5 min), then 3x (15 min), then 6x (30 min) for each further check.
    pub recheck_s: f64,
    /// A finished card that is part of no flow goes to the archive after this long (seconds of work on
    /// the canvas: the clock stops while nobody is at it; 0 = never).
    pub archive_s: f64,
    /// A flow of several cards goes to the archive this long after its last step finished (likewise; 0 = never).
    pub archive_flow_s: f64,
    /// An agent that finished and has sat idle this long ends its process (seconds, wall clock;
    /// 0 = never). Its card and result stay; the next prompt starts a new process.
    pub rest_s: f64,
    /// Cards are named by their agent's `title_cmd` (until you rename one yourself).
    pub titles: bool,
    /// What a report leaves to the person is read by its agent's `asks_cmd` (else by weft's rules).
    pub asks: bool,
    /// An agent at its usage limit whose CLI names no reset time is woken to try again this often (seconds).
    pub limit_retry_s: f64,
    /// GitHub's CLI, which a CI check reads the runs of a commit with (`gh run list`, `gh run view`).
    pub gh: String,
    /// The command (`sh -c`) that tells the person outside the page that a card needs them: the
    /// title is in `$WEFT_NOTICE`, what the card asks in `$WEFT_NOTICE_TEXT`. Empty = no
    /// notifications. See engine/notices.rs.
    pub notify: String,
    /// A "for each" link gives its list to at most this many cards (the one it leads to and its
    /// copies), all at work at the same time; a longer list is shared out among them.
    pub each_max: usize,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            agents: default_agents(),
            quiet_s: 2.5,
            ready_s: 1.2,
            submit_ms: 300,
            cols: 110,
            rows: 34,
            max_runs: 25,
            signal_grace_s: 12.0,
            chrome: default_chrome(),
            library: default_library(),
            networks: Vec::new(),
            prefs: serde_json::json!({}),
            yolo: true,
            background_s: 600.0,
            chain_status: true,
            recheck_s: 300.0,
            archive_s: 600.0,
            archive_flow_s: 900.0,
            rest_s: 1800.0,
            titles: true,
            asks: true,
            limit_retry_s: 1200.0,
            gh: "gh".into(),
            notify: default_notify().into(),
            each_max: 6,
        }
    }
}

/// `desktop-entry` is the app in the dock (`weft desktop`): a click on the notification brings its
/// window to the front. The text is markup to notify-send: a `<` in a question is not.
fn default_notify() -> &'static str {
    if cfg!(target_os = "macos") {
        r#"osascript -e 'on run a' -e 'display notification (item 2 of a) with title (item 1 of a)' -e 'end run' -- "$WEFT_NOTICE" "$WEFT_NOTICE_TEXT""#
    } else {
        r#"notify-send --app-name=weft --icon=weft --hint=string:desktop-entry:weft -- "$WEFT_NOTICE" "$(printf %s "$WEFT_NOTICE_TEXT" | sed 's/&/\&amp;/g;s/</\&lt;/g')""#
    }
}

fn default_chrome() -> Vec<String> {
    strings(&[
        "bypass permissions",
        "shift+tab to cycle",
        "? for shortcuts",
        "esc to interrupt",
        "tmux detected",
        "ctrl+c to exit",
        "Cooked for",
        "Worked for",
        "Brewed for",
        "/effort",
        "paste again to expand",
        "focus-events",
        "scroll with PgUp",
        "to manage",
        "/model to change",
        "Ask Codex to do anything",
        "\u{2190} for agents",
        "Verbosity now defaults",
        "f2 to view",
        "Update installed",
        "/clear to save",
        "Compacted while idle",
        "ctrl+g to edit in",
    ])
}

fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// What Claude Code shows while something it started runs in the background. It names that work
/// in two places: the line under a turn ("✻ Brewed for 3s · done 7:07 · 1 shell, 2 monitors still
/// running") and its status bar ("⏵⏵ bypass permissions on · 1 shell, 2 monitors · ↓ to manage"),
/// which stays in sight while the view is scrolled up. Any kind can end the list, so every kind is
/// here, in both places. A turn that waits for agents it runs in the background ends with "✻ Waiting
/// for 2 background agents to finish". Only "shell(s) still running" was known: rubbermetrics n454
/// went quiet on "1 shell, 6 monitors still running" and its commit step asked it to commit
/// mid-work, n429 the same on "Waiting for 2 background agents to finish".
fn claude_background() -> Vec<String> {
    // its own words: "Artifact comment monitor" ends in "monitor", "remote/background dynamic workflow"
    // in "workflow". Not a bare "agent": the bar keeps "/tasks to see subagents · " after they ended
    let kinds = ["shell", "monitor", "team", "local agent", "cloud session", "MCP task", "workflow"];
    let mut v: Vec<String> = kinds
        .iter()
        .flat_map(|k| [format!("{k} still running"), format!("{k}s still running"), format!("{k} \u{b7} "), format!("{k}s \u{b7} ")])
        .collect();
    v.extend(strings(&["agent to finish", "agents to finish", "workflow to finish", "workflows to finish"]));
    v
}

/// The agents weft knows how to start. Everything here is only a default: the user's
/// `config.json` is merged over it, so an upgrade keeps improving what they did not touch.
fn default_agents() -> BTreeMap<String, AgentCfg> {
    let levels = ["low", "medium", "high", "xhigh", "max"];
    let mut m = BTreeMap::new();
    let claude = AgentCfg {
        cmd: "claude".into(),
        label: "Claude Code".into(),
        // the second is the one-time "bypass permissions" acceptance; then its own question tool
        // (AskUserQuestion: "Enter to select · ↑/↓ to navigate · Esc to cancel", then a review
        // page): typing into it would pick an answer for the person; the last is the footer of the
        // trust dialog, which since 2.1.302 numbers nothing and highlights "No, exit"
        attention: strings(&[
            "Yes, I trust this folder",
            "Do you want to proceed?",
            "Yes, I accept",
            "Enter to select ·",
            "Ready to submit your answers?",
            "Enter to confirm · Esc to cancel",
        ]),
        model_arg: "--model {}".into(),
        // Claude Code's aliases for the newest of each kind ("fable" is Fable 5.2 since 2.1.322),
        // the most capable first
        models: strings(&["fable", "opus", "sonnet", "haiku"]),
        effort_arg: "--effort {}".into(),
        efforts: strings(&levels),
        yolo_arg: "--dangerously-skip-permissions".into(),
        // "✻ Brewed for 3s · done 7:07 · 1 shell still running": it will wake up when it ends
        working: claude_background(),
        busy: strings(&["esc to interrupt"]),
        queued: strings(&["Press up to edit queued messages"]),
        // for some seconds after a paste the footer reads only this, "esc to interrupt" is gone
        hints: strings(&["paste again to expand"]),
        // a person scrolled its view up (the wheel on a card's terminal): the view stays there,
        // the turn's last lines with it out of sight. Ctrl+End brings it down (2.1.332)
        scrolled: strings(&["(ctrl+End) \u{2193}", "(ctrl+End)"]),
        bottom_key: "C-End".into(),
        // "You've hit your session limit · resets 3pm (Europe/Berlin)" (not the fast-mode one:
        // that only slows it down)
        limits: strings(&["you've hit your", "usage limit reached", "reached your weekly usage limit"]),
        // after its own retries: "API Error: Can't reach the API server — check your internet or
        // DNS (EAI_AGAIN)", "API Error: Repeated 529 Overloaded errors…", "Request timed out",
        // "Please run /login · API Error: 401…" (a login in another session lets the retry through)
        errors: strings(&["api error", "request timed out", "please run /login"]),
        // no tools: the request must not turn into work. No MCP servers and a system prompt of
        // its own: Claude Code's own and the person's MCP tools were 52k tokens of context to
        // read one request, without them it is 0.6k
        title_cmd: r#"claude -p "$WEFT_TITLE_REQ" --model haiku --effort low --no-session-persistence --tools "" --strict-mcp-config --system-prompt "Do what the request asks, nothing more.""#.into(),
        // (haiku took recaps and notes for questions and missed real ones: sonnet tells them apart)
        asks_cmd: r#"claude -p "$WEFT_ASKS_REQ" --model sonnet --effort medium --no-session-persistence --tools "" --strict-mcp-config --system-prompt "Do what the request asks, nothing more.""#.into(),
        // a command of its own: answered without the model, no tokens
        usage_cmd: "claude -p /usage --no-session-persistence --strict-mcp-config".into(),
        // weft picks the id, so it never has to be found (a fork gets one of its own as well)
        session_arg: "--session-id {}".into(),
        resume_arg: "--resume {}".into(),
        fork_arg: "--resume {} --fork-session".into(),
        session_log: "${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/{}.jsonl".into(),
        // far below the models' windows (1M): half of 350 compactions in the logs of December 2026
        // were at 368k or more, opus and sonnet alike (2.1.353 to 2.1.358); a conversation that had
        // rested a while was compacted at 226k already
        context: [(String::new(), 368_000)].into(),
        ..AgentCfg::default()
    };
    m.insert("claude".into(), claude.clone());
    // The same harness on a model that ollama serves on this machine, through `weft claude-local`
    // (extra/claude-local.sh: the model read into memory first, a short prompt, long waits). Made
    // for a PC without a big GPU, where Qwen 4 35B-A3B writes 6-11 tokens a second and Gemma 4 31B
    // about 4-5 (q4_K_M; q8_0 about 1), and they read a prompt at 33-110 tokens a second: slow, but
    // they work. One card at a time
    // (`serial`): ollama answers one request at a time and holds one model in memory. Qwen thinks at
    // its own levels (ollama passes them on), at high without one; Gemma does not think (the script
    // sends "thinking": disabled: at one token a second its thoughts take longer than the answer).
    // Answers are capped at 8k tokens, so Claude Code does not compact a 32k context after every
    // step (extra/claude-local.sh). Cards are named and their reports read by
    // Claude, as for the claude agent: a local model would take minutes for it, and unload the model
    // the card works with.
    m.insert(
        "claude-local".into(),
        AgentCfg {
            cmd: "weft claude-local".into(),
            label: "Local (ollama)".into(),
            models: strings(&["qwen4:35b-a3b", "gemma4:31b-it-q4_K_M", "gemma4:31b-it-q8_0"]),
            efforts: strings(&["low", "high", "xhigh"]),
            effort_models: strings(&["qwen"]),
            // no meter: the harness's /usage answers with the Claude plan's limits
            usage_cmd: String::new(),
            serial: "ollama".into(),
            // what it holds is what ollama is told to give the model: not known here
            context: BTreeMap::new(),
            ..claude.clone()
        },
    );
    // SubQ Savant, reached through the same harness and the local proxy (ANTHROPIC_BASE_URL): it
    // always reasons before it answers, high by default, and takes only low, high or max ("none"
    // is refused with a 400). Its model id is subq-savant-latest: there is no "savant" alias in
    // the CLI (its aliases are fable, opus, sonnet, haiku).
    //
    // Its command is the `claude-savant` wrapper, not bare `claude`: the wrapper points the
    // harness at the local proxy (its address, auth token and model) and starts the proxy when it
    // is down, which it is after a reboot. Bare `claude` falls back to the Claude login, where
    // subq-savant-latest does not exist ("There's an issue with the selected model").
    m.insert(
        "claude-savant".into(),
        AgentCfg {
            cmd: "claude-savant".into(),
            label: "SubQ Savant".into(),
            models: strings(&["subq-savant-latest"]),
            efforts: strings(&["low", "high", "max"]),
            // no meter: the harness's /usage answers with the Claude plan's limits, which are not
            // this agent's (SubQ has no such command)
            usage_cmd: String::new(),
            // where the harness compacts for this model is not known
            context: BTreeMap::new(),
            title_cmd: r#"claude-savant -p "$WEFT_TITLE_REQ" --model subq-savant-latest --effort low --no-session-persistence --tools "" --strict-mcp-config --system-prompt "Do what the request asks, nothing more.""#.into(),
            asks_cmd: r#"claude-savant -p "$WEFT_ASKS_REQ" --model subq-savant-latest --effort high --no-session-persistence --tools "" --strict-mcp-config --system-prompt "Do what the request asks, nothing more.""#.into(),
            ..claude
        },
    );
    m.insert(
        "codex".into(),
        AgentCfg {
            cmd: "codex".into(),
            label: "Codex".into(),
            // 0.170 asks "Trust this folder?" ("› 1. Trust and continue") and, when a hook is new
            // or changed, "Hooks need review" before its first prompt
            attention: strings(&[
                "Do you trust the contents of this directory",
                "Trust this folder?",
                "Trust and continue",
                "Hooks need review",
                "Would you like to run the following command",
                // blocking self-update menu: Enter would pick "Update now"
                "Update now",
                "Skip until next version",
            ]),
            model_arg: "-m {}".into(),
            models_cmd: "codex debug models".into(),
            effort_arg: "-c model_reasoning_effort={}".into(),
            // 0.170 adds "ultra" above max (`codex debug models`: the GPT-6 sol/astra/terra models)
            efforts: strings(&["low", "medium", "high", "xhigh", "max", "ultra"]),
            yolo_arg: "--dangerously-bypass-approvals-and-sandbox".into(),
            working: strings(&["background terminal"]),
            busy: strings(&["esc to interrupt"]),
            // "You've hit your usage limit. ... or try again at 3:04 PM."
            limits: strings(&["you've hit your usage limit"]),
            // "■ stream disconnected before completion: error sending request for url (…)",
            // "■ exceeded retry limit, last status: 529"
            errors: strings(&["stream disconnected", "error sending request", "exceeded retry limit"]),
            title_cmd: r#"codex exec -m gpt-6-luna -c model_reasoning_effort=low -s read-only --ephemeral --skip-git-repo-check "$WEFT_TITLE_REQ""#
                .into(),
            asks_cmd: r#"codex exec -m gpt-6-luna -c model_reasoning_effort=medium -s read-only --ephemeral --skip-git-repo-check "$WEFT_ASKS_REQ""#
                .into(),
            // `codex exec` has no command for it: its app server answers `account/rateLimits/read`
            // (no model request, ~0.6 s; stdin closes once the answer is in, which ends it). Without
            // it, the newest session log that has them: every turn logs the limits it was told
            usage_cmd: r#"t=$(mktemp); { printf '%s\n' '{"method":"initialize","id":1,"params":{"clientInfo":{"name":"weft","version":"1"}}}' '{"method":"initialized"}' '{"method":"account/rateLimits/read","id":2}'; i=0; while [ $i -lt 150 ] && ! grep -q '"id":2' "$t"; do sleep 0.2; i=$((i+1)); done; } | codex app-server >"$t" 2>/dev/null; l=$(grep -h '"id":2,"result"' "$t"); rm -f "$t"; if [ -n "$l" ]; then printf '%s\n' "$l"; exit 0; fi; for f in $(find "${CODEX_HOME:-$HOME/.codex}/sessions" -name 'rollout-*.jsonl' -mtime -31 2>/dev/null | xargs -r ls -t | head -n 5); do l=$(grep -h '"rate_limits":{"' "$f" | tail -n 1); if [ -n "$l" ]; then printf '%s\n' "$l"; break; fi; done"#
                .into(),
            // one Ctrl+C at its prompt ends it with "To continue this session, run: codex resume <id>"
            resume_arg: "resume {}".into(),
            fork_arg: "fork {}".into(),
            resume_hint: "codex resume ".into(),
            exit_keys: strings(&["C-c"]),
            session_log: "${CODEX_HOME:-~/.codex}/sessions/*/*/*/rollout-*{}.jsonl".into(),
            ..AgentCfg::default()
        },
    );
    // agy: --effort is low|medium|high and only fits its default model; the other models either
    // carry the level in their name (gemini-3.8-flash-high) or have none (claude, gpt-oss), and
    // agy drops the whole model choice when the two disagree
    m.insert(
        "agy".into(),
        AgentCfg {
            cmd: "agy".into(),
            label: "Antigravity".into(),
            attention: strings(&["Do you trust the contents of this project"]),
            model_arg: "--model {}".into(),
            models_cmd: "agy models".into(),
            effort_arg: "--effort {}".into(),
            efforts: strings(&["low", "medium", "high"]),
            effort_models: vec![String::new()],
            yolo_arg: "--dangerously-skip-permissions".into(),
            // "⚠ You've reached your Google AI Pro · Trial quota limit. Resets Jan 5 at 10:01 AM." (2027-01-01:
            // it was a card's result), then a menu ("Not now / Wait until quota resets Jan 5 at 10:01 AM");
            // the others are the usual quota messages of Google's models
            limits: strings(&["quota limit. resets", "wait until quota resets", "usage limit reached", "exhausted your", "quota exceeded", "you've hit your"]),
            // the reasoning level is in the model's name (an --effort beside it drops the model)
            title_cmd: r#"agy -p "$WEFT_TITLE_REQ" --model gemini-3.8-flash-low"#.into(),
            asks_cmd: r#"agy -p "$WEFT_ASKS_REQ" --model gemini-3.8-flash-medium"#.into(),
            // a command of its own (no tokens): its JSON names the group of models of each limit
            usage_cmd: "agy -p /usage --output-format json".into(),
            // the second Ctrl+C ends it with "Resume with -c (or command below): agy --conversation=<id>"
            resume_arg: "--conversation {}".into(),
            resume_hint: "--conversation=".into(),
            exit_keys: strings(&["C-c", "C-c"]),
            session_log: "~/.gemini/antigravity-cli/brain/{}/.system_generated/logs/transcript_full.jsonl".into(),
            ..AgentCfg::default()
        },
    );
    m.insert("sh".into(), AgentCfg { label: "Shell".into(), ..AgentCfg::default() });
    m
}

fn snip(id: &str, kind: SnippetKind, title: &str, text: &str, default_on: bool) -> Snippet {
    Snippet { id: id.into(), kind, title: title.into(), text: text.into(), default_on }
}

pub fn default_library() -> Vec<Snippet> {
    vec![
        snip("plan", SnippetKind::Prompt, "Plan", "Analyze the task and write a concrete, step-by-step implementation plan. Do not modify any files.\n\nTask:\n", false),
        snip("implement", SnippetKind::Prompt, "Implement", "Implement the following. Keep the change focused, make sure the project builds and the existing tests pass.\n\n", false),
        snip("review", SnippetKind::Prompt, "Review", "Review the work from the previous step: look for bugs, missed edge cases and regressions. List concrete findings with file and line. Do not modify files.\n\n{{inputs}}", false),
        snip("fix", SnippetKind::Prompt, "Fix findings", "Fix the issues listed below, then re-run the tests.\n\n{{inputs}}", false),
        snip("tests", SnippetKind::Prompt, "Write tests", "Write tests for the behaviour described below. Run them and make sure they pass.\n\n", false),
        snip("summarize", SnippetKind::Prompt, "Summarize", "Summarize the results below into a short report for the user: what was done, what is open.\n\n{{inputs}}", false),
        snip("report-done", SnippetKind::Addendum, "Report with weft commands", crate::words::REPORT_ADDENDUM, true),
        snip("concise", SnippetKind::Addendum, "Be concise", "Keep your answers short. No preamble, no recap of the task.", false),
        snip("no-commit", SnippetKind::Addendum, "No commits", "Do not commit or push. Leave all changes in the working tree.", false),
        snip("scope", SnippetKind::Addendum, "Stay in scope", "Only change what the task requires. Mention anything else you notice instead of fixing it.", false),
    ]
}

/// When this binary was built (see build.rs).
pub const BUILD: &str = env!("WEFT_BUILD");

// ---------------------------------------------------------------- paths & io

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/tmp"))
}

/// An XDG base folder (`XDG_CONFIG_HOME` ...), else where it is by default under the home folder.
fn xdg(var: &str, default: &str) -> PathBuf {
    std::env::var_os(var).map(PathBuf::from).unwrap_or_else(|| home().join(default))
}

/// Where the person's settings are kept (every program's, not only weft's).
pub fn config_home() -> PathBuf {
    xdg("XDG_CONFIG_HOME", ".config")
}

/// Where the person's programs keep their files (desktop entries, icons, weft's extension).
pub fn data_home() -> PathBuf {
    xdg("XDG_DATA_HOME", ".local/share")
}

pub fn config_dir() -> PathBuf {
    config_home().join("weft")
}

/// The user's own settings: only what they changed, merged over the built-in defaults.
pub fn config_path() -> PathBuf {
    config_dir().join("config.json")
}

pub fn state_dir() -> PathBuf {
    xdg("XDG_STATE_HOME", ".local/state").join("weft")
}

/// FNV-1a: a small, stable hash, for noticing that a screen changed and for short ids.
pub fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Short, stable id for a project directory (FNV-1a of its canonical path).
pub fn project_id(dir: &Path) -> String {
    let h = fnv1a(dir.to_string_lossy().as_bytes());
    format!("{:08x}", (h ^ (h >> 32)) as u32)
}

pub fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p)?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, data)?;
    fs::rename(tmp, path)
}

pub fn load_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

pub fn save_json<T: Serialize>(path: &Path, v: &T) {
    if let Ok(s) = serde_json::to_vec_pretty(v) {
        let _ = write_atomic(path, &s);
    }
}

/// Objects merge key by key (so a partial `agents.codex` entry keeps the other
/// built-in fields); arrays and scalars from the user replace the default.
fn merge(base: &mut serde_json::Value, user: &serde_json::Value) {
    use serde_json::Value;
    match (base, user) {
        (Value::Object(b), Value::Object(u)) => {
            for (k, v) in u {
                merge(b.entry(k.clone()).or_insert(Value::Null), v);
            }
        }
        (b, u) => *b = u.clone(),
    }
}

/// Built-in defaults overlaid with the user's `config.json`. The file only ever
/// holds what the user changed, so upgrades keep improving the defaults.
pub fn load_config() -> Config {
    let mut base = serde_json::to_value(Config::default()).unwrap_or_default();
    if let Some(user) = load_json::<serde_json::Value>(&config_path()) {
        merge(&mut base, &user);
    }
    let mut cfg: Config = serde_json::from_value(base).unwrap_or_default();
    follow_wording(&mut cfg.library);
    cfg
}

/// The library is saved whole, so a built-in snippet the person never touched would keep an old
/// wording forever: one that still reads as weft once wrote it gets the current text.
fn follow_wording(library: &mut [Snippet]) {
    for s in library.iter_mut().filter(|s| s.id == "report-done") {
        if crate::words::REPORT_ADDENDUM_BEFORE.contains(&s.text.as_str()) {
            s.text = crate::words::REPORT_ADDENDUM.into();
        }
    }
}

/// Persist one key of the user's config without freezing any other default.
pub fn save_config_key(path: &Path, key: &str, value: serde_json::Value) {
    let mut cur = load_json::<serde_json::Value>(path).unwrap_or_else(|| serde_json::json!({}));
    if let Some(o) = cur.as_object_mut() {
        o.insert(key.into(), value);
    }
    save_json(path, &cur);
}

/// Keep runtime files (prompt files, state, filed work, snapshots) out of `git add .`. flow.json too:
/// it is written whenever a card moves, and Claude Code shows each change of a file git does not
/// ignore under whatever shell command an agent runs at the time, with the other cards' prompts in
/// the diff, on a screen weft reads results off. A folder weft worked in before one of them existed
/// gets the ones it is missing.
pub fn ensure_weft_gitignore(dir: &Path) {
    const IGNORED: [&str; 7] = ["run/", "shots/", "state.json", "archive.json", "archive/", "cp/", "flow.json"];
    let p = dir.join(".weft").join(".gitignore");
    let have = fs::read_to_string(&p).unwrap_or_default();
    let miss: Vec<&str> = IGNORED.into_iter().filter(|w| !have.lines().any(|l| l.trim() == *w)).collect();
    if !miss.is_empty() {
        let sep = if have.is_empty() || have.ends_with('\n') { "" } else { "\n" };
        let _ = write_atomic(&p, format!("{have}{sep}{}\n", miss.join("\n")).as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_built_in_snippet_left_as_weft_wrote_it_follows_the_new_wording() {
        let mut lib = default_library();
        let report = lib.iter_mut().find(|s| s.id == "report-done").unwrap();
        report.text = crate::words::REPORT_ADDENDUM_BEFORE[0].into();
        let mut own = lib.clone();
        own.iter_mut().find(|s| s.id == "report-done").unwrap().text.push_str("\nAlso say which tests you ran.");
        follow_wording(&mut lib);
        follow_wording(&mut own);
        assert_eq!(lib.iter().find(|s| s.id == "report-done").unwrap().text, crate::words::REPORT_ADDENDUM);
        assert!(own.iter().find(|s| s.id == "report-done").unwrap().text.ends_with("which tests you ran."), "the person's own text stays");
    }
}
