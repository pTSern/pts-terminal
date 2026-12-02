# `pts-terminal` — Interactive TUI Terminal for Cocos Creator

Dual-compatible dockable Cocos Creator extension (**2.4.x** `>=2.4.1` and **3.8.8**) embedding a real **`xterm.js`** VT/ANSI terminal backed by **`node-pty` ConPTY** so you can run shells (`CMD`, `PowerShell`, `Git Bash`, custom) and AI Agent TUIs (`agy`, `claude`, `omp`, `codex`) directly inside Cocos Editor.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Renderer["Cocos Editor Panel (ShadowRoot DOM)"]
        PanelEntry["terminal-panel-2x.js / terminal-panel-3x.js"]
        Core["TerminalPanelController<br/>Top [Terminal | Setting] Tabs + [+ Create] Menu + Bottom Tab List"]
        Xterm["xterm.js + FitAddon + WebLinksAddon<br/>(dist/vendor/xterm-bundle.js + xterm-css.js)"]
        Bridge["host-bridge.ts<br/>Editor.Message (3.x) / Editor.Ipc (2.4.x)"]
        PanelEntry --> Core --> Xterm
        Core --> Bridge
    end

    subgraph MainHost["Extension Host Process (dist/main.js)"]
        MainMod["main.ts<br/>load / unload / methods / messages"]
        Guard2x["keyboard-guard-2x.ts<br/>before-input-event Menu Guard"]
        PtyMgr["PtySessionManager (pty-host.ts)<br/>128 KB Ring Buffer + Dual Backend"]
        Cleanup["pty-cleanup.ts<br/>Safe ConPTY Socket + Worker Disposal"]
        MainMod --> PtyMgr
        MainMod --> Guard2x
        PtyMgr --> Cleanup
    end

    subgraph Backends["PTY Process Backends (Windows ConPTY)"]
        InProc["in-process node-pty<br/>(Electron N-API win32-x64)"]
        Worker["node-worker fallback<br/>(node.exe + pty-worker.js)"]
        Child["CMD / PowerShell / Git Bash / AI Agents"]
        InProc --> Child
        Worker --> Child
    end

    Bridge <--> MainMod
    PtyMgr --> InProc
    PtyMgr --> Worker
```

---

## Features

- **`[Terminal | Setting]` Top-Right Panel Tabs**: Switch cleanly between live terminal sessions and the full Windows-Terminal-style Configuration view.
- **`[+ Create ▾]` Profile Dropdown**: Single left toolbar button listing all configured **Shells** and **AI Agents**.
- **Configurable Profiles (`CMD` Default)**:
  - Built-in profiles: `Command Prompt (CMD)` *(default)*, `Windows PowerShell`, `Agy CLI`, `Agy Continue (-c)`.
  - One-click quick-add presets in **Setting**: `Git Bash`, `PowerShell 7 (pwsh)`, `Claude Code`, `OMP Agent`, `Codex CLI`, plus custom **Shell** or **AI Agent** profiles supporting `{projectRoot}` variable expansion and optional working directory overrides.
- **Customizable Keybindings (No Modal Locks)**:
  - Default Cocos-safe bindings (`Alt+]` next tab, `Alt+[` prev tab, `Alt+T` new tab, `Alt+W` close tab, `Alt+R` rename tab, `Ctrl+Shift+C` copy, `Ctrl+V` paste, `Ctrl+=`/`-`/`0` font zoom).
  - Live **Record** / **Clear** / **Reset Keybindings** controls in **Setting** so developers can avoid any key conflicts in their workflow.
- **Bottom Tab Strip & Themes**: Supports **Catppuccin Mocha**, **Catppuccin Macchiato**, **Cocos Dark**, and official Cocos Editor neutral-gray **`cocos`** (`#2b2b2b`), plus double-click inline rename, middle-click close, `‹`/`›` steppers, and `active/total` counter.

---

## Using in Cocos Creator

- **Cocos Creator 3.8.8**: Open **Extension -> pTS Terminal -> Open Terminal**.
- **Cocos Creator 2.4.x**: Link via NTFS junction into `packages\pts-terminal`:
  ```powershell
  New-Item -ItemType Junction -Path "<YOUR_2X_PROJECT>\packages\pts-terminal" -Target "E:\__pTSern\ecs-base\extensions\pts-terminal"
  ```
  Then open **Package -> pTS Terminal -> Open Terminal**.
