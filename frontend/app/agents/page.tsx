import type { Metadata } from "next";
import AgentsSetup from "@/components/AgentsSetup";

export const metadata: Metadata = { title: "Agents · Alucard", description: "Connect Claude, ChatGPT, Cursor or any AI agent to Alucard: the MCP server, the Claude Code plugin, and a guide any agent can read." };

export default function Page() {
  return <AgentsSetup />;
}
