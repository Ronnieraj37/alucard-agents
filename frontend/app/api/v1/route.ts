// GET /api/v1 — what the agent API does, its endpoints, the strategy format and examples (lib/agent/handlers.ts).
import { index } from "@/lib/agent/handlers";
import { options, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const OPTIONS = options;
export const GET = () => send(index());
