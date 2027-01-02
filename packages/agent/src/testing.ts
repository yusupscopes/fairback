import type { AgentProposal } from "@workspace/db";
import { MockLanguageModelV4 } from "ai/test";

type Generate = Extract<
  MockLanguageModelV4["doGenerate"],
  (...args: never[]) => unknown
>;
type Result = Awaited<ReturnType<Generate>>;
type CallOptions = Parameters<Generate>[0];

const usage: Result["usage"] = {
  inputTokens: { total: 1000, noCache: 600, cacheRead: 400, cacheWrite: 0 },
  outputTokens: { total: 100, text: 100, reasoning: 0 },
};

/** The model calls a tool. */
export const callsTool = (toolName: string, input: unknown = {}): Result => ({
  content: [
    {
      type: "tool-call",
      toolCallId: crypto.randomUUID(),
      toolName,
      input: typeof input === "string" ? input : JSON.stringify(input),
    },
  ],
  finishReason: { unified: "tool-calls", raw: undefined },
  usage,
  warnings: [],
});

/** The model gives its final answer. */
export const answers = (answer: AgentProposal | string): Result => ({
  content: [
    {
      type: "text",
      text: typeof answer === "string" ? answer : JSON.stringify(answer),
    },
  ],
  finishReason: { unified: "stop", raw: undefined },
  usage,
  warnings: [],
});

/** What the model does in each step. It repeats the last one. */
export type Turn =
  | Result
  | ((options: CallOptions) => Result | Promise<Result>);

/** A model without a network. `calls` holds everything that was sent to it. */
export function createFakeModel(...turns: Turn[]) {
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    modelId: "fake-model",
    doGenerate: async (options): Promise<Result> => {
      const turn =
        turns[Math.min(model.doGenerateCalls.length, turns.length) - 1];
      if (!turn) throw new Error("The fake model has nothing to do");
      return typeof turn === "function" ? turn(options) : turn;
    },
  });
  return { model, calls: model.doGenerateCalls };
}
