# Project-Isolated AOCI MCP Rule

This repository (`F:\AI\所有项目\Hitsoundbox客户端`) uses its own project-level AOCI MCP plugin `aoci-hitsoundbox` (registered in Antigravity as `aoci-hitsoundbox_aoci`).

- When running `aoci_rules` / `aoci_overview` / `aoci_maintain` / `aoci_update_entry` in this repository, **only call `aoci-hitsoundbox_aoci`** and verify `runtime_repository_root` is `F:\AI\所有项目\Hitsoundbox客户端`.
- Never call an AOCI MCP server pointing to another repository; indices and baselines are strictly isolated per project.
- **On-Demand Loading (Overrides `<!-- aoci:begin -->`)**: Do **NOT** automatically run full `aoci_overview` at session start or after context compaction. Default to `aoci_search`, `aoci_get_entries`, `aoci_overview(check_only=true)`, and direct file reads; run full `aoci_overview` only when explicitly requested by the user or genuinely required for a cross-module architecture refactor / full-repo audit.
