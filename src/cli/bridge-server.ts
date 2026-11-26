import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BRIDGE_HOST = '127.0.0.1';
export const DEFAULT_BRIDGE_PORT = 43110;
export const DEFAULT_TRIAGE_MODEL = 'gemini-3.8-flash-low';
export const DEFAULT_SYNTHESIS_MODEL = 'gemini-4-argon-high';

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function searchInPath(names: string[]): string | null {
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveAgyBinary(): string | null {
  const envOverride = process.env.AGY_BIN?.trim();
  if (envOverride && isExecutableFile(envOverride)) {
    return envOverride;
  }

  const pathNames =
    process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy'];
  const fromPath = searchInPath(pathNames);
  if (fromPath) return fromPath;

  const home = os.homedir();
  const user = process.env.USER || path.basename(home);
  const candidates: string[] = [];

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    candidates.push(
      path.join(localAppData, 'Programs', 'agy', 'agy.exe'),
      path.join(home, '.local', 'bin', 'agy.exe'),
      path.join(appData, 'npm', 'agy.cmd')
    );
  } else {
    candidates.push(
      '/run/current-system/sw/bin/agy',
      path.join(home, '.gemini', 'bin', 'agy'),
      path.join(home, '.nix-profile', 'bin', 'agy'),
      `/etc/profiles/per-user/${user}/bin/agy`,
      path.join(home, '.local', 'bin', 'agy'),
      '/usr/local/bin/agy',
      '/usr/bin/agy'
    );
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to line / brace extraction
  }

  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try {
      const parsed = JSON.parse(lines[i]) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Keep scanning
    }
  }

  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1)) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Unwraps structured output or response text from `agy --output-format json` envelopes.
 */
export function unwrapAgyOutput(rawStdout: string, expectJsonEnvelope: boolean): string {
  const trimmed = rawStdout.trim();
  if (!trimmed) return '';

  const parsed = tryParseJsonObject(trimmed);
  if (parsed) {
    const isAgyEnvelope =
      expectJsonEnvelope ||
      (('structured_output' in parsed || 'response' in parsed) &&
        ('conversation_id' in parsed || 'status' in parsed));
    if (isAgyEnvelope) {
      if (parsed.structured_output !== undefined) {
        return typeof parsed.structured_output === 'string'
          ? parsed.structured_output
          : JSON.stringify(parsed.structured_output);
      }
      if (typeof parsed.response === 'string') {
        return parsed.response.trim();
      }
    }
  }

  return trimmed;
}

export async function invokeAgyCli(params: {
  agyPath: string;
  model: string;
  prompt: string;
  systemInstruction?: string;
  jsonSchema?: object;
  timeoutMs?: number;
}): Promise<string> {
  const { agyPath, model, prompt, systemInstruction, jsonSchema, timeoutMs = 190_000 } = params;
  let tempDir: string | null = null;
  let schemaPath: string | null = null;

  try {
    // Run inside an isolated empty temp directory so workspace GEMINI.md files are not loaded into email prompts
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gripe-agy-'));
    const args = [
      '--disable-slash-commands',
      '--print-timeout',
      '180s',
      '--model',
      model
    ];

    if (jsonSchema) {
      schemaPath = path.join(tempDir, 'schema.json');
      fs.writeFileSync(schemaPath, JSON.stringify(jsonSchema, null, 2), 'utf8');
      args.push('--output-format', 'json', '--json-schema', schemaPath);
    }

    const toolDirective = jsonSchema
      ? 'Do not call any shell, file, or search tools. Call the finish tool immediately in your first turn with the structured output matching the JSON schema.'
      : 'Do not call any tools or run any shell commands. Respond directly using only the prompt text below.';
    const fullInput = [
      toolDirective,
      ...(systemInstruction && systemInstruction.trim() ? [systemInstruction.trim()] : []),
      prompt
    ].join('\n\n');

    // Keep CLI args well below Windows CreateProcess (32 KB) and Linux MAX_ARG_STRLEN (128 KB) limits
    if (Buffer.byteLength(fullInput, 'utf8') <= 28_000) {
      args.push('-p', fullInput);
    } else {
      const promptPath = path.join(tempDir, 'prompt.txt');
      fs.writeFileSync(promptPath, fullInput, 'utf8');
      args.push(
        '-p',
        `Read the file ${promptPath} using read_file and follow every instruction inside it strictly. Do not run any other tools.`
      );
    }

    return await new Promise<string>((resolve, reject) => {
      const child = spawn(agyPath, args, {
        cwd: tempDir!,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`agy invocation timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');

      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          reject(
            new Error(
              `agy exited with code ${code}: ${(stderr || stdout || 'Unknown error').slice(0, 500)}`
            )
          );
          return;
        }
        resolve(unwrapAgyOutput(stdout, Boolean(jsonSchema)));
      });

      child.stdin.end();
    });
  } finally {
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup failures
      }
    }
  }
}

function isAllowedCorsOrigin(origin: string | undefined): string {
  if (!origin) return '*';
  if (
    origin.startsWith('chrome-extension://') ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
  ) {
    return origin;
  }
  return 'null';
}

function applyCorsHeaders(
  req: http.IncomingMessage,
  res: http.ServerResponse
): void {
  const allowedOrigin = isAllowedCorsOrigin(req.headers.origin);
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body exceeds 8 MB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err instanceof Error ? err.message : String(err)}`));
      }
    });

    req.on('error', reject);
  });
}

export function createBridgeServer(): http.Server {
  return http.createServer(async (req, res) => {
    applyCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const reqPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && reqPath === '/health') {
      const agyPath = resolveAgyBinary();
      sendJson(res, 200, {
        ok: Boolean(agyPath),
        runner: 'agy',
        agyPath,
        platform: process.platform,
        defaultTriageModel: DEFAULT_TRIAGE_MODEL,
        defaultSynthesisModel: DEFAULT_SYNTHESIS_MODEL
      });
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/llm') {
      const agyPath = resolveAgyBinary();
      if (!agyPath) {
        sendJson(res, 503, {
          ok: false,
          error: 'Could not locate agy binary. Set AGY_BIN=/path/to/agy or add agy to PATH.'
        });
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
        return;
      }

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { ok: false, error: 'Expected JSON object body.' });
        return;
      }

      const rec = body as Record<string, unknown>;
      const model = typeof rec.model === 'string' && rec.model.trim()
        ? rec.model.trim()
        : DEFAULT_TRIAGE_MODEL;
      const prompt = typeof rec.prompt === 'string' ? rec.prompt : '';
      const systemInstruction =
        typeof rec.systemInstruction === 'string' ? rec.systemInstruction : undefined;
      const jsonSchema =
        rec.jsonSchema && typeof rec.jsonSchema === 'object'
          ? (rec.jsonSchema as object)
          : undefined;

      if (!prompt.trim()) {
        sendJson(res, 400, { ok: false, error: 'Missing non-empty "prompt" string.' });
        return;
      }

      try {
        const text = await invokeAgyCli({
          agyPath,
          model,
          prompt,
          systemInstruction,
          jsonSchema
        });
        sendJson(res, 200, { ok: true, text });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: `Not found: ${req.method} ${reqPath}` });
  });
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const port = Number(process.env.GRIPE_BRIDGE_PORT || DEFAULT_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;
  const agyPath = resolveAgyBinary();
  const server = createBridgeServer();
  server.listen(port, DEFAULT_BRIDGE_HOST, () => {
    console.log(
      `GRIPE Localhost CLI Bridge listening on http://${DEFAULT_BRIDGE_HOST}:${port} (agy: ${agyPath || 'NOT FOUND'})`
    );
  });
}
