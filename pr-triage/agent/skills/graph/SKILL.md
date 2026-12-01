---
name: graph
description: Read a repo's import graph in under a second. Shows what depends on a file and which tests cover it, whether a helper already exists, and what a branch changed structurally. Use it when knowing a change's reach would settle its tier.
---

# Graph

The tool is construct's `graph.mjs`, published in the public repository github.com/sgathrid/agent-smith (pinned to a commit). Fetch it when you need it:

```sh
G=/tmp/graph.mjs
REF=a305f4a8fe201cddd6449054bbe8c1ab6cea2401
curl -fsSL "https://raw.githubusercontent.com/sgathrid/agent-smith/$REF/construct/scripts/graph.mjs" -o "$G"
curl -fsSL "https://raw.githubusercontent.com/sgathrid/agent-smith/$REF/construct/skills/graph/SKILL.md"
```

The second file is construct's own guide to the tool. Follow it, with `$G` in place of `${CLAUDE_PLUGIN_ROOT}/scripts/graph.mjs`, and run the commands from the repository root, `/workspace/<repository>`.
