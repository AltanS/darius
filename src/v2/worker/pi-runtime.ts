/**
 * Outside-the-sandbox Pi multi-provider agent runtime and policy loop.
 * - Runs deterministic checks inside the sandbox first (zero LLM cost on pass).
 * - Mediates every model tool call outside the sandbox against typed policies.
 * - Enforces hard turn and USD spend caps with explicit API-key auth.
 * - Drains live operator steering messages between every turn.
 */

import type { JsonRecord } from "../contracts/json.ts";
import { isString } from "../contracts/json.ts";
import type { SandboxHandle } from "../contracts/sandbox.ts";

export type CapabilityDecision = "allow" | "require_approval" | "deny";

export interface CapabilityPolicyMap {
  readonly [toolName: string]: CapabilityDecision | undefined;
}

export interface PiToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonRecord;
}

export interface PiToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: JsonRecord;
  readonly thoughtSignature?: string;
}

export interface PiTurnMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
  readonly toolCalls?: readonly PiToolCall[];
  readonly toolCallId?: string;
  readonly toolName?: string;
}

export interface PiTurnOutput {
  readonly assistantText: string;
  readonly toolCalls: readonly PiToolCall[];
  readonly done: boolean;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface PiModelProvider {
  readonly providerName: string;
  readonly model: string;
  step(messages: readonly PiTurnMessage[], tools?: readonly PiToolDefinition[]): Promise<PiTurnOutput>;
}

export interface ApprovalDecision {
  readonly approved: boolean;
  readonly note: string | null;
}

export interface PiRunConfig {
  readonly runId: string;
  readonly djinnId: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly sandbox: SandboxHandle;
  readonly provider: PiModelProvider;
  readonly tools?: readonly PiToolDefinition[];
  readonly checkCommand?: readonly string[];
  readonly capabilityPolicy: CapabilityPolicyMap;
  readonly maxTurns: number;
  readonly maxSpendUsd: number;
  readonly drainSteeringMessages?: () => readonly string[];
  readonly onApprovalRequired?: (call: PiToolCall) => Promise<ApprovalDecision>;
  readonly onExternalTool?: (call: PiToolCall) => Promise<string>;
  readonly onEvent?: (kind: string, payload: JsonRecord) => void;
}

export interface PiRunResult {
  readonly outcome: "succeeded" | "failed" | "stopped_cap";
  readonly summary: string;
  readonly turnsUsed: number;
  readonly costUsd: number;
  readonly steeringSeen: readonly string[];
  readonly deterministicPass: boolean;
}

const SANDBOX_TOOLS: ReadonlySet<string> = new Set(["sandbox_exec", "sandbox_read_file", "sandbox_write_file"]);
const MAX_TOOL_OUTPUT_CHARS = 24_000;

export const SANDBOX_TOOL_DEFS: readonly PiToolDefinition[] = [
  {
    name: "sandbox_exec",
    description: "Run a shell or CLI command inside the zero-network sandbox worktree (no host secrets).",
    parameters: {
      type: "object",
      properties: {
        cmd: {
          type: "array",
          items: { type: "string" },
          description: "Argv array to execute (for example [\"sh\", \"-c\", \"ls -la\"]).",
        },
      },
      required: ["cmd"],
    },
  },
  {
    name: "sandbox_read_file",
    description: "Read a UTF-8 file inside the mounted repository worktree.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Relative path inside the repository (for example README.md) or /workspace/<repo>/<path>.",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "sandbox_write_file",
    description: "Write or overwrite a UTF-8 file inside the mounted repository worktree (never .git).",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Relative path inside the repository (for example notes.md) or /workspace/<repo>/<path>.",
        },
        content: {
          type: "string",
          description: "Full UTF-8 file content to write.",
        },
      },
      required: ["path", "content"],
    },
  },
];

function capToolOutput(raw: string): string {
  if (raw.length <= MAX_TOOL_OUTPUT_CHARS) return raw;
  return `${raw.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n...[truncated ${String(raw.length - MAX_TOOL_OUTPUT_CHARS)} chars]`;
}

