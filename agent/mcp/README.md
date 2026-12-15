# MD Review MCP server

An [MCP](https://modelcontextprotocol.io) server that gives an AI agent tools for a vault
of Markdown notes reviewed with the MD Review plugin. The agent reads notes with their
review threads inline, answers and opens threads, edits notes with exact replacements, and
looks up headings, labels and links, without reading whole files or calling shell tools.
Every write to a `<note>.review.json` file follows the same format and rules as the plugin.

## Requirements

- Node.js 20 or newer. The server uses the standard library only; there is no npm step.
- A built plugin: run `./build.sh` in the repository root first. The server loads
  `dist/core.js`, and without it stops with `dist/core.js not found: run ./build.sh first`.

## Register the server

With Claude Code:

```bash
claude mcp add --scope user md-review -- node <repo>/agent/mcp/server.js --config <file>
```

`<repo>` is the absolute path of this repository and `<file>` the configuration file
described below. Any other MCP client starts the same command; the server talks JSON-RPC
over standard input and output, and writes its log lines to standard error.

Without `--config`, the server reads the file named by the environment variable
`MD_REVIEW_MCP_CONFIG`, or else `~/.config/md-review-mcp/config.json`.

Claude Code starts the server in the directory of each session. When `node` comes from a
version manager that picks the version per directory, such as asdf, the server fails in a
directory without a version file: the client shows only `Connection closed`, and its MCP log
shows the version manager's message. Give the version in the registration, or use the
absolute path of `node`:

```bash
claude mcp add --scope user md-review -e ASDF_NODEJS_VERSION=20.19.4 -- node <repo>/agent/mcp/server.js --config <file>
```

Put the server name before `-e`: the option takes several values and would read the name
as one more variable.

## Configuration

A JSON file; [`config.example.json`](config.example.json) shows every key.

| Key | Default | Meaning |
|---|---|---|
| `vault` | required | The vault folder. `~` is expanded; a relative path is resolved against the folder of the configuration file. Tools refuse every path outside it, also after resolving `..` and symbolic links. |
| `cacheDir` | `~/.cache/md-review-mcp` | Folder for the block records and the rendered diagrams. `~` is expanded; a relative path is resolved against the folder of the configuration file. |
| `summaryHeadings` | `["Summary", "In one minute"]` | Headings whose section gives a note's summary in link cards (its first two sentences); without such a heading, the text under the title is used. |
| `exclude` | `[".obsidian/**", "**/_archive/**"]` | Globs of vault-relative paths that listings and searches skip. Folders and files whose name starts with `.` (such as `.trash/`) are always skipped. |
| `maxCards` | `20` | Maximum number of link cards under one result. |
| `checks` | `[]` | Commands that check a note after `edit_note` and `write_note`. |
| `move` | none | The command behind `move_note`; without it `move_note` fails. |
| `render` | none | The command behind `render_diagrams`; without it `render_diagrams` fails. |

Globs: `**/` matches zero or more folders, `*` matches within one path segment, and `?`
matches one character.

### Commands

Each command is an array: the program and its arguments. The server runs it without a
shell, in the vault folder, with empty standard input. A `~` at the start of the program
is expanded. Placeholders are replaced in every argument, also inside a longer argument
such as `--file={note}`. The output (standard output and standard error together) is cut
to 4,000 characters. A command that runs longer than 120 seconds is stopped.

- `checks`: a list of `{ "name", "when", "command" }`. `when` is a glob of the
  vault-relative note path; every check whose glob matches runs, in configuration order.
  Placeholder: `{note}`, the absolute path of the note. Exit code 0 shows `PASS <name>`;
  any other shows `FAIL <name> (exit <code>)` and the output. A failing check does not undo
  the edit.
- `move`: `{ "command", "renameArgs" }`. Placeholders: `{source}`, the absolute path of the
  note; `{destination}`, the absolute path of the destination folder; `{name}`, the new
  name (a plain file name; the server refuses `/`, `\`, `..` and a name that starts with `-`). `renameArgs` (optional) are appended to the command only when the agent passes a
  new name. The command must also move the note's `.review.json` file (and its
  `.review-assets/` folder) and update the links to the note. The server never moves files
  itself.
- `render`: `{ "command" }`. Placeholders: `{note}`, the absolute path of the note;
  `{outDir}`, a new empty folder under `<cacheDir>/renders/`. When the command writes
  `<outDir>/diagrams.png`, the result gives its absolute path. `<cacheDir>/renders/` keeps
  one folder per `render_diagrams` call and is safe to delete.

## Tools

| Tool | What it does |
|---|---|
| `read_note` | Reads a note as numbered lines, with the review threads shown under the lines they comment on, the review's turn in the header and link cards for the linked notes. |
| `list_threads` | Lists the review threads of a note or a folder, one line each, filtered by whose move they wait for, and names each note the user handed to the agent. |
| `reply_thread` | Appends the agent's reply to a review thread and sets its state; `hand_back: true` hands the review back to the user. |
| `hand_back` | Hands the review back to the user without a reply, for a review pass that wrote none. |
| `open_thread` | Opens a new agent thread on lines of a note, to ask one question or propose one change. |
| `edit_note` | Changes a note with exact text replacements, all or none, and lists the threads on the changed lines and the check results. |
| `write_note` | Creates a note, or replaces one with `overwrite: true`, and lists the threads whose text is gone and the check results. |
| `outline` | Lists the headings and labelled items of a note, with the number of open threads per heading. |
| `find_label` | Finds a labelled item such as `Q5` or `^q5` in a note, a folder or the whole vault. |
| `search` | Searches notes line by line for a text, a regular expression or links to a note. |
| `list_notes` | Lists one folder: subfolders, then notes with their status, date, topic and open threads; with `name`, finds notes by file name in all subfolders. |
| `move_note` | Moves a note into another folder, optionally under a new name, with the configured `move` command. |
| `render_diagrams` | Renders the diagrams of a note with the configured `render` command and returns the path of the image. |

Each tool's own description, which the agent sees, gives the exact output format.

## Block records

`read_note` saves what the agent saw of each labelled item in
`<cacheDir>/records/<SHA-1 of the note's absolute path>.json`. On the next read it warns
about a thread whose item changed while the thread got no reply from the agent. The records
are a cache: deleting them loses only the pending warnings.

## Tests

From the repository root:

```bash
./build.sh && ( for t in test/core.test.js test/main-bundle.test.js test/mcp/*.test.js; do node "$t" || exit 1; done )
```

Every test file prints `<n> tests passed` and exits non-zero on the first failure.
