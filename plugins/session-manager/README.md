# session-manager

Tools that let the Companion act as a session manager over the owner's sessions in
every directory. Active only in the `companion` profile.

| tool | does |
|---|---|
| `session_list` | Lists sessions of every directory (id, directory, title, last activity, running), optionally filtered by text in title/directory or by message content. |
| `session_start` | Starts a new session in a project directory, or in a fresh `jobs/<date>-<name>` folder under the caller's workspace, with a first message. |
| `session_wait` | Waits until a session ends its turn or needs input, and returns its latest answer. |

Messages to an existing session go through the native `session_send_message`.

## Why

DSH's `session_search`/`session_trace` authorize a target only when its `cwd` is
exactly the caller's, so an assistant living in its own workspace cannot see project
sessions; `session_send_message` needs an id and never waits. All three tools call the
Host's `sessionController` (`list`, `search`, `create`, `prompt`, `wait`), the same API the
Web session list uses, so they add no storage reading of their own.

Config: `jobsRoot` (default `<caller cwd>/jobs`) is where `session_start` makes scratch folders.
