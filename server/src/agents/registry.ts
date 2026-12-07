export interface AgentRegistryEntry {
  agent: string;
  version: number;
  promptFile: string;
}

export const AGENT_REGISTRY: readonly AgentRegistryEntry[] = [
  {
    agent: "extractor",
    version: 1,
    promptFile: "prompts/extractor.v1.md"
  },
  {
    agent: "prioritizer",
    version: 1,
    promptFile: "prompts/prioritizer.v1.md"
  },
  {
    agent: "deduper",
    version: 2,
    promptFile: "prompts/deduper.v2.md"
  },
  {
    agent: "planner",
    version: 1,
    promptFile: "prompts/planner.v1.md"
  },
  {
    agent: "auditor",
    version: 1,
    promptFile: "prompts/auditor.v1.md"
  }
] as const;