async function executeSandboxTool(call: PiToolCall, sandbox: SandboxHandle): Promise<string> {
  try {
    if (call.name === "sandbox_exec") {
      const rawCmd = call.input.cmd;
      if (!Array.isArray(rawCmd) || rawCmd.length === 0) return "error: sandbox_exec requires non-empty cmd array";
      const cmd: string[] = [];
      for (const part of rawCmd) {
        if (!isString(part)) return "error: sandbox_exec cmd elements must be strings";
        cmd.push(part);
      }
      const res = await sandbox.exec(cmd);
      return JSON.stringify({
        exitCode: res.exitCode,
        stdout: capToolOutput(res.stdout),
        stderr: capToolOutput(res.stderr),
        timedOut: res.timedOut,
      });
    }
    if (call.name === "sandbox_read_file") {
      const path = call.input.path;
      if (!isString(path)) return "error: sandbox_read_file requires string path";
      const bytes = await sandbox.readFile(path);
      return capToolOutput(new TextDecoder().decode(bytes));
    }
    if (call.name === "sandbox_write_file") {
      const path = call.input.path;
      const content = call.input.content;
      if (!isString(path) || !isString(content)) return "error: sandbox_write_file requires string path and content";
      await sandbox.writeFile(path, new TextEncoder().encode(content));
      return `wrote ${String(content.length)} bytes to ${path}`;
    }
    return `error: unknown sandbox tool ${call.name}`;
  } catch (cause) {
    return `error: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
}

/** Execute one deterministic-first + Pi multi-turn run outside the sandbox. */
export async function runPiJob(config: PiRunConfig): Promise<PiRunResult> {
  let checkOutput = "";
  if (config.checkCommand !== undefined && config.checkCommand.length > 0) {
    const check = await config.sandbox.exec(config.checkCommand);
    config.onEvent?.("deterministic_check", {
      exitCode: check.exitCode,
      durationMs: check.durationMs,
    });
    if (check.exitCode === 0) {
      return {
        outcome: "succeeded",
        summary: "Deterministic check passed at zero model cost.",
        turnsUsed: 0,
        costUsd: 0,
        steeringSeen: [],
        deterministicPass: true,
      };
    }
    checkOutput = `\n\nDeterministic check failed (exit ${String(check.exitCode)}):\n${check.stdout}\n${check.stderr}`;
  }

  const messages: PiTurnMessage[] = [];
  if (config.systemPrompt !== undefined && config.systemPrompt.trim().length > 0) {
    messages.push({ role: "system", content: config.systemPrompt });
  }
  messages.push({ role: "user", content: `${config.prompt}${checkOutput}` });
  const toolDefs = config.tools ?? SANDBOX_TOOL_DEFS;
  const steeringSeen: string[] = [];
  let turnsUsed = 0;
  let totalCostUsd = 0;
  let lastSummary = "";

  while (turnsUsed < config.maxTurns) {
    // Drain operator steering messages before each model turn.
    const incoming = config.drainSteeringMessages?.() ?? [];
    for (const steer of incoming) {
      steeringSeen.push(steer);
      messages.push({ role: "user", content: `[Operator steering]: ${steer}` });
      config.onEvent?.("steering_applied", { body: steer });
    }

    if (totalCostUsd >= config.maxSpendUsd) {
      return {
        outcome: "stopped_cap",
        summary: `Stopped at spend cap ($${totalCostUsd.toFixed(4)} >= $${config.maxSpendUsd.toFixed(4)}).`,
        turnsUsed,
        costUsd: totalCostUsd,
        steeringSeen,
        deterministicPass: false,
      };
    }

    turnsUsed += 1;
    const turn = await config.provider.step(messages, toolDefs);
    totalCostUsd += turn.costUsd;
    if (turn.assistantText.length > 0) {
      lastSummary = turn.assistantText;
    }
    messages.push({
      role: "assistant",
      content: turn.assistantText,
      toolCalls: turn.toolCalls.length > 0 ? turn.toolCalls : undefined,
    });
    config.onEvent?.("model_turn", {
      turn: turnsUsed,
      costUsd: turn.costUsd,
      toolCount: turn.toolCalls.length,
    });

    if (turn.done && turn.toolCalls.length === 0) {
      return {
        outcome: "succeeded",
        summary: lastSummary.length > 0 ? lastSummary : "Done.",
        turnsUsed,
        costUsd: totalCostUsd,
        steeringSeen,
        deterministicPass: false,
      };
    }

    for (const call of turn.toolCalls) {
      const policy: CapabilityDecision = SANDBOX_TOOLS.has(call.name)
        ? (config.capabilityPolicy[call.name] ?? "allow")
        : (config.capabilityPolicy[call.name] ?? "deny");

      if (policy === "deny") {
        config.onEvent?.("tool_denied", { tool: call.name });
        messages.push({
          role: "tool",
          content: `Tool '${call.name}' denied by capability policy.`,
          toolCallId: call.id,
          toolName: call.name,
        });
        continue;
      }

      if (policy === "require_approval") {
        config.onEvent?.("approval_waiting", { tool: call.name });
        const decision =
          config.onApprovalRequired === undefined
            ? { approved: false, note: "no approval handler attached" }
            : await config.onApprovalRequired(call);
        if (!decision.approved) {
          messages.push({
            role: "tool",
            content: `Tool '${call.name}' approval denied${decision.note === null ? "" : `: ${decision.note}`}.`,
            toolCallId: call.id,
            toolName: call.name,
          });
          continue;
        }
      }

      const output = SANDBOX_TOOLS.has(call.name)
        ? await executeSandboxTool(call, config.sandbox)
        : config.onExternalTool === undefined
          ? `Tool '${call.name}' has no external handler.`
          : await config.onExternalTool(call);

      config.onEvent?.("tool_executed", { tool: call.name });
      messages.push({
        role: "tool",
        content: output,
        toolCallId: call.id,
        toolName: call.name,
      });
    }
  }

  return {
    outcome: "stopped_cap",
    summary: `Stopped at turn cap (${String(config.maxTurns)} turns). Last: ${lastSummary}`,
    turnsUsed,
    costUsd: totalCostUsd,
    steeringSeen,
    deterministicPass: false,
  };
}
