# Angular CLI MCP Server

The Angular CLI includes a Model Context Protocol (MCP) server that lets Claude Code interact directly with the Angular CLI. It provides tools for searching docs, best practices, migrations, running the dev server, and running build/test targets.

## Available Tools (Default)

When the MCP server is enabled, AI agents have access to the following tools:

| Name                        | Description                                                                                               |
| :-------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `ai_tutor`                  | Launches an interactive AI-powered Angular tutor.                                                         |
| `devserver_start`           | Starts a dev server (`ng serve`) in the background. Returns immediately.                                  |
| `devserver_stop`            | Stops the dev server.                                                                                     |
| `devserver_wait_for_build`  | Returns the logs of the most recent build in a running dev server.                                        |
| `get_best_practices`        | Retrieves the Angular Best Practices Guide (crucial for standalone components, typed forms, etc.).        |
| `list_projects`             | Lists all applications and libraries in the workspace by reading `angular.json`.                          |
| `onpush_zoneless_migration` | Analyzes code and provides a plan to migrate it to `OnPush` change detection (prerequisite for zoneless). |
| `run_target`                | Runs a configured architect target such as build, test, lint, e2e or deploy.                              |
| `search_documentation`      | Searches the official documentation at `https://angular.dev`.                                             |

Tool names and availability change between CLI versions; check https://angular.dev/ai/mcp for the version you use.

## Configuration in Claude Code

Register the server with `claude mcp add`; everything after `--` is the command Claude Code runs:

```bash
claude mcp add angular-cli -- npx -y @angular/cli mcp
```

Pick where the registration is stored with `--scope`:

- `local` (default): stored in `~/.claude.json`, for the current project only.
- `project`: stored in `.mcp.json` at the repository root, shared with the team; Claude Code asks for approval before using it.
- `user`: stored in `~/.claude.json`, available in all your projects.

```bash
claude mcp add --scope project angular-cli -- npx -y @angular/cli mcp
```

The equivalent project `.mcp.json` in the repository root:

```json
{
  "mcpServers": {
    "angular-cli": {
      "command": "npx",
      "args": ["-y", "@angular/cli", "mcp"]
    }
  }
}
```

Check the registration with `claude mcp list` or `claude mcp get angular-cli`, and with `/mcp` inside a session.

## Command Options

Server flags go after `mcp`, either at the end of the `claude mcp add` command or in the `args` array:

- `--read-only`: Only registers tools that do not modify the project.
- `--local-only`: Only registers tools that do not require an internet connection.

Example for read-only mode:

```bash
claude mcp add angular-cli -- npx -y @angular/cli mcp --read-only
```

```json
{
  "mcpServers": {
    "angular-cli": {
      "command": "npx",
      "args": ["-y", "@angular/cli", "mcp", "--read-only"]
    }
  }
}
```
