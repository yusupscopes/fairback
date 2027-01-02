import { createOpenAI } from "@ai-sdk/openai";
import { createRefundAgent } from "./agent";

export { createRefundAgent } from "./agent";

/** The refund agent with a real OpenAI model. */
export const createOpenAIRefundAgent = ({
  apiKey,
  model,
}: {
  apiKey: string;
  model: string;
}) =>
  createRefundAgent({
    model: createOpenAI({ apiKey })(model),
    modelName: model,
  });
