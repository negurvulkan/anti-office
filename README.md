# Anti-Office

**Antigravity-Port von [lazy088/claude-office](https://github.com/lazy088/claude-office) für macOS & Node.js.**

Erlebe deine laufenden **Antigravity**-Sessions live in einem begehbaren 3D-Büro (Three.js + VRM):
- **Live-Aktivität**: Dateien lesen/schreiben, Code-Diffs auf dem großen Bildschirm, Terminal-Befehle, Web-Suche und Nachdenken am Fenster.
- **To-do-Whiteboard**: `update_steps`-Checklisten erscheinen live auf dem Whiteboard.
- **Subagenten-Helfer**: `invoke_subagent` / `swarm` lassen kleine Helfer an die 15 Schreibtische im Büro laufen.
- **Sitzungs-Übersicht (`Tab`)**: Listet lokale Antigravity-Konversationen aus `~/.gemini/antigravity/brain/` zum schnellen Wechseln.
- **Privatsphäre**: Läuft rein lokal auf `127.0.0.1` mit Ticket-/Cookie-Auth, striktem CSP und automatischer Secret-Redaktion.

## Schnellstart

1. **Plugin in Antigravity installieren** (einmalig, oder direkt im 3D-Fenster unter *Esc → Connect to Antigravity → Install*):
   ```bash
   cp -R anti-office-plugin ~/.gemini/config/plugins/anti-office
   ```
2. **Anti-Office starten**:
   ```bash
   npm start
   ```
   Dadurch startet der lokale Node.js-Server (`host/server.mjs`) und öffnet das 3D-Büro in einem eigenen Chrome-App-Fenster (`--app=...`).

   Ohne Fenster (nur URL ausgeben):
   ```bash
   npm run headless
   ```

## Architektur

- `anti-office-plugin/`: Eigenständiges Antigravity-Plugin (`plugin.json`, `hooks.json`, `hooks/bridge.mjs`, `skills/anti-office/SKILL.md`, `lib/redact.mjs`, `lib/antigravity-mapper.mjs`).
- `host/server.mjs` & `host/watcher.mjs`: Plattformübergreifender Node.js-Bridge-Server (ersetzt `host/host.cs`) inkl. Echtzeit-Watcher für `~/.gemini/**/brain/*/.system_generated/logs/transcript.jsonl`.
- `sketch/`: Die Three.js- + VRM-3D-Welt, angepasst für macOS-POSIX-Pfade, Finder-Integration und Antigravity-Toolnamen.

## Lizenzen & Credits

- Der Code steht unter der **MIT-Lizenz** ([LICENSE](LICENSE)), basierend auf `lazy088/claude-office`.
- Das 3D-Charaktermodell (`sketch/hero/claude-chan.vrm`), `sketch/src/claude-chan.js` sowie die Charakter-Icons stehen unter **CC BY-NC-SA 4.0** (nicht-kommerziell, Namensnennung, Weitergabe unter gleichen Bedingungen). Details siehe [CREDITS.md](CREDITS.md) und [sketch/hero/LICENSE.md](sketch/hero/LICENSE.md).
