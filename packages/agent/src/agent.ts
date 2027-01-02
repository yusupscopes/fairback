import {
  AGENT_LIMITS,
  type AgentAnswer,
  type AgentSpent,
  type AgentStep,
  ModelError,
  proposalSchema,
  type RefundAgent,
} from "@workspace/core";
import {
  APICallError,
  hasToolCall,
  type LanguageModel,
  type ModelMessage,
  NoObjectGeneratedError,
  Output,
  RetryError,
  type StepResult,
  ToolChoiceViolationError,
  ToolLoopAgent,
} from "ai";
import { costOf } from "./prices";
import { instructions, promptFor } from "./prompt";
import { createTools, type Tools } from "./tools";

const { steps: MAX_STEPS, ms: MAX_MS } = AGENT_LIMITS;

const msSince = (start: number) => Math.round(performance.now() - start);

function modelErrorOf(error: unknown, spent: AgentSpent): ModelError {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(last) && last.statusCode !== undefined)
    return new ModelError(`status_${last.statusCode}`, spent);
  return new ModelError(last instanceof Error ? last.name : "unknown", spent);
}

/**
 * Lets a model work on one refund request: 6 steps and 25 seconds at most. It only proposes. The
 * guards in `packages/core` decide.
 */
export function createRefundAgent({
  model,
  modelName,
  timeoutMs = MAX_MS,
}: {
  model: LanguageModel;
  modelName: string;
  timeoutMs?: number;
}): RefundAgent {
  return async ({ message, askedAt, readOrder, onStep }) => {
    const startedAt = performance.now();
    const signal = AbortSignal.timeout(timeoutMs);
    const tokens = { input: 0, cached: 0, cacheWrite: 0, output: 0 };
    let steps = 0;
    /** Each step's time runs from here, so the times of all steps add up to the total. */
    let savedAt = startedAt;
    let escalation: string | undefined;
    let isSecondChance = false;
    let messages: ModelMessage[] = [
      { role: "user", content: promptFor(message) },
    ];
    // The SDK ignores errors in callbacks, so this one is kept and thrown later.
    let saveError: { error: unknown } | undefined;

    async function finishStep(step: StepResult<Tools>) {
      steps += 1;
      messages = [...messages, ...step.response.messages];
      for (const done of readToolCalls(step)) {
        if (done.toolName === "escalate_to_human" && done.kind === "tool")
          escalation = (done.input as { reason: string }).reason;
        try {
          await onStep({ ...done, latencyMs: msSince(savedAt) });
          savedAt = performance.now();
        } catch (error) {
          saveError ??= { error };
        }
      }
    }

    const agent = new ToolLoopAgent({
      model,
      instructions,
      tools: createTools({ readOrder, askedAt }),
      output: Output.object({ schema: proposalSchema }),
      stopWhen: [
        () => steps >= MAX_STEPS || saveError !== undefined,
        hasToolCall("escalate_to_human"),
      ],
      // The last step has to be the answer.
      prepareStep: () => ({
        toolChoice: isSecondChance || steps === MAX_STEPS - 1 ? "none" : "auto",
      }),
      // Also runs for an answer that the SDK refuses. Those tokens cost money too.
      onLanguageModelCallEnd: ({ usage }) => {
        tokens.input += usage.inputTokens ?? 0;
        tokens.cached += usage.inputTokenDetails.cacheReadTokens ?? 0;
        tokens.cacheWrite += usage.inputTokenDetails.cacheWriteTokens ?? 0;
        tokens.output += usage.outputTokens ?? 0;
      },
      onStepEnd: finishStep,
      providerOptions: {
        // OpenAI keeps no copy, and calls one tool at a time, so the trace reads as a story.
        openai: { store: false, parallelToolCalls: false },
      },
    });

    const spent = (): AgentSpent => ({
      lastStepMs: msSince(savedAt),
      usage: {
        model: modelName,
        inputTokens: tokens.input,
        outputTokens: tokens.output,
        costUsd: costOf(modelName, tokens),
        latencyMs: msSince(startedAt),
      },
    });
    const finish = (
      result: { proposal: AgentAnswer["proposal"] } | { problem: string },
    ) => ({ ...result, ...spent() }) as AgentAnswer;

    while (true) {
      let hasWrongForm = false;
      try {
        const result = await agent.generate({ messages, abortSignal: signal });
        if (saveError) throw saveError.error;
        if (escalation !== undefined) return finish(escalate(escalation));
        if (result.stoppedBy === "model" && result.finishReason === "stop")
          return finish({ proposal: result.output });
      } catch (error) {
        if (saveError) throw saveError.error;
        if (signal.aborted)
          return finish({ problem: "The agent ran out of time" });
        // It asked for a tool in the last step. The SDK doesn't run it.
        if (ToolChoiceViolationError.isInstance(error))
          return finish({
            problem: isSecondChance
              ? "The agent gave no usable answer"
              : `The agent used all its ${MAX_STEPS} steps`,
          });
        if (!NoObjectGeneratedError.isInstance(error))
          throw modelErrorOf(error, spent());
        hasWrongForm = true;
      }
      if (steps >= MAX_STEPS && !hasWrongForm)
        return finish({ problem: `The agent used all its ${MAX_STEPS} steps` });
      if (isSecondChance || steps >= MAX_STEPS)
        return finish({ problem: "The agent gave no usable answer" });
      isSecondChance = true;
      messages = [
        ...messages,
        {
          role: "user",
          content:
            "That answer doesn't have the right form. Send only the answer, with every field: a whole number of cents, and a reason of 500 characters at most.",
        },
      ];
    }
  };
}

const escalate = (reason: string) => ({
  proposal: {
    decision: "escalate" as const,
    claim: "other" as const,
    item_skus: [],
    amount: 0,
    reason,
  },
});

/** The tool calls of one step, with what came out. A name or input of the wrong form isn't kept. */
function readToolCalls(step: StepResult<Tools>): AgentStep[] {
  return step.toolCalls.map((call): AgentStep => {
    if (call.invalid) {
      const isKnown = ["get_order", "check_policy", "escalate_to_human"].some(
        (name) => name === call.toolName,
      );
      return {
        kind: "error",
        toolName: isKnown ? call.toolName : "unknown",
        output: { problem: "The agent called this tool in a wrong way." },
      };
    }
    const { toolName, input, toolCallId } = call;
    const result = step.toolResults.find(
      (item) => item.toolCallId === toolCallId,
    );
    if (result) return { kind: "tool", toolName, input, output: result.output };
    const failed = step.content.find(
      (part) => part.type === "tool-error" && part.toolCallId === toolCallId,
    );
    const { error } = (failed ?? {}) as { error?: unknown };
    return {
      kind: "error",
      toolName,
      input,
      output: {
        problem: error instanceof Error ? error.message : "The tool failed.",
      },
    };
  });
}
