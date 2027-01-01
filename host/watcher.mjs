/**
 * Watches Antigravity brain directories and transcript.jsonl files so the
 * 3D office visualizes live & historical Antigravity conversations even if
 * hooks are not yet firing or a session was opened beforehand.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {
  buildEditResult,
  buildHistoryBundle,
  cleanUserInput,
  extractUsage,
  formatModelName,
  normalizeArgsObject,
  normalizeToolArgs,
  parseTranscriptLines,
  summarizeTranscriptMeta,
} from '../anti-office-plugin/lib/antigravity-mapper.mjs';
import { cut, trim } from '../anti-office-plugin/lib/redact.mjs';

const GEMINI_PRODUCTS = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
const MAX_SESSIONS = 40;
const ACTIVE_MS = 10 * 60 * 1000;

export class AntigravityWatcher {
  constructor({ onEvents, onSessionActive }) {
    this.onEvents = onEvents;
    this.onSessionActive = onSessionActive;
    this.sessions = new Map(); // id -> { id, transcriptPath, root, title, lastTimestamp, status, processedSteps, hookSteps, mtimeMs, size }
    this.hookSeen = new Map(); // id -> last timestamp when hooks posted
    this.timer = null;
  }

  start() {
    this.scan();
    this.timer = setInterval(() => this.scan(), 500);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  markHookActive(sessionId) {
    this.hookSeen.set(sessionId, Date.now());
  }

  /** Discover transcript.jsonl files under ~/.gemini/<product>/brain/<id>/. */
  discoverTranscriptPaths() {
    const geminiDir = join(homedir(), '.gemini');
    const found = [];
    for (const product of GEMINI_PRODUCTS) {
      const brainDir = join(geminiDir, product, 'brain');
      if (!existsSync(brainDir)) continue;
      let entries;
      try {
        entries = readdirSync(brainDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const transcriptPath = join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
        if (!existsSync(transcriptPath)) continue;
        try {
          const st = statSync(transcriptPath);
          found.push({ id: ent.name, product, transcriptPath, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // Ignore unreadable
        }
      }
    }
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return found.slice(0, MAX_SESSIONS);
  }

  scan() {
    const discovered = this.discoverTranscriptPaths();
    const now = Date.now();

    for (const item of discovered) {
      let state = this.sessions.get(item.id);
      const isNew = !state;
      if (!state) {
        state = {
          id: item.id,
          product: item.product,
          transcriptPath: item.transcriptPath,
          root: '',
          title: '',
          lastTimestamp: item.mtimeMs,
          status: 'idle',
          processedIndex: -1,
          mtimeMs: 0,
          size: 0,
          activeTools: new Map(),
        };
        this.sessions.set(item.id, state);
      }

      if (state.mtimeMs === item.mtimeMs && state.size === item.size) continue;
      state.mtimeMs = item.mtimeMs;
      state.size = item.size;

      let raw;
      try {
        raw = readFileSync(item.transcriptPath, 'utf8');
      } catch {
        continue;
      }
      const entries = parseTranscriptLines(raw);
      if (!entries.length) continue;

      const meta = summarizeTranscriptMeta(entries, state.root);
      state.title = meta.title;
      if (meta.root) state.root = meta.root;
      if (meta.model) state.model = meta.model;
      state.lastTimestamp = meta.lastTimestamp || item.mtimeMs;
      state.status = meta.status;

      // On first discovery of recently active sessions (or at least the latest one), register the room
      if (isNew) {
        state.processedIndex = entries.length - 1;
        if (now - item.mtimeMs < ACTIVE_MS || item === discovered[0]) {
          this.onSessionActive(item.id);
        }
        continue;
      }

      // If hooks recently posted for this session (within 4s), avoid duplicating live tool/step events,
      // but still emit thinking & usage & final text from PLANNER_RESPONSE if hooks missed them.
      const hookAt = this.hookSeen.get(item.id) ?? 0;
      const hookLive = now - hookAt < 4000;

      const newEntries = entries.slice(state.processedIndex + 1);
      if (!newEntries.length) continue;
      state.processedIndex = entries.length - 1;

      if (now - item.mtimeMs < ACTIVE_MS) {
        this.onSessionActive(item.id);
      }

      const events = [];
      for (const entry of newEntries) {
        this.translateEntry(state, entry, events, hookLive);
      }
      if (events.length) {
        this.onEvents(item.id, events);
      }
    }
  }

  translateEntry(state, entry, events, hookLive) {
    const t = Date.parse(entry?.created_at ?? '') || Date.now();
    const stepIdx = entry?.step_index ?? 0;

    if (entry?.type === 'USER_INPUT') {
      if (hookLive) return;
      const text = cleanUserInput(entry.content);
      if (text) {
        events.push({
          t,
          e: 'prompt.submit',
          d: trim({ text, origin: { kind: 'composer' } }, 6000),
        });
      }
      return;
    }

    if (entry?.type === 'PLANNER_RESPONSE') {
      const nextModel = formatModelName(entry.model);
      if (nextModel && nextModel !== state.emittedModel) {
        state.emittedModel = nextModel;
        events.push({ t, e: 'session.model', d: { model: nextModel } });
      }
      const usage = extractUsage(entry);
      if (usage) {
        events.push({ t, e: 'session.measure', d: { context: usage.context } });
      }

      const turnId = `t_${stepIdx}`;
      const blocks = [];

      if (typeof entry.thinking === 'string' && entry.thinking.trim() && !hookLive) {
        events.push({ t, e: 'step.open', d: { turnId, index: stepIdx, agentId: null } });
        events.push({ t, e: 'step.block', d: { turnId, index: stepIdx, at: 0, kind: 'thinking' } });
        blocks.push({ at: 0, kind: 'thinking', id: null, name: null, text: cut(entry.thinking.trim(), 4000), input: null });
      }

      const calls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      if (calls.length > 0 && !hookLive) {
        if (blocks.length === 0) {
          events.push({ t, e: 'step.open', d: { turnId, index: stepIdx, agentId: null } });
        }
        calls.forEach((tc, idx) => {
          const at = idx + 1;
          const id = `${state.id}_${stepIdx}_${idx}`;
          const name = tc?.name ?? 'tool';
          const rawArgs = normalizeArgsObject(tc?.args);
          const normArgs = normalizeToolArgs(name, rawArgs);
          const mappedName =
            name === 'update_steps'
              ? 'TodoWrite'
              : name === 'ask_question'
                ? 'AskUserQuestion'
                : name === 'invoke_subagent' || name === 'swarm'
                  ? 'Agent'
                  : name;

          events.push({ t, e: 'step.tool', d: { turnId, index: stepIdx, at, id, name: mappedName } });
          blocks.push({
            at,
            kind: 'tool',
            id,
            name: mappedName,
            text: null,
            input: trim(normArgs, 8000),
          });

          const patchRes = buildEditResult(name, rawArgs);
          events.push({
            t: t + 1,
            e: 'tool.done',
            d: trim({ id, tool: mappedName, input: normArgs, result: patchRes }, 8000),
          });
          if (name === 'invoke_subagent' || name === 'swarm') {
            const agentId = `sub_${id}`;
            events.push({
              t: t + 1,
              e: 'agent.spawn',
              d: trim({
                toolUseId: id,
                description: normArgs.description || normArgs.name || 'Subagent',
                prompt: cut(normArgs.prompt || '', 300),
                type: rawArgs.TypeName || 'subagent',
                name: normArgs.name || normArgs.description || 'Helper',
              }),
            });
            events.push({
              t: t + 2,
              e: 'agent.spawned',
              d: { toolUseId: id, agentId },
            });
          }
        });
      }

      if (blocks.length > 0) {
        events.push({
          t,
          e: 'step.close',
          d: {
            turnId,
            index: stepIdx,
            agentId: null,
            stopReason: calls.length > 0 ? 'tool_use' : 'end_turn',
            usage: usage?.usage ?? null,
            blocks,
          },
        });
      }

      if (typeof entry.content === 'string' && entry.content.trim() && calls.length === 0) {
        events.push({
          t,
          e: 'turn.complete',
          d: trim({ reason: 'answer', answer: cut(entry.content.trim(), 20000), files: [], made: [] }, 20000),
        });
        events.push({ t: t + 1, e: 'session.state', d: { status: 'idle' } });
      }
    }
  }

  /** Return full replay bundle for `/again` or first `/feed` connection. */
  getHistoryRows(sessionId) {
    const state = this.sessions.get(sessionId);
    if (!state) return null;
    try {
      const raw = readFileSync(state.transcriptPath, 'utf8');
      const entries = parseTranscriptLines(raw);
      return buildHistoryBundle(sessionId, entries, {
        title: state.title,
        root: state.root,
        model: state.model,
        status: state.status,
      });
    } catch {
      return null;
    }
  }

  /** List sessions formatted for `sketch/src/live.js` `/sessions`. */
  getSessionShelf() {
    const list = [...this.sessions.values()].sort((a, b) => b.lastTimestamp - a.lastTimestamp);
    return list.map((s) => ({
      app: s.id,
      id: s.id,
      title: s.title || (s.root ? basename(s.root) : 'Antigravity'),
      root: s.root || homedir(),
    }));
  }
}
