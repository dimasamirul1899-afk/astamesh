#!/usr/bin/env node
// Fixture that mimics the Gemini CLI headless interface for tests.
// Modes (env GEMINI_FIXTURE_MODE, or file path in GEMINI_FIXTURE_MODE_FILE):
//   ok        stream-json success with deltas + result stats
//   json      single --output-format json object
//   text      plain text output (no JSONL)
//   notlogged exit 41 + auth error JSON on stderr (mirrors real CLI 0.73.0)
//   quota     RESOURCE_EXHAUSTED on stderr, exit 1
//   slow      waits 4s, then ok
//   pass      assistant answers [PASS]
//   echo      assistant reports argv + HOME + API-key presence
// Appends {t0,t1,mode} JSON lines to GEMINI_FIXTURE_LOG when set.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const t0 = Date.now();

function log(mode) {
  const path = process.env.GEMINI_FIXTURE_LOG;
  if (path) {
    try {
      appendFileSync(path, JSON.stringify({ t0, t1: Date.now(), mode }) + '\n');
    } catch {}
  }
}

if (args.includes('--version') || args.includes('-v')) {
  console.log('0.73.0-fixture');
  process.exit(0);
}

let mode = process.env.GEMINI_FIXTURE_MODE || 'ok';
if (process.env.GEMINI_FIXTURE_MODE_FILE) {
  try {
    mode = readFileSync(process.env.GEMINI_FIXTURE_MODE_FILE, 'utf8').trim() || mode;
  } catch {}
}

const pIdx = args.findIndex((a) => a === '-p' || a === '--prompt');
const stdin = readFileSync(0, 'utf8');
const prompt = stdin || (pIdx >= 0 ? String(args[pIdx + 1] ?? '') : '');
const ts = () => new Date().toISOString();
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

function okStream(reply) {
  emit({ type: 'init', timestamp: ts(), session_id: 'fixture-session', model: 'gemini-fixture' });
  emit({ type: 'message', role: 'user', content: prompt, timestamp: ts() });
  const mid = Math.ceil(reply.length / 2);
  emit({ type: 'message', role: 'assistant', content: reply.slice(0, mid), delta: true, timestamp: ts() });
  emit({ type: 'message', role: 'assistant', content: reply.slice(mid), delta: true, timestamp: ts() });
  emit({
    type: 'result',
    status: 'success',
    stats: { total_tokens: 57, input_tokens: 50, output_tokens: 7, duration_ms: 120, tool_calls: 0 },
    timestamp: ts(),
  });
}

async function main() {
  if (mode === 'input') {
    okStream(JSON.stringify({ stdin, args }));
    return;
  }
  if (mode === 'notlogged') {
    process.stderr.write(
      JSON.stringify(
        {
          session_id: 'fixture-session',
          error: {
            type: 'Error',
            message:
              'Please set an Auth method in your settings.json or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA',
            code: 41,
          },
        },
        null,
        2,
      ) + '\n',
    );
    log(mode);
    process.exit(41);
  }
  if (mode === 'quota') {
    process.stderr.write('Error: RESOURCE_EXHAUSTED: quota exceeded for this project (429)\n');
    log(mode);
    process.exit(1);
  }
  if (mode === 'slow') {
    await new Promise((r) => setTimeout(r, 4000));
    okStream('Balasan lambat dari fixture.');
    log(mode);
    return;
  }
  if (mode === 'text') {
    process.stdout.write('Jawaban teks polos dari fixture.\nBaris kedua.\n');
    log(mode);
    return;
  }
  if (mode === 'json') {
    process.stdout.write(
      JSON.stringify({
        response: 'Jawaban JSON dari fixture.',
        stats: {
          models: {
            'gemini-fixture': {
              api: { totalRequests: 1, totalErrors: 0, totalLatencyMs: 90 },
              tokens: { prompt: 40, candidates: 9, total: 49, cached: 0, thoughts: 0, tool: 0 },
            },
          },
          tools: { totalCalls: 0 },
          files: { totalLinesAdded: 0, totalLinesRemoved: 0 },
        },
      }) + '\n',
    );
    log(mode);
    return;
  }
  if (mode === 'pass') {
    okStream('[PASS]');
    log(mode);
    return;
  }
  if (mode === 'echo') {
    const key = process.env.GEMINI_API_KEY ? 'present' : 'absent';
    okStream(`ARGS:${args.join(' ')} HOME:${process.env.HOME ?? ''} KEY:${key}`);
    log(mode);
    return;
  }
  // ok
  okStream(prompt.includes('Balas persis: OK') ? 'OK' : 'Halo dari fixture Gemini.');
  log(mode);
}

main();
